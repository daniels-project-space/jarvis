import { mutation, query } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import type { TriggerAgentMachinePreset, TriggerAgentMachineReason } from "../../src/lib/trigger-machine";
import { patchJobWithRuntimeDeferredQueue, refreshWorkGroupQueueProjection } from "../controlPlane";
import { DISPATCH_SCHEDULER_KEY, selectFairWork } from "../../src/lib/work-scheduler";
import { control } from "./control.impl";
import { supervisorFleetControlAuthority } from "./supervisor-fleet-control-authority.impl";
import type { SupervisorFleetMemberPreflight } from "./reserve-dispatch-batch.impl";
import { exactSupervisorFleetMemberAuthority } from "./exact-supervisor-fleet-member-authority.impl";
import { reservationFromDispatchReceipt } from "./executable-runtime-projection.impl";
import { supervisorFleetActiveCapacity } from "./supervisor-fleet-active-capacity.impl";
import { DISPATCH_LEASE_MS, appendAttemptEvidence, dispatchReceiptEnvelope } from "./dispatch-lease-ms.impl";
import { recordSchedulingReservations } from "./projected-dispatch-candidates.impl";

// A resume route may offer only the exact immutable members sealed into its
// applied control receipt. It never samples the generic queue or expired
// dispatch indexes; the minute scheduler remains the eventual fallback.
export const reserveSupervisorControlDispatchBatchV1 = mutation({
  args: {
    controlReceiptId: v.id("missionSupervisorControls"),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const now = Date.now();
    const control = await supervisorFleetControlAuthority(
      ctx,
      args.controlReceiptId,
    );
    if (!control) {
      return {
        protocolVersion: 1 as const,
        status: "invalid_manifest" as const,
        reservations: [],
      };
    }

    const preflight: SupervisorFleetMemberPreflight[] = [];
    for (const member of control.members) {
      const result = await exactSupervisorFleetMemberAuthority(ctx, {
        controlReceipt: control.receipt,
        fleetDigest: control.fleetDigest,
        member,
        now,
      });
      if (!result) {
        return {
          protocolVersion: 1 as const,
          status: "stale_manifest" as const,
          reservations: [],
        };
      }
      preflight.push(result);
    }

    const reoffers = preflight.filter((member) =>
      member.kind === "reoffer"
    );
    const inflight = preflight.filter((member) =>
      member.kind === "already_inflight"
    );
    const advanced = preflight.filter((member) =>
      member.kind === "already_advanced"
    );
    const fallbackSkipped = preflight.filter((member) =>
      member.kind === "fallback_skipped"
    );
    const candidates = preflight.filter((member) =>
      member.kind === "candidate"
    );
    const reservations = reoffers.flatMap((planned) => {
      if (planned.kind !== "reoffer") return [];
      const reservation = reservationFromDispatchReceipt(
        planned.receipt,
        planned.job,
      );
      return reservation ? [reservation] : [];
    });
    if (reservations.length !== reoffers.length) {
      return {
        protocolVersion: 1 as const,
        status: "stale_manifest" as const,
        reservations: [],
      };
    }
    if (!candidates.length) {
      return {
        protocolVersion: 1 as const,
        status: reservations.length
          ? "reserved" as const
          : inflight.length
            ? "already_inflight" as const
            : advanced.length
              ? "already_advanced" as const
              : "fallback_pending" as const,
        reservations,
        alreadyInflightCount: inflight.length,
        alreadyAdvancedCount: advanced.length,
        fallbackSkippedCount: fallbackSkipped.length,
        capacityLimitedCount: 0,
      };
    }

    const schedulerRows = await ctx.db
      .query("dispatchSchedulerState")
      .withIndex("by_key", (q) => q.eq("key", DISPATCH_SCHEDULER_KEY))
      .take(2);
    if (schedulerRows.length > 1) {
      return {
        protocolVersion: 1 as const,
        status: "invalid_scheduler_authority" as const,
        reservations: [],
      };
    }
    const capacity = await supervisorFleetActiveCapacity(ctx);
    const groupRows = new Map(
      candidates.flatMap((planned) =>
        planned.kind === "candidate"
          ? [[planned.member.schedulingGroupKey, planned.group] as const]
          : []
      ),
    );
    const groupStates = new Map([...groupRows.entries()].map(
      ([groupKey, group]) => [
        groupKey,
        {
          activeCount: capacity.activeByGroup.get(groupKey) ?? 0,
          lastServedSequence: Number(group.lastServedSequence ?? 0),
        },
      ],
    ));
    const candidateById = new Map(candidates.flatMap((planned) =>
      planned.kind === "candidate"
        ? [[String(planned.job._id), planned] as const]
        : []
    ));
    const selected = selectFairWork(
      candidates.flatMap((planned) =>
        planned.kind === "candidate"
          ? [{
            id: String(planned.job._id),
            groupKey: planned.member.schedulingGroupKey,
            priority: planned.member.priority,
            createdAt: planned.member.createdAt,
            writeLineage: planned.member.writeLineage ?? null,
          }]
          : []
      ),
      groupStates,
      capacity.activeWriteLineages,
      capacity.available,
      schedulerRows[0]?.lastGroupKey,
    ).flatMap((candidate) => {
      const planned = candidateById.get(candidate.id);
      return planned ? [planned] : [];
    });

    const reservedJobs: Doc<"jobs">[] = [];
    for (const planned of selected) {
      const source = {
        controlReceiptId: control.receipt._id,
        fleetDigest: control.fleetDigest,
        memberDigest: planned.member.memberDigest,
      };
      const machine = {
        preset: planned.execution.workOrder
          .triggerMachinePreset as TriggerAgentMachinePreset,
        reason: planned.execution.workOrder
          .triggerMachineReason as TriggerAgentMachineReason,
      };
      const reason = "supervisor resume immediate wake";
      const envelope = await dispatchReceiptEnvelope(
        planned.job,
        planned.member.attempt,
        planned.nextDispatchGeneration,
        planned.execution,
        machine,
        reason,
        source,
      );
      const receiptId = await ctx.db.insert("dispatchReceipts", {
        jobId: planned.job._id,
        attempt: planned.member.attempt,
        generation: planned.nextDispatchGeneration,
        phase: envelope.phase,
        dispatchId: envelope.dispatchId,
        authorityDigest: planned.execution.authorityDigest,
        workOrderRevisionDigest:
          planned.execution.workOrderRevisionDigest,
        triggerMachinePreset: machine.preset,
        triggerMachineReason: machine.reason,
        payloadJson: envelope.payloadJson,
        payloadDigest: envelope.payloadDigest,
        receiptDigest: envelope.receiptDigest,
        sourceSupervisorControlReceiptId: control.receipt._id,
        sourceSupervisorFleetDigest: control.fleetDigest,
        sourceSupervisorMemberDigest: planned.member.memberDigest,
        status: "reserved",
        leaseUntil: now + DISPATCH_LEASE_MS,
        createdAt: now,
        updatedAt: now,
      });
      await patchJobWithRuntimeDeferredQueue(ctx, planned.job, {
        status: "dispatching",
        stage: "dispatching",
        progress: "cloud worker reserved",
        dispatchId: envelope.dispatchId,
        dispatchGeneration: planned.nextDispatchGeneration,
        dispatchPhase: envelope.phase,
        dispatchReceiptId: receiptId,
        dispatchReceiptDigest: envelope.receiptDigest,
        dispatchPayloadDigest: envelope.payloadDigest,
        dispatchLeaseUntil: now + DISPATCH_LEASE_MS,
        dispatchReason: reason,
        workerRunId: undefined,
        deliveryRunId: undefined,
        deliveryGeneration: envelope.phase === "delivery"
          ? Math.max(1, Number(planned.job.deliveryGeneration ?? 1))
          : planned.job.deliveryGeneration,
        workerRuntime: "trigger",
        triggerMachinePreset: machine.preset,
        triggerMachineReason: machine.reason,
        triggerObservedMachinePreset: undefined,
        triggerObservedMachineReason: undefined,
        triggerPlatformAttempt: undefined,
        providerRunState: "queued",
        providerObservedAt: now,
        heartbeatAt: now,
      });
      await appendAttemptEvidence(
        ctx,
        planned.job,
        "dispatched",
        "Independent Trigger worker reserved by exact supervisor resume",
        {
          stage: "dispatching",
          percent: Math.max(1, planned.job.percent ?? 0),
          evidenceKind: "dispatch",
          eventKey:
            `dispatch:${planned.member.attempt}:${envelope.dispatchId}`,
        },
      );
      const committedReceipt = await ctx.db.get(receiptId);
      const reservation = committedReceipt
        ? reservationFromDispatchReceipt(committedReceipt, planned.job)
        : null;
      if (!reservation) {
        throw new Error("Supervisor dispatch receipt payload was not reusable");
      }
      reservations.push(reservation);
      reservedJobs.push(planned.job);
    }
    for (const groupKey of new Set(
      reservedJobs.map((job) => String(job.schedulingGroupKey)),
    )) {
      await refreshWorkGroupQueueProjection(ctx, groupKey, now);
    }
    await recordSchedulingReservations(
      ctx,
      reservedJobs,
      now,
      groupRows,
      schedulerRows[0] ?? null,
    );
    return {
      protocolVersion: 1 as const,
      status: selected.length
        ? "reserved" as const
        : "capacity_limited" as const,
      reservations,
      alreadyInflightCount: inflight.length,
      alreadyAdvancedCount: advanced.length,
      fallbackSkippedCount: fallbackSkipped.length,
      capacityLimitedCount: candidates.length - selected.length,
    };
  },
});

