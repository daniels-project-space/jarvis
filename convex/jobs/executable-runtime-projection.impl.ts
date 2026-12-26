import { query } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import type { TriggerAgentDispatchPhase, TriggerAgentMachinePreset, TriggerAgentMachineReason } from "../../src/lib/trigger-machine";
import { projectJobRuntime, readJobSchedulingAuthority, refreshWorkGroupQueueProjection, runtimeMatchesSchedulingAuthority } from "../controlPlane";
import { BACKGROUND_CONCURRENCY_LIMIT, immutableLineageIsValid, schedulingAuthorityMatches, SCHEDULING_PROTOCOL_VERSION } from "../../src/lib/work-scheduler";
import { DISPATCH_LEASE_MS, dispatchReceiptEnvelope } from "./dispatch-lease-ms.impl";

const ACTIVE_RUNTIME_REPAIR_LIMIT = 3;

/* eslint-disable @typescript-eslint/no-explicit-any -- Convex documents are validated against the immutable receipt fields before use */
export function dispatchPhaseForJob(row: any): TriggerAgentDispatchPhase {
  if (row.integrationAttemptId || row.integrationState
    || (row.goalStage === "validating" && row.deliveryMode === "auto_merge")) return "integration";
  if (row.verificationVerdict === "pass" && row.reviewReceiptId) return "delivery";
  return "specialist";
}

async function latestDispatchReceipt(ctx: any, jobId: any) {
  return await ctx.db.query("dispatchReceipts")
    .withIndex("by_job_generation", (q: any) => q.eq("jobId", jobId))
    .order("desc")
    .first();
}

export function reservationFromDispatchReceipt(receipt: any, row: any) {
  let payload: any;
  try {
    payload = JSON.parse(receipt.payloadJson);
  } catch {
    return null;
  }
  return {
    ...payload,
    attempt: receipt.attempt,
    missionId: row.missionId ?? null,
    missionGroupId: row.missionGroupId,
    projectGroupId: row.projectGroupId,
    projectRepository: row.projectRepository ?? null,
    schedulingGroupKey: row.schedulingGroupKey,
    agentId: row.agentId ?? null,
    label: row.label ?? row.task.slice(0, 80),
  };
}

export async function createDispatchReceipt(
  ctx: any,
  row: any,
  attempt: number,
  authority: any,
  machine: { preset: TriggerAgentMachinePreset; reason: TriggerAgentMachineReason },
  reason: string,
  now: number,
) {
  const latest = await latestDispatchReceipt(ctx, row._id);
  if (latest && !["closed", "superseded"].includes(latest.status)) {
    const sameAttempt = Number(latest.attempt) === attempt;
    const launchStillUnclaimed = ["reserved", "reconciling"].includes(latest.status);
    if (sameAttempt && launchStillUnclaimed
      && row.status === "dispatching"
      && row.dispatchId === latest.dispatchId
      && row.dispatchReceiptDigest === latest.receiptDigest) return null;
    const completedContinuation = sameAttempt && latest.status === "claimed";
    await ctx.db.patch(latest._id, {
      status: completedContinuation ? "closed" : "superseded",
      closeReason: completedContinuation
        ? "durable continuation queued"
        : "dispatch authority superseded before a new generation",
      leaseUntil: undefined,
      closedAt: now,
      updatedAt: now,
    });
  }
  const generation = Number(latest?.generation ?? 0) + 1;
  const envelope = await dispatchReceiptEnvelope(
    row,
    attempt,
    generation,
    authority,
    machine,
    reason,
  );
  const receiptId = await ctx.db.insert("dispatchReceipts", {
    jobId: row._id,
    attempt,
    generation,
    phase: envelope.phase,
    dispatchId: envelope.dispatchId,
    authorityDigest: authority.authorityDigest,
    workOrderRevisionDigest: authority.workOrderRevisionDigest,
    triggerMachinePreset: machine.preset,
    triggerMachineReason: machine.reason,
    payloadJson: envelope.payloadJson,
    payloadDigest: envelope.payloadDigest,
    receiptDigest: envelope.receiptDigest,
    status: "reserved",
    leaseUntil: now + DISPATCH_LEASE_MS,
    createdAt: now,
    updatedAt: now,
  });
  return {
    receiptId,
    receipt: {
      ...envelope.payload,
      attempt,
      generation,
      phase: envelope.phase,
      receiptDigest: envelope.receiptDigest,
      payloadDigest: envelope.payloadDigest,
      dispatchId: envelope.dispatchId,
    },
  };
}

export type SupervisorDispatchSource = {
  controlReceiptId: Id<"missionSupervisorControls">;
  fleetDigest: string;
  memberDigest: string;
};

/* eslint-disable @typescript-eslint/no-explicit-any -- scheduler validation joins only the bounded selected authority rows */
function boundRuntimeProjection(row: any) {
  try {
    return row?.schedulingBound === true
      && Number(row.schedulingProtocolVersion) === SCHEDULING_PROTOCOL_VERSION
      && Boolean(row.schedulingAdmissionId)
      && /^[0-9a-f]{64}$/.test(String(row.schedulingBindingDigest ?? ""))
      && schedulingAuthorityMatches(row)
      && immutableLineageIsValid(row);
  } catch {
    return false;
  }
}

export function executableRuntimeProjection(row: any) {
  return boundRuntimeProjection(row)
    && row.dispatchReady === true
    && (!row.approvalRequired || row.approvalStatus === "approved");
}

async function repairIndexedActiveRuntime(ctx: any, runtime: any, job: any, now: number) {
  let repaired: any;
  if (job) {
    repaired = projectJobRuntime(job);
    // An active durable row with broken admission remains visible to capacity
    // accounting until a separate authoritative transition makes it inactive.
    // Quarantining only its executable projection cannot free a worker slot.
    if (["dispatching", "running"].includes(String(job.status))
      && !await readJobSchedulingAuthority(ctx, job)) {
      repaired.schedulingBound = false;
      repaired.dispatchReady = false;
      delete repaired.nextRunAt;
    }
  } else {
    // A missing durable job is authoritative proof that this compact row is
    // not a live worker. Move the orphan out of the active index without ever
    // treating its mutable identity fields as repair authority.
    repaired = {
      ...runtime,
      status: "projection_quarantined",
      stage: "projection_quarantined",
      active: false,
      schedulingBound: false,
      dispatchReady: false,
      updatedAt: now,
    };
    delete repaired.nextRunAt;
    delete repaired.dispatchLeaseUntil;
  }
  await ctx.db.replace(runtime._id, repaired);
  const groupKeys = new Set([runtime.schedulingGroupKey, repaired.schedulingGroupKey]
    .filter((value): value is string => typeof value === "string" && value.length > 0));
  for (const groupKey of groupKeys) await refreshWorkGroupQueueProjection(ctx, groupKey, now);
}

export async function activeBackgroundRows(ctx: any, now: number) {
  // Status is the conservative capacity index. `schedulingBound` and every
  // other compact field are mutable projections: they may withhold capacity,
  // but can never make an indexed active row disappear from the global count.
  // Taking limit + 1 is sufficient to close admission; deeper history cannot
  // change the answer and is deliberately never scanned.
  const rows = (await Promise.all(["dispatching", "running"].map((status) => ctx.db
    .query("jobRuntime")
    .withIndex("by_status_priority", (q: any) => q.eq("status", status))
    .take(BACKGROUND_CONCURRENCY_LIMIT + 1)))).flat();
  const authoritativeRows = [];
  let repairs = 0;
  let uncertainActiveAuthority = false;
  for (const runtime of rows) {
    const job: any = await ctx.db.get(runtime.jobId);
    const durableActive = job && ["dispatching", "running"].includes(String(job.status));
    const authority = durableActive ? await readJobSchedulingAuthority(ctx, job) : null;
    if (durableActive && authority && immutableLineageIsValid(job)) {
      // Group and write-lineage occupancy come only from the durable admission,
      // never from the compact row. This preserves per-group bounds even when
      // a projection is forged into a locally self-consistent alternate group.
      authoritativeRows.push({ ...job, ...authority.binding });
    } else if (durableActive) {
      // A live-looking durable row whose admission cannot be proven may reduce
      // availability, but it can never grant another dispatch.
      uncertainActiveAuthority = true;
    }
    const current = Boolean(durableActive && authority
      && boundRuntimeProjection(runtime)
      && runtimeMatchesSchedulingAuthority(runtime, authority)
      && runtime.status === job.status
      && Number(runtime.attempt) === Number(job.attempt ?? 1)
      && runtime.dispatchId === job.dispatchId
      && runtime.workerRunId === job.workerRunId);
    if (!current && repairs < ACTIVE_RUNTIME_REPAIR_LIMIT) {
      await repairIndexedActiveRuntime(ctx, runtime, job, now);
      repairs += 1;
    }
  }
  return {
    // Count physical index matches, including duplicates and rows repaired in
    // this transaction. A later poll observes the bounded repair; this poll can
    // never turn corrupted projection data into fresh execution capacity.
    capacityCount: rows.length,
    authoritativeRows,
    uncertainActiveAuthority,
  };
}

export async function protectedApprovalAllowsExecution(ctx: any, job: any) {
  if (!job.approvalRequired) return true;
  if (job.approvalStatus !== "approved") return false;
  const approvals = await ctx.db.query("approvals")
    .withIndex("by_job", (q: any) => q.eq("jobId", String(job._id))).take(20);
  return approvals.some((approval: any) => approval.status === "approved" && Number(approval.resolvedAt ?? 0) > 0)
    && !approvals.some((approval: any) => approval.status === "pending");
}

