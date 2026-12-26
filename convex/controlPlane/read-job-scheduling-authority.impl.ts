import { canonicalAttemptAuthority, canonicalSchedulingBinding, DISPATCH_SCHEDULER_KEY, schedulingBindingForJob, schedulingAuthorityMatches, SCHEDULING_PROTOCOL_VERSION, type SchedulingBinding } from "../../src/lib/work-scheduler";
import { attemptWorkspaceKey } from "../../src/lib/workspace-protocol";
import { canonicalWorkOrderRevision, workOrderProjectionMatches, workOrderRevisionRowBinding, WORK_ORDER_REVISION_PROTOCOL_VERSION } from "../../src/lib/work-order-revision";
import type { Doc, Id } from "../_generated/dataModel";
import { sha256Hex } from "./defined.impl";

function admissionMatchesBinding(admission: any, binding: SchedulingBinding, digest: string) {
  return admission
    && Number(admission.protocolVersion) === SCHEDULING_PROTOCOL_VERSION
    && String(admission.jobId) === binding.jobId
    && admission.missionGroupId === binding.missionGroupId
    && admission.projectGroupId === binding.projectGroupId
    && admission.canonicalProjectId === binding.canonicalProjectId
    && admission.projectRepository === binding.projectRepository
    && admission.schedulingGroupKey === binding.schedulingGroupKey
    && Boolean(admission.readonly) === binding.readonly
    && admission.sourceProvider === binding.sourceProvider
    && admission.sourceBranch === binding.sourceBranch
    && admission.sourceRef === binding.sourceRef
    && admission.sourceHeadSha === binding.sourceHeadSha
    && admission.sourceObservedAt === binding.sourceObservedAt
    && admission.sourceAdmissionDigest === binding.sourceAdmissionDigest
    && admission.workerBranch === binding.workerBranch
    && admission.workerLineage === binding.workerLineage
    && admission.workspaceLineage === binding.workspaceLineage
    && admission.retryLineage === binding.retryLineage
    && admission.integrationBranch === binding.integrationBranch
    && admission.integrationLineage === binding.integrationLineage
    && admission.bindingDigest === digest
    && admission.initialWorkOrderRevisionId
    && /^[0-9a-f]{64}$/.test(String(admission.initialWorkOrderRevisionDigest ?? ""));
}

export async function schedulingGroupForBinding(ctx: any, binding: SchedulingBinding) {
  const rows = await ctx.db.query("workGroupScheduling")
    .withIndex("by_group", (q: any) => q.eq("groupKey", binding.schedulingGroupKey)).take(2);
  if (rows.length > 1) return null;
  const existing = rows[0];
  if (existing && (
    existing.missionGroupId !== binding.missionGroupId
    || existing.projectGroupId !== binding.projectGroupId
    || existing.canonicalProjectId !== binding.canonicalProjectId
    || existing.projectRepository !== binding.projectRepository
  )) return null;
  if (existing) return existing;
  const scheduler = await ctx.db.query("dispatchSchedulerState")
    .withIndex("by_key", (q: any) => q.eq("key", DISPATCH_SCHEDULER_KEY)).first();
  const now = Date.now();
  const value = {
    groupKey: binding.schedulingGroupKey,
    missionGroupId: binding.missionGroupId,
    projectGroupId: binding.projectGroupId,
    canonicalProjectId: binding.canonicalProjectId,
    projectRepository: binding.projectRepository,
    queueEligible: false,
    lastServedSequence: Number(scheduler?.nextSequence ?? 0),
    reservationCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  const id = await ctx.db.insert("workGroupScheduling", value);
  return { ...value, _id: id };
}

/** Point-read the one immutable admission bound to this durable job. */
export async function readJobSchedulingAuthority(ctx: any, job: any) {
  if (!job?.schedulingBound || Number(job.schedulingProtocolVersion) !== SCHEDULING_PROTOCOL_VERSION
    || !job.schedulingAdmissionId || typeof job.schedulingBindingDigest !== "string") return null;
  const binding = schedulingBindingForJob(job);
  if (!binding || !schedulingAuthorityMatches(job, binding)) return null;
  const digest = await sha256Hex(canonicalSchedulingBinding(binding));
  if (digest !== job.schedulingBindingDigest) return null;
  const admission = await ctx.db.get(job.schedulingAdmissionId);
  if (!admissionMatchesBinding(admission, binding, digest)) return null;
  const initialRevision: any = await ctx.db.get(admission.initialWorkOrderRevisionId);
  const initialBinding = initialRevision ? workOrderRevisionRowBinding(initialRevision) : null;
  if (!initialBinding || initialBinding.jobId !== binding.jobId || initialBinding.revision !== 1
    || initialBinding.parentRevisionId || initialBinding.parentRevisionDigest
    || initialBinding.schedulingBindingDigest !== digest
    || initialRevision.revisionDigest !== admission.initialWorkOrderRevisionDigest
    || await sha256Hex(canonicalWorkOrderRevision(initialBinding)) !== admission.initialWorkOrderRevisionDigest) return null;
  return { binding, admission, digest };
}

/** Re-hash the active append-only executable revision and its direct parent. */
export async function readJobWorkOrderAuthority(ctx: any, job: any) {
  if (Number(job?.workOrderProtocolVersion) !== WORK_ORDER_REVISION_PROTOCOL_VERSION
    || !job?.workOrderRevisionId || !Number.isSafeInteger(job.workOrderRevision)
    || typeof job.workOrderRevisionDigest !== "string") return null;
  const row: any = await ctx.db.get(job.workOrderRevisionId);
  const binding = row ? workOrderRevisionRowBinding(row) : null;
  if (!binding || binding.jobId !== String(job._id) || binding.revision !== job.workOrderRevision
    || row.revisionDigest !== job.workOrderRevisionDigest
    || await sha256Hex(canonicalWorkOrderRevision(binding)) !== job.workOrderRevisionDigest
    || !workOrderProjectionMatches(job, binding)) return null;
  if (binding.revision > 1) {
    const parent: any = binding.parentRevisionId ? await ctx.db.get(binding.parentRevisionId as any) : null;
    const parentBinding = parent ? workOrderRevisionRowBinding(parent) : null;
    if (!parentBinding || parentBinding.jobId !== binding.jobId || parentBinding.revision !== binding.revision - 1
      || parent.revisionDigest !== binding.parentRevisionDigest
      || await sha256Hex(canonicalWorkOrderRevision(parentBinding)) !== binding.parentRevisionDigest) return null;
  }
  return { row, binding, digest: job.workOrderRevisionDigest };
}

async function attemptAuthorityEnvelope(ctx: any, job: any, attempt: number) {
  const authority = await readJobSchedulingAuthority(ctx, job);
  const workOrder = await readJobWorkOrderAuthority(ctx, job);
  if (!authority || !workOrder || workOrder.binding.schedulingBindingDigest !== authority.digest
    || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error("Attempt authority requires one admitted job and positive attempt");
  }
  const authorityDigest = await sha256Hex(canonicalAttemptAuthority({
    binding: authority.binding,
    bindingDigest: authority.digest,
    workOrderRevisionId: String(workOrder.row._id),
    workOrderRevision: workOrder.binding.revision,
    workOrderRevisionDigest: workOrder.digest,
    attempt,
  }));
  const fields = {
    authorityDigest,
    schedulingBindingDigest: authority.digest,
    workOrderRevisionId: workOrder.row._id,
    workOrderRevision: workOrder.binding.revision,
    workOrderRevisionDigest: workOrder.digest,
    canonicalProjectId: authority.binding.canonicalProjectId,
    repository: authority.binding.projectRepository,
    missionGroupId: authority.binding.missionGroupId,
    projectGroupId: authority.binding.projectGroupId,
    sourceBranch: authority.binding.sourceBranch,
    sourceHeadSha: authority.binding.sourceHeadSha,
    sourceAdmissionDigest: authority.binding.sourceAdmissionDigest,
    workerLineage: authority.binding.workerLineage,
    workspaceLineage: authority.binding.workspaceLineage,
    retryLineage: authority.binding.retryLineage,
    integrationLineage: authority.binding.integrationLineage,
  };
  return { fields, workOrder: workOrder.binding };
}

export async function attemptAuthorityFields(ctx: any, job: any, attempt: number) {
  return (await attemptAuthorityEnvelope(ctx, job, attempt)).fields;
}

export type ExactWorkAttemptLookup =
  | { kind: "missing" }
  | { kind: "ambiguous" }
  | { kind: "exact"; attempt: Doc<"workAttempts"> };

/**
 * Resolve one immutable attempt slot without allowing a duplicate row to win
 * by index order. Callers that mint or execute authority must distinguish a
 * genuinely empty slot from a corrupt/ambiguous one.
 */
export async function readExactWorkAttempt(
  ctx: any,
  jobId: Id<"jobs">,
  attempt: number,
): Promise<ExactWorkAttemptLookup> {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    return { kind: "ambiguous" };
  }
  const rows = await ctx.db
    .query("workAttempts")
    .withIndex("by_job_attempt", (q: any) =>
      q.eq("jobId", jobId).eq("attempt", attempt)
    )
    .take(2);
  if (rows.length === 0) return { kind: "missing" };
  if (rows.length !== 1) return { kind: "ambiguous" };
  return { kind: "exact", attempt: rows[0] };
}

/** Allocate one immutable attempt envelope for any admitted job producer. */
export async function ensureWorkAttempt(
  ctx: any,
  job: any,
  attempt: number,
  status: string,
  now = Date.now(),
  patch: Record<string, unknown> = {},
  knownMissing = false,
): Promise<Doc<"workAttempts">> {
  if (!knownMissing) {
    const existing = await readExactWorkAttempt(ctx, job._id, attempt);
    if (existing.kind === "ambiguous") {
      throw new Error("Work attempt authority is ambiguous");
    }
    if (existing.kind === "exact") return existing.attempt;
  }
  const workspaceLineage = job.workspaceLineage;
  const value = {
    jobId: job._id,
    attempt,
    status,
    ...await attemptAuthorityFields(ctx, job, attempt),
    workspaceLineage,
    workspaceKey: workspaceLineage ? attemptWorkspaceKey(workspaceLineage, attempt) : undefined,
    workerBranch: job.workerBranch,
    sourceHeadSha: job.sourceHeadSha,
    lastEventSeq: 0,
    livenessAt: now,
    progressAt: now,
    lastEventAt: now,
    createdAt: now,
    ...patch,
  };
  const id = await ctx.db.insert("workAttempts", value);
  // Convex supplies `_creationTime` on the committed document. Callers only
  // consume the schema fields assembled above within this same transaction.
  return { ...value, _id: id } as unknown as Doc<"workAttempts">;
}

/**
 * Point-read and re-hash the exact job/admission/attempt ledger envelope.
 * Historical rows without this v2 envelope remain visible but cannot execute.
 */
export async function validateExactWorkAttemptExecutionAuthority(
  ctx: any,
  job: any,
  attempt: Doc<"workAttempts">,
) {
  const attemptNumber = Number(attempt.attempt);
  if (
    String(attempt.jobId) !== String(job._id)
    || !Number.isSafeInteger(attemptNumber)
    || attemptNumber < 1
  ) {
    return null;
  }
  let envelope;
  try { envelope = await attemptAuthorityEnvelope(ctx, job, attemptNumber); }
  catch { return null; }
  const expected = envelope.fields;
  const fields = Object.keys(expected) as Array<keyof typeof expected>;
  if (fields.some((field) => attempt[field] !== expected[field])) return null;
  return { attempt, ...expected, workOrder: envelope.workOrder };
}

export async function readAttemptExecutionAuthority(ctx: any, job: any, attemptNumber: number) {
  const lookup = await readExactWorkAttempt(ctx, job._id, attemptNumber);
  if (lookup.kind !== "exact") return null;
  return await validateExactWorkAttemptExecutionAuthority(
    ctx,
    job,
    lookup.attempt,
  );
}

