import { mutation, query } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { hasAttemptBudget } from "../../src/lib/work-attempt";
import type { TriggerAgentMachinePreset, TriggerAgentMachineReason } from "../../src/lib/trigger-machine";
import { patchJobWithRuntime, patchJobWithRuntimeDeferredQueue, quarantineJobRuntime, readAttemptExecutionAuthority, readJobSchedulingAuthority, refreshWorkGroupQueueProjection } from "../controlPlane";
import { BACKGROUND_CONCURRENCY_LIMIT } from "../../src/lib/work-scheduler";
import { canonicalSupervisorControlBatchDigest } from "../../src/lib/supervisor-fleet-manifest";
import { createDispatchReceipt, reservationFromDispatchReceipt } from "./executable-runtime-projection.impl";
import { DISPATCH_LEASE_MS, appendAttemptEvidence, invalidateDeliveryLease } from "./dispatch-lease-ms.impl";
import { recordSchedulingReservations, runnableCandidates } from "./projected-dispatch-candidates.impl";
import { ensureAttempt } from "./ensure-attempt.impl";
import type { ExactAttemptExecutionAuthority, StoredSupervisorFleetMember } from "./ensure-attempt.impl";

// Reserve concrete jobs before asking Trigger.dev to create cloud runs. Convex
// serializes this mutation, so overlapping supervisors receive disjoint work
// and never need a global "is any runner active?" lock.
/* eslint-disable @typescript-eslint/no-explicit-any -- bounded scheduler joins validate durable Convex documents before dispatch */
export const reserveDispatchBatch = mutation({
  args: {
    limit: v.number(),
    reason: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const now = Date.now();
    const limit = Math.max(1, Math.min(BACKGROUND_CONCURRENCY_LIMIT, Math.floor(a.limit)));
    const reason = a.reason?.trim().replace(/\s+/g, " ").slice(0, 160) || "work-available";
    const reservations: any[] = [];
    const retryable = [
      ...await ctx.db.query("dispatchReceipts")
        .withIndex("by_status_lease", (q: any) => q.eq("status", "reconciling").lte("leaseUntil", now))
        .take(limit),
      ...await ctx.db.query("dispatchReceipts")
        .withIndex("by_status_lease", (q: any) => q.eq("status", "reserved").lte("leaseUntil", now))
        .take(limit),
    ].sort((left: any, right: any) => left.createdAt - right.createdAt);
    const retriedJobs = new Set<string>();
    for (const receipt of retryable) {
      if (reservations.length >= limit || retriedJobs.has(String(receipt.jobId))) continue;
      const row: any = await ctx.db.get(receipt.jobId);
      const exact = row
        && row.status === "dispatching"
        && row.dispatchId === receipt.dispatchId
        && row.dispatchReceiptDigest === receipt.receiptDigest
        && row.dispatchPayloadDigest === receipt.payloadDigest
        && Number(row.dispatchGeneration) === Number(receipt.generation)
        && row.dispatchPhase === receipt.phase;
      if (!exact) {
        await ctx.db.patch(receipt._id, {
          status: "superseded",
          closeReason: "durable job authority no longer matches open dispatch",
          leaseUntil: undefined,
          closedAt: now,
          updatedAt: now,
        });
        continue;
      }
      const reservation = reservationFromDispatchReceipt(receipt, row);
      if (!reservation) {
        await ctx.db.patch(receipt._id, {
          status: "superseded",
          closeReason: "stored dispatch payload is malformed",
          leaseUntil: undefined,
          closedAt: now,
          updatedAt: now,
        });
        continue;
      }
      const leaseUntil = now + DISPATCH_LEASE_MS;
      await ctx.db.patch(receipt._id, { status: "reserved", leaseUntil, updatedAt: now });
      await patchJobWithRuntime(ctx, row, {
        dispatchLeaseUntil: leaseUntil,
        dispatchReason: receipt.status === "reconciling" ? "reconciling exact Trigger launch" : row.dispatchReason,
        providerRunState: "queued",
        providerObservedAt: now,
        heartbeatAt: now,
      });
      reservations.push(reservation);
      retriedJobs.add(String(receipt.jobId));
    }
    const candidates = await runnableCandidates(ctx, now, Math.max(0, limit - reservations.length));
    const reservedJobs = [];
    for (const candidate of candidates.candidates) {
      const j = candidate.job;
      let attemptNumber = j.attempt ?? 1;
      let attempt = candidate.executionAuthority.attempt;
      const triggerMachine = {
        preset: candidate.executionAuthority.workOrder.triggerMachinePreset as TriggerAgentMachinePreset,
        reason: candidate.executionAuthority.workOrder.triggerMachineReason as TriggerAgentMachineReason,
      };
      // A malformed/legacy pending row may still point at a launched worker.
      // Never overwrite that binding into an unclaimable reservation: close
      // it first, record its terminal lineage, then reserve a fresh attempt.
      const deliveryContinuation = j.verificationVerdict === "pass" && Boolean(j.reviewReceiptId);
      if (attempt?.workerRunId && !deliveryContinuation) {
        if (!hasAttemptBudget(attemptNumber + 1, j.maxAttempts ?? 12)) continue;
        await ctx.db.patch(attempt._id, { status: "checkpointed", completedAt: now, lastEventAt: now });
        await appendAttemptEvidence(ctx, j, "reservation_repaired", "Malformed launched reservation fenced before redispatch", {
          stage: "checkpointed", evidenceKind: "reconcile", eventKey: `reservation-repaired:${attemptNumber}`, attempt: attemptNumber,
        });
        attemptNumber += 1;
        await patchJobWithRuntime(ctx, j, { attempt: attemptNumber, ...invalidateDeliveryLease(j) });
        attempt = await ensureAttempt(ctx, j._id, attemptNumber, "pending", now);
        if (!await readAttemptExecutionAuthority(ctx, { ...j, attempt: attemptNumber }, attemptNumber)) {
          await quarantineJobRuntime(ctx, { ...j, attempt: attemptNumber });
          continue;
        }
        await appendAttemptEvidence(ctx, j, "queued", `Fresh attempt ${attemptNumber} queued after reservation repair`, {
          stage: "queued", evidenceKind: "intent", eventKey: `intent:${attemptNumber}`, attempt: attemptNumber,
        });
        j.attempt = attemptNumber;
      }
      const createdDispatch = await createDispatchReceipt(
        ctx,
        j,
        attemptNumber,
        candidate.executionAuthority,
        triggerMachine,
        reason,
        now,
      );
      if (!createdDispatch) continue;
      const dispatchId = createdDispatch.receipt.dispatchId;
      const dispatchReceipt: any = await ctx.db.get(createdDispatch.receiptId);
      if (!dispatchReceipt) continue;
      await patchJobWithRuntimeDeferredQueue(ctx, j, {
        status: "dispatching",
        stage: "dispatching",
        progress: "cloud worker reserved",
        dispatchId,
        dispatchGeneration: dispatchReceipt.generation,
        dispatchPhase: dispatchReceipt.phase,
        dispatchReceiptId: createdDispatch.receiptId,
        dispatchReceiptDigest: dispatchReceipt.receiptDigest,
        dispatchPayloadDigest: dispatchReceipt.payloadDigest,
        dispatchLeaseUntil: now + DISPATCH_LEASE_MS,
        dispatchReason: reason,
        workerRunId: undefined,
        deliveryRunId: undefined,
        // Generation one is allocated exactly once with the cold review
        // receipt. Dispatching/recovery binds that existing generation; it
        // must never allocate a second number for the same controller pass.
        deliveryGeneration: deliveryContinuation ? Math.max(1, Number(j.deliveryGeneration ?? 1)) : j.deliveryGeneration,
        workerRuntime: "trigger",
        triggerMachinePreset: triggerMachine.preset,
        triggerMachineReason: triggerMachine.reason,
        triggerObservedMachinePreset: undefined,
        triggerObservedMachineReason: undefined,
        triggerPlatformAttempt: undefined,
        providerRunState: "queued",
        providerObservedAt: now,
        heartbeatAt: now,
      });
      // The append-only dispatch receipt plus the durable job projection are
      // the pre-claim authority. Defer the redundant attempt projection write
      // until claim to keep reservation transactions smaller, reduce hot-path
      // contention, and avoid rewriting a projection claim will immediately
      // replace.
      if (!attempt) await ensureAttempt(ctx, j._id, attemptNumber, "dispatching", now, {
        dispatchId,
        dispatchGeneration: dispatchReceipt.generation,
        dispatchPhase: dispatchReceipt.phase,
        dispatchReceiptId: createdDispatch.receiptId,
        dispatchReceiptDigest: dispatchReceipt.receiptDigest,
        dispatchPayloadDigest: dispatchReceipt.payloadDigest,
        triggerMachinePreset: triggerMachine.preset,
        triggerMachineReason: triggerMachine.reason,
      });
      await appendAttemptEvidence(ctx, j, "dispatched", `Independent Trigger worker reserved${a.reason ? ` · ${a.reason.slice(0, 120)}` : ""}`, {
        stage: "dispatching", percent: Math.max(1, j.percent ?? 0), evidenceKind: "dispatch", eventKey: `dispatch:${attemptNumber}:${dispatchId}`,
      });
      const reservation = reservationFromDispatchReceipt(dispatchReceipt, j);
      if (reservation) reservations.push(reservation);
      reservedJobs.push(j);
    }
    for (const groupKey of new Set(reservedJobs.map((job) => String(job.schedulingGroupKey)))) {
      await refreshWorkGroupQueueProjection(ctx, groupKey, now);
    }
    await recordSchedulingReservations(ctx, reservedJobs, now, candidates.groupRows, candidates.scheduler);
    return { reservations };
  },
});

type ExactSchedulingAuthority = NonNullable<
  Awaited<ReturnType<typeof readJobSchedulingAuthority>>
>;

export type SupervisorFleetMemberPreflight =
  | {
      kind: "candidate";
      member: StoredSupervisorFleetMember;
      job: Doc<"jobs">;
      execution: ExactAttemptExecutionAuthority;
      scheduling: ExactSchedulingAuthority;
      group: Doc<"workGroupScheduling">;
      nextDispatchGeneration: number;
    }
  | {
      kind: "reoffer";
      member: StoredSupervisorFleetMember;
      job: Doc<"jobs">;
      receipt: Doc<"dispatchReceipts">;
    }
  | {
      kind: "already_inflight";
      member: StoredSupervisorFleetMember;
      job: Doc<"jobs">;
    }
  | {
      kind: "already_advanced";
      member: StoredSupervisorFleetMember;
      job: Doc<"jobs">;
    }
  | {
      kind: "fallback_skipped";
      member: StoredSupervisorFleetMember;
      job: Doc<"jobs">;
    };

function exactCanonicalIds(
  values: readonly Id<"jobs">[] | undefined,
  expectedCount: number | undefined,
): Id<"jobs">[] | null {
  if (
    !values
    || !Number.isSafeInteger(expectedCount)
    || Number(expectedCount) < 0
    || values.length !== expectedCount
    || values.length > 24
  ) {
    return null;
  }
  const sorted = [...values].sort((left, right) =>
    String(left).localeCompare(String(right))
  );
  if (
    new Set(sorted.map(String)).size !== sorted.length
    || sorted.some((value, index) => value !== values[index])
  ) {
    return null;
  }
  return sorted;
}

export async function exactSupervisorControlBatchReceipt(
  receipt: Doc<"missionSupervisorControls">,
  action: "pause" | "resume",
): Promise<Id<"jobs">[] | null> {
  const affectedJobIds = exactCanonicalIds(
    receipt.affectedJobIds,
    receipt.affectedJobCount,
  );
  if (
    receipt.protocolVersion !== 1
    || receipt.action !== action
    || !receipt.applied
    || receipt.noop
    || receipt.scope !== "supervisor_active_job_batch"
    || receipt.batchProtocolVersion !== 1
    || receipt.resultInputRevision === undefined
    || receipt.resultInputRevision !== receipt.expectedInputRevision + 1
    || !affectedJobIds
    || typeof receipt.batchDigest !== "string"
    || !/^[0-9a-f]{64}$/.test(receipt.batchDigest)
    || (
      action === "pause"
        ? receipt.sourcePauseControlReceiptId !== undefined
        : receipt.sourcePauseControlReceiptId === undefined
    )
  ) {
    return null;
  }
  const digest = await canonicalSupervisorControlBatchDigest({
    missionId: String(receipt.missionId),
    action,
    requestKey: receipt.requestKey,
    requestDigest: receipt.requestDigest,
    expectedInputRevision: receipt.expectedInputRevision,
    resultInputRevision: receipt.resultInputRevision,
    affectedJobIds: affectedJobIds.map(String),
    sourcePauseControlReceiptId: receipt.sourcePauseControlReceiptId
      ? String(receipt.sourcePauseControlReceiptId)
      : undefined,
  });
  return digest === receipt.batchDigest ? affectedJobIds : null;
}

