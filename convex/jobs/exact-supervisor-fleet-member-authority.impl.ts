import { query, type MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { readAttemptExecutionAuthority, readJobSchedulingAuthority, runtimeMatchesSchedulingAuthority } from "../controlPlane";
import { writeLineageKey } from "../../src/lib/work-scheduler";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { SUPERVISOR_FLEET_MANIFEST_PROTOCOL_VERSION } from "../../src/lib/supervisor-fleet-manifest";
import type { StoredSupervisorFleetMember } from "./ensure-attempt.impl";
import type { SupervisorFleetMemberPreflight } from "./reserve-dispatch-batch.impl";
import { exactManifestApproval, exactProjectedDispatchReceipt } from "./supervisor-fleet-control-authority.impl";
import { dispatchPhaseForJob } from "./executable-runtime-projection.impl";
import { exactManifestDelivery } from "./exact-manifest-delivery.impl";

export async function exactSupervisorFleetMemberAuthority(
  ctx: Pick<MutationCtx, "db">,
  args: {
    controlReceipt: Doc<"missionSupervisorControls">;
    fleetDigest: string;
    member: StoredSupervisorFleetMember;
    now: number;
  },
): Promise<SupervisorFleetMemberPreflight | null> {
  const { controlReceipt, fleetDigest, member, now } = args;
  const job = await ctx.db.get(member.jobId);
  if (
    !job
    || String(job.missionId ?? "") !== String(controlReceipt.missionId)
    || member.protocolVersion !== SUPERVISOR_FLEET_MANIFEST_PROTOCOL_VERSION
  ) {
    return null;
  }
  const [execution, scheduling, sourceReceipts] = await Promise.all([
    readAttemptExecutionAuthority(ctx, job, member.attempt),
    readJobSchedulingAuthority(ctx, job),
    ctx.db
      .query("dispatchReceipts")
      .withIndex("by_supervisor_control_member", (q) =>
        q
          .eq("sourceSupervisorControlReceiptId", controlReceipt._id)
          .eq("jobId", member.jobId)
      )
      .take(2),
  ]);
  if (
    !execution
    || !scheduling
    || sourceReceipts.length > 1
    || execution.attempt._id !== member.workAttemptId
    || execution.authorityDigest !== member.authorityDigest
    || scheduling.admission._id !== member.schedulingAdmissionId
    || scheduling.digest !== member.schedulingBindingDigest
    || scheduling.binding.schedulingGroupKey !== member.schedulingGroupKey
    || execution.schedulingBindingDigest
      !== member.schedulingBindingDigest
    || execution.workOrderRevisionId !== member.workOrderRevisionId
    || execution.workOrderRevision !== member.workOrderRevision
    || execution.workOrderRevisionDigest
      !== member.workOrderRevisionDigest
    || Number(job.priority) !== member.priority
    || Number(job.createdAt) !== member.createdAt
    || (writeLineageKey(job) ?? undefined) !== member.writeLineage
  ) {
    return null;
  }
  const source = {
    controlReceiptId: controlReceipt._id,
    fleetDigest,
    memberDigest: member.memberDigest,
  };
  const sourceReceipt = sourceReceipts[0];
  if (["done", "error", "cancelled", "needs_input"].includes(job.status)) {
    const terminal = await exactTerminalWorkReceipt(ctx, job);
    if (
      !terminal
      || terminal.receipt.attempt < member.attempt
    ) {
      return null;
    }
    if (terminal.receipt.attempt > member.attempt) {
      if (
        !sourceReceipt
        || !["closed", "superseded"].includes(sourceReceipt.status)
        || !await exactProjectedDispatchReceipt(ctx, {
          job,
          execution,
          receipt: sourceReceipt,
          source,
          requireJobProjection: false,
          expectedPhase: member.phase,
        })
      ) {
        return null;
      }
      return { kind: "already_advanced", member, job };
    }
    if (
      sourceReceipt
      && (
        !["closed", "superseded"].includes(sourceReceipt.status)
        || !await exactProjectedDispatchReceipt(ctx, {
          job,
          execution,
          receipt: sourceReceipt,
          source,
          requireJobProjection: false,
          expectedPhase: member.phase,
        })
      )
    ) {
      return null;
    }
    if (!sourceReceipt && job.dispatchReceiptId) {
      const historical = await ctx.db.get(job.dispatchReceiptId);
      if (
        !historical
        || historical.sourceSupervisorControlReceiptId
        || !["closed", "superseded"].includes(historical.status)
        || !await exactProjectedDispatchReceipt(ctx, {
          job,
          execution,
          receipt: historical,
          requireJobProjection: false,
          expectedPhase: member.phase,
        })
      ) {
        return null;
      }
    }
    return { kind: "already_advanced", member, job };
  }
  if (member.attempt !== Number(job.attempt ?? 1)) {
    if (
      Number(job.attempt ?? 0) > member.attempt
      && sourceReceipt
      && ["closed", "superseded"].includes(sourceReceipt.status)
      && await exactProjectedDispatchReceipt(ctx, {
        job,
        execution,
        receipt: sourceReceipt,
        source,
        requireJobProjection: false,
        expectedPhase: member.phase,
      })
    ) {
      return { kind: "already_advanced", member, job };
    }
    return null;
  }
  if (
    member.phase !== dispatchPhaseForJob(job)
    || job.integrationAttemptId
    || !await exactManifestApproval(ctx, job, member)
  ) {
    return null;
  }
  if (sourceReceipt) {
    if (
      !await exactProjectedDispatchReceipt(ctx, {
        job,
        execution,
        receipt: sourceReceipt,
        source,
        expectedPhase: member.phase,
      })
    ) {
      return null;
    }
    if (
      job.status === "dispatching"
      && ["reserved", "reconciling"].includes(sourceReceipt.status)
    ) {
      if (!await exactManifestDelivery(
        ctx,
        job,
        execution,
        member,
        "offered",
      )) {
        return null;
      }
      if (
        !Number.isSafeInteger(sourceReceipt.leaseUntil)
        || Number(sourceReceipt.leaseUntil) <= now
      ) {
        return { kind: "fallback_skipped", member, job };
      }
      return { kind: "reoffer", member, job, receipt: sourceReceipt };
    }
    if (
      job.status === "running"
      && sourceReceipt.status === "claimed"
      && sourceReceipt.workerRunId === job.workerRunId
    ) {
      if (!await exactManifestDelivery(
        ctx,
        job,
        execution,
        member,
        "running",
      )) {
        return null;
      }
      return { kind: "already_inflight", member, job };
    }
    return null;
  }

  if (job.status === "dispatching" || job.status === "running") {
    const receipt = job.dispatchReceiptId
      ? await ctx.db.get(job.dispatchReceiptId)
      : null;
    if (
      !receipt
      || receipt.sourceSupervisorControlReceiptId
      || !await exactProjectedDispatchReceipt(ctx, {
        job,
        execution,
        receipt,
        expectedPhase: member.phase,
      })
      || (
        job.status === "dispatching"
          ? !["reserved", "reconciling"].includes(receipt.status)
          : receipt.status !== "claimed"
            || receipt.workerRunId !== job.workerRunId
      )
    ) {
      return null;
    }
    if (!await exactManifestDelivery(
      ctx,
      job,
      execution,
      member,
      job.status === "running" ? "running" : "offered",
    )) {
      return null;
    }
    return { kind: "already_inflight", member, job };
  }
  if (
    job.status !== "pending"
    || job.dispatchReady !== true
    || job.schedulingBound !== true
    || job.dispatchId
    || job.workerRunId
    || job.deliveryRunId
    || job.nextRunAt !== member.nextRunAt
    || member.nextRunAt > now
    || !await exactManifestDelivery(
      ctx,
      job,
      execution,
      member,
      "pending",
    )
  ) {
    return null;
  }
  const runtimeRows = await ctx.db
    .query("jobRuntime")
    .withIndex("by_job", (q) => q.eq("jobId", job._id))
    .take(2);
  if (
    runtimeRows.length !== 1
    || runtimeRows[0].status !== "pending"
    || runtimeRows[0].attempt !== member.attempt
    || runtimeRows[0].nextRunAt !== member.nextRunAt
    || !runtimeMatchesSchedulingAuthority(runtimeRows[0], scheduling)
  ) {
    return null;
  }
  const latest = await ctx.db
    .query("dispatchReceipts")
    .withIndex("by_job_generation", (q) => q.eq("jobId", job._id))
    .order("desc")
    .take(2);
  if (
    latest[0]
    && (
      !Number.isSafeInteger(latest[0].generation)
      || latest[0].generation < 1
      || !["closed", "superseded"].includes(latest[0].status)
      || (
        latest[1]
        && latest[1].generation === latest[0].generation
      )
    )
  ) {
    return null;
  }
  const groups = await ctx.db
    .query("workGroupScheduling")
    .withIndex("by_group", (q) =>
      q.eq("groupKey", scheduling.binding.schedulingGroupKey)
    )
    .take(2);
  const group = groups[0];
  const nextDispatchGeneration = Number(latest[0]?.generation ?? 0) + 1;
  if (
    groups.length !== 1
    || !group
    || group.missionGroupId !== scheduling.binding.missionGroupId
    || group.projectGroupId !== scheduling.binding.projectGroupId
    || group.canonicalProjectId
      !== scheduling.binding.canonicalProjectId
    || group.projectRepository
      !== scheduling.binding.projectRepository
    || !Number.isSafeInteger(nextDispatchGeneration)
    || nextDispatchGeneration < 1
  ) {
    return null;
  }
  return {
    kind: "candidate",
    member,
    job,
    execution,
    scheduling,
    group,
    nextDispatchGeneration,
  };
}

