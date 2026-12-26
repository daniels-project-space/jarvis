import { query } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import type { TriggerAgentDispatchPhase, TriggerAgentMachinePreset, TriggerAgentMachineReason } from "../../src/lib/trigger-machine";
import { readAttemptExecutionAuthority } from "../controlPlane";
import { dispatchPhaseForJob } from "./executable-runtime-projection.impl";
import type { SupervisorDispatchSource } from "./executable-runtime-projection.impl";
import { eventIdentity } from "./delivery-outcomes.impl";

// A live process that cannot produce a causal stage/percentage advance is not
// healthy work. Keep this comfortably above a normal Codex tool segment while
// still surfacing a genuinely stuck attempt before its lease disappears.
export const DISPATCH_LEASE_MS = 2 * 60 * 1000;

export const GIT_OID = /^[0-9a-f]{40,64}$/i;

export async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isSupervisorOwnedJob(row: {
  missionId?: unknown;
  supervisorEpoch?: unknown;
  supervisorDecisionKey?: unknown;
  supervisorJobOrdinal?: unknown;
}): boolean {
  return typeof row.missionId === "string"
    && Number.isSafeInteger(row.supervisorEpoch)
    && typeof row.supervisorDecisionKey === "string"
    && Number.isSafeInteger(row.supervisorJobOrdinal);
}

export async function claimedDispatchReceiptForRow(ctx: any, row: any, workerRunId: unknown) {
  if (typeof workerRunId !== "string" || !row.dispatchReceiptId) return null;
  const receipt: any = await ctx.db.get(row.dispatchReceiptId);
  return receipt
    && receipt.status === "claimed"
    && receipt.workerRunId === workerRunId
    && receipt.dispatchId === row.dispatchId
    && receipt.generation === row.dispatchGeneration
    && receipt.phase === row.dispatchPhase
    && receipt.receiptDigest === row.dispatchReceiptDigest
    && receipt.payloadDigest === row.dispatchPayloadDigest
    ? receipt
    : null;
}

export async function closeClaimedDispatchReceipt(
  ctx: any,
  row: any,
  workerRunId: unknown,
  closeReason: string,
  now = Date.now(),
) {
  const receipt = await claimedDispatchReceiptForRow(ctx, row, workerRunId);
  if (!receipt) return false;
  await ctx.db.patch(receipt._id, {
    status: "closed",
    closeReason: closeReason.slice(0, 180),
    leaseUntil: undefined,
    closedAt: now,
    updatedAt: now,
  });
  return true;
}

export async function dispatchReceiptEnvelope(
  row: Doc<"jobs">,
  attempt: number,
  generation: number,
  authority: {
    authorityDigest: string;
    workOrderRevisionDigest: string;
  },
  machine: {
    preset: TriggerAgentMachinePreset;
    reason: TriggerAgentMachineReason;
  },
  reason: string,
  source?: SupervisorDispatchSource,
  phaseOverride?: TriggerAgentDispatchPhase,
) {
  const phase = phaseOverride ?? dispatchPhaseForJob(row);
  const dispatchId = `${String(row._id)}:${attempt}:${generation}:${phase}`;
  const payloadCore = {
    jobId: String(row._id),
    dispatchId,
    expectedAttempt: attempt,
    dispatchGeneration: generation,
    dispatchPhase: phase,
    authorityDigest: authority.authorityDigest,
    workOrderRevisionDigest: authority.workOrderRevisionDigest,
    triggerMachinePreset: machine.preset,
    triggerMachineReason: machine.reason,
    reason,
  };
  const payloadDigest = await sha256Hex(JSON.stringify(payloadCore));
  const receiptDigest = await sha256Hex(JSON.stringify({
    protocolVersion: 2,
    jobId: String(row._id),
    attempt,
    generation,
    phase,
    dispatchId,
    authorityDigest: authority.authorityDigest,
    workOrderRevisionDigest: authority.workOrderRevisionDigest,
    triggerMachinePreset: machine.preset,
    triggerMachineReason: machine.reason,
    payloadDigest,
    ...(source
      ? {
        sourceSupervisorControlReceiptId: String(source.controlReceiptId),
        sourceSupervisorFleetDigest: source.fleetDigest,
        sourceSupervisorMemberDigest: source.memberDigest,
      }
      : {}),
  }));
  const payload = {
    ...payloadCore,
    dispatchReceiptDigest: receiptDigest,
    dispatchPayloadDigest: payloadDigest,
  };
  return {
    phase,
    dispatchId,
    payload,
    payloadJson: JSON.stringify(payload),
    payloadDigest,
    receiptDigest,
  };
}

/* eslint-enable @typescript-eslint/no-explicit-any */

export function invalidateDeliveryLease(row: any) {
  return {
    deliveryLeaseVersion: Math.max(0, Number(row.deliveryLeaseVersion ?? 0)) + 1,
    deliveryLeaseOwner: undefined,
    deliveryLeaseToken: undefined,
    deliveryLeaseUntil: undefined,
  };
}

export function hasLiveDeliveryLease(row: any, a: any, now = Date.now()) {
  return typeof a.deliveryLeaseOwner === "string"
    && typeof a.deliveryLeaseToken === "string"
    && a.deliveryLeaseOwner === row.deliveryLeaseOwner
    && a.deliveryLeaseToken === row.deliveryLeaseToken
    && Number(a.deliveryLeaseVersion) === Number(row.deliveryLeaseVersion)
    && Number(row.deliveryLeaseUntil ?? 0) >= now;
}

export async function attemptFor(ctx: any, jobId: any, attempt: number) {
  const rows = await ctx.db
    .query("workAttempts")
    .withIndex("by_job_attempt", (q: any) => q.eq("jobId", jobId).eq("attempt", attempt))
    .take(2);
  return rows.length === 1 ? rows[0] : null;
}

export async function attemptExecutionAuthorityFor(
  ctx: any,
  row: any,
  attemptNumber: number,
  suppliedDigest: unknown,
) {
  if (typeof suppliedDigest !== "string" || !/^[0-9a-f]{64}$/.test(suppliedDigest)) return null;
  const authority = await readAttemptExecutionAuthority(ctx, row, attemptNumber);
  return authority?.authorityDigest === suppliedDigest ? authority : null;
}

export async function deliveryAttemptFor(ctx: any, jobId: any, sourceWorkAttempt: number, generation: number) {
  return await ctx.db.query("deliveryAttempts")
    .withIndex("by_job_source_generation", (q: any) => q.eq("jobId", jobId).eq("sourceWorkAttempt", sourceWorkAttempt).eq("generation", generation))
    .first();
}

export function deliveryClaimMatches(row: any, attempt: any, a: any) {
  return Boolean(attempt
    && attempt.authorityDigest === a.authorityDigest
    && attempt.workOrderRevisionDigest === row.workOrderRevisionDigest
    && row.activeDeliveryAttemptId && String(row.activeDeliveryAttemptId) === String(attempt._id)
    && a.deliveryAttemptId && String(a.deliveryAttemptId) === String(attempt._id)
    && Number(a.sourceWorkAttempt) === Number(attempt.sourceWorkAttempt)
    && Number(a.deliveryGeneration) === Number(attempt.generation)
    && typeof a.deliveryRunId === "string" && a.deliveryRunId === attempt.deliveryRunId
    && row.deliveryRunId === attempt.deliveryRunId
    && row.dispatchId === attempt.dispatchId
    && Number(row.deliveryGeneration ?? 0) === Number(attempt.generation));
}

export function hasLiveControllerFence(row: any, attempt: any, a: any, now = Date.now()) {
  return deliveryClaimMatches(row, attempt, a)
    && hasLiveDeliveryLease(row, a, now)
    && attempt.leaseOwner === a.deliveryLeaseOwner
    && attempt.leaseToken === a.deliveryLeaseToken
    && Number(attempt.leaseVersion) === Number(a.deliveryLeaseVersion)
    && Number(attempt.leaseUntil ?? 0) >= now;
}

export function carriedDeliveryAuthority(delivery: any) {
  return {
    authorityDigest: delivery.authorityDigest,
    schedulingBindingDigest: delivery.schedulingBindingDigest,
    workOrderRevisionId: delivery.workOrderRevisionId,
    workOrderRevision: delivery.workOrderRevision,
    workOrderRevisionDigest: delivery.workOrderRevisionDigest,
    canonicalProjectId: delivery.canonicalProjectId,
    repository: delivery.repository,
    missionGroupId: delivery.missionGroupId,
    integrationAttemptId: delivery.integrationAttemptId,
    reviewReceiptId: delivery.reviewReceiptId,
    reviewReceiptDigest: delivery.reviewReceiptDigest,
    reviewKeyId: delivery.reviewKeyId,
    reviewLineage: delivery.reviewLineage,
    reviewedHeadSha: delivery.reviewedHeadSha,
    reviewedBaseSha: delivery.reviewedBaseSha,
    reviewedHeadTreeSha: delivery.reviewedHeadTreeSha,
    reviewedDiffSha256: delivery.reviewedDiffSha256,
    observedPullRequestHead: delivery.observedPullRequestHead,
    observedPullRequestBase: delivery.observedPullRequestBase,
    pullRequestNumber: delivery.pullRequestNumber,
    pullRequestUrl: delivery.pullRequestUrl,
    pullRequestNodeId: delivery.pullRequestNodeId,
    pullRequestDraft: delivery.pullRequestDraft,
    preparedEffectId: delivery.preparedEffectId,
    preparedEffectKind: delivery.preparedEffectKind,
    preparedEffectAt: delivery.preparedEffectAt,
    providerObservation: delivery.providerObservation,
    providerObservedAt: delivery.providerObservedAt,
    effects: delivery.effects,
    mergeCommitSha: delivery.mergeCommitSha,
    outcome: delivery.outcome,
  };
}

export async function appendAttemptEvidence(ctx: any, row: any, type: string, message: string, options: {
  stage?: string;
  percent?: number;
  evidenceKind?: string;
  causationId?: string;
  data?: unknown;
  eventKey?: string;
  attempt?: number;
} = {}) {
  // Mutations are serialized by Convex, but callers can hold a deliberately
  // stale job object after a state transition. Read the authority row here so
  // one job-wide cursor, rather than a per-attempt counter, orders every
  // queue/launch/control/terminal event.
  const durable = await ctx.db.get(row._id) ?? row;
  const attemptNumber = options.attempt ?? row.attempt ?? 1;
  const causationId = options.causationId ?? `attempt:${String(row._id)}:${attemptNumber}`;
  const eventKey = options.eventKey ?? `${attemptNumber}:${type}:${eventIdentity(`${causationId}|${message}|${JSON.stringify(options.data ?? null)}`)}`;
  const existing = await ctx.db
    .query("workEvents")
    .withIndex("by_job_event", (q: any) => q.eq("jobId", String(row._id)).eq("eventKey", eventKey))
    .first();
  if (existing) return existing._id;
  const attempt = await attemptFor(ctx, row._id, attemptNumber);
  const sequence = Number(durable.lifecycleSequence ?? 0) + 1;
  const predecessorKey = durable.lifecycleEventKey;
  const id = await ctx.db.insert("workEvents", {
    jobId: String(row._id),
    missionId: row.missionId,
    agentId: row.agentId,
    type,
    message: message.slice(0, 1200),
    stage: options.stage,
    percent: options.percent,
    attempt: attemptNumber,
    causationId,
    evidenceKind: options.evidenceKind ?? "lifecycle",
    data: options.data,
    eventKey,
    sequence,
    predecessorKey,
    createdAt: Date.now(),
  });
  await ctx.db.patch(row._id, { lifecycleSequence: sequence, lifecycleEventKey: eventKey });
  if (attempt) await ctx.db.patch(attempt._id, { lastEventSeq: sequence, lastEventKey: eventKey, lastEventAt: Date.now() });
  return id;
}

