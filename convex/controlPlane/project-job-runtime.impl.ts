import { workItemIdentity } from "../../src/lib/workspace-protocol";
import { defined } from "./defined.impl";
import { readJobSchedulingAuthority } from "./read-job-scheduling-authority.impl";

export function projectJobRuntime(job: any) {
  const createdAt = Number(job.createdAt ?? job._creationTime ?? Date.now());
  const pauseCheckpointPending = (
    job.status === "paused"
    && job.dispatchPhase === "specialist"
    && typeof job.dispatchId === "string"
    && typeof job.workerRunId === "string"
    && Boolean(job.dispatchReceiptId)
    && typeof job.dispatchReceiptDigest === "string"
    && typeof job.dispatchPayloadDigest === "string"
  ) ? true : undefined;
  // A paused cloud-workspace hold has already closed its exact dispatch
  // receipt.  It is resumable when a verified provider becomes available,
  // but it is not a live worker and must not occupy the conversation strip.
  const systemHeldCloudWorkspacePause = (
    job.status === "paused"
    && job.providerRunState === "blocked"
    && job.nextRunAt === undefined
  );
  const active = ["running", "dispatching", "pending", "awaiting_approval", "paused", "stalled", "needs_input", "steering"].includes(String(job.status))
    && !systemHeldCloudWorkspacePause;
  return defined({
    jobId: job._id,
    admissionProtocolVersion: typeof job.admissionProtocolVersion === "number" ? job.admissionProtocolVersion : undefined,
    protocolHoldReason: typeof job.protocolHoldReason === "string" ? job.protocolHoldReason.slice(0, 240) : undefined,
    // The overlay needs enough context to identify the task, not the full
    // multi-thousand-character specialist prompt.
    task: String(job.task ?? "Agent work").slice(0, 600),
    label: typeof job.label === "string" ? job.label.slice(0, 80) : undefined,
    repo: typeof job.repo === "string" ? job.repo.slice(0, 120) : undefined,
    status: String(job.status ?? "pending").slice(0, 40),
    visibility: typeof job.visibility === "string" ? job.visibility.slice(0, 24) : undefined,
    incidentId: typeof job.incidentId === "string" ? job.incidentId.slice(0, 120) : undefined,
    missionId: typeof job.missionId === "string" ? job.missionId.slice(0, 120) : undefined,
    originThreadId: typeof job.originThreadId === "string" ? job.originThreadId.slice(0, 120) : undefined,
    agentId: typeof job.agentId === "string" ? job.agentId.slice(0, 40) : undefined,
    model: typeof job.model === "string" ? job.model.slice(0, 24) : undefined,
    reasoningEffort: typeof job.reasoningEffort === "string" ? job.reasoningEffort.slice(0, 24) : undefined,
    modelReason: typeof job.modelReason === "string" ? job.modelReason.slice(0, 300) : undefined,
    agentRole: typeof job.agentRole === "string" ? job.agentRole.slice(0, 120) : undefined,
    machineClass: typeof job.machineClass === "string" ? job.machineClass.slice(0, 160) : undefined,
    triggerMachinePreset: typeof job.triggerMachinePreset === "string" ? job.triggerMachinePreset.slice(0, 24) : undefined,
    triggerMachineReason: typeof job.triggerMachineReason === "string" ? job.triggerMachineReason.slice(0, 80) : undefined,
    triggerObservedMachinePreset: typeof job.triggerObservedMachinePreset === "string" ? job.triggerObservedMachinePreset.slice(0, 24) : undefined,
    triggerObservedMachineReason: typeof job.triggerObservedMachineReason === "string" ? job.triggerObservedMachineReason.slice(0, 80) : undefined,
    triggerPlatformAttempt: typeof job.triggerPlatformAttempt === "number" ? job.triggerPlatformAttempt : undefined,
    risk: typeof job.risk === "string" ? job.risk.slice(0, 24) : undefined,
    priority: Math.max(0, Math.min(100, Number(job.priority ?? 50))),
    approvalRequired: typeof job.approvalRequired === "boolean" ? job.approvalRequired : undefined,
    approvalStatus: typeof job.approvalStatus === "string" ? job.approvalStatus.slice(0, 32) : undefined,
    stage: String(job.stage ?? job.status ?? "pending").slice(0, 80),
    percent: Math.max(0, Math.min(100, Number(job.percent ?? 0))),
    progress: typeof job.progress === "string" ? job.progress.slice(0, 400) : undefined,
    attempt: Math.max(1, Number(job.attempt ?? 1)),
    maxAttempts: Math.max(1, Number(job.maxAttempts ?? 12)),
    heartbeatAt: Number(job.heartbeatAt ?? job.startedAt ?? createdAt),
    progressAt: Number(job.progressAt ?? job.startedAt ?? createdAt),
    stallCount: Math.max(0, Number(job.stallCount ?? 0)),
    stalledAt: typeof job.stalledAt === "number" ? job.stalledAt : undefined,
    stallReason: typeof job.stallReason === "string" ? job.stallReason.slice(0, 400) : undefined,
    steerRevision: Math.max(0, Number(job.steerRevision ?? 0)),
    active,
    pauseCheckpointPending,
    nextRunAt: typeof job.nextRunAt === "number" ? job.nextRunAt : undefined,
    dispatchId: typeof job.dispatchId === "string" ? job.dispatchId.slice(0, 180) : undefined,
    dispatchGeneration: typeof job.dispatchGeneration === "number" ? job.dispatchGeneration : undefined,
    dispatchPhase: typeof job.dispatchPhase === "string" ? job.dispatchPhase.slice(0, 24) : undefined,
    dispatchReceiptId: job.dispatchReceiptId,
    dispatchReceiptDigest: typeof job.dispatchReceiptDigest === "string" ? job.dispatchReceiptDigest.slice(0, 64) : undefined,
    dispatchPayloadDigest: typeof job.dispatchPayloadDigest === "string" ? job.dispatchPayloadDigest.slice(0, 64) : undefined,
    dispatchLeaseUntil: typeof job.dispatchLeaseUntil === "number" ? job.dispatchLeaseUntil : undefined,
    workerRunId: typeof job.workerRunId === "string" ? job.workerRunId.slice(0, 120) : undefined,
    workerRuntime: typeof job.workerRuntime === "string" ? job.workerRuntime.slice(0, 40) : undefined,
    providerRunState: typeof job.providerRunState === "string" ? job.providerRunState.slice(0, 40) : undefined,
    providerObservedAt: typeof job.providerObservedAt === "number" ? job.providerObservedAt : undefined,
    cloudWorkspaceBlockCode: typeof job.cloudWorkspaceBlockCode === "string" ? job.cloudWorkspaceBlockCode.slice(0, 80) : undefined,
    controllerSessionHoldCode: typeof job.controllerSessionHoldCode === "string" ? job.controllerSessionHoldCode.slice(0, 80) : undefined,
    controllerSessionRepairRequired: job.controllerSessionRepairRequired === true ? true : undefined,
    readonly: typeof job.readonly === "boolean" ? job.readonly : undefined,
    parentJobId: typeof job.parentJobId === "string" ? job.parentJobId.slice(0, 120) : undefined,
    dependsOn: Array.isArray(job.dependsOn) ? job.dependsOn.slice(0, 16).map((id: unknown) => String(id).slice(0, 120)) : undefined,
    planParentMissionId: job.planParentMissionId,
    planDigest: typeof job.planDigest === "string" ? job.planDigest.slice(0, 64) : undefined,
    planGeneration: typeof job.planGeneration === "number" ? job.planGeneration : undefined,
    planNodeId: typeof job.planNodeId === "string" ? job.planNodeId.slice(0, 80) : undefined,
    goalStage: typeof job.goalStage === "string" ? job.goalStage.slice(0, 40) : undefined,
    goalWorkstreamId: typeof job.goalWorkstreamId === "string" ? job.goalWorkstreamId.slice(0, 120) : undefined,
    goalWave: typeof job.goalWave === "number" ? job.goalWave : undefined,
    missionGroupId: typeof job.missionGroupId === "string" ? job.missionGroupId.slice(0, 240) : undefined,
    projectGroupId: typeof job.projectGroupId === "string" ? job.projectGroupId.slice(0, 240) : undefined,
    canonicalProjectId: typeof job.canonicalProjectId === "string" ? job.canonicalProjectId.slice(0, 120) : undefined,
    projectRepository: typeof job.projectRepository === "string" ? job.projectRepository.slice(0, 120) : undefined,
    schedulingGroupKey: typeof job.schedulingGroupKey === "string" ? job.schedulingGroupKey.slice(0, 1_200) : undefined,
    schedulingProtocolVersion: typeof job.schedulingProtocolVersion === "number" ? job.schedulingProtocolVersion : undefined,
    schedulingAdmissionId: job.schedulingAdmissionId,
    schedulingBindingDigest: typeof job.schedulingBindingDigest === "string" ? job.schedulingBindingDigest.slice(0, 64) : undefined,
    schedulingBound: job.schedulingBound === true,
    workOrderRevision: typeof job.workOrderRevision === "number" ? job.workOrderRevision : undefined,
    workOrderRevisionDigest: typeof job.workOrderRevisionDigest === "string" ? job.workOrderRevisionDigest.slice(0, 64) : undefined,
    dispatchReady: job.dispatchReady === true,
    sourceProvider: typeof job.sourceProvider === "string" ? job.sourceProvider.slice(0, 24) : undefined,
    sourceBranch: typeof job.sourceBranch === "string" ? job.sourceBranch.slice(0, 240) : undefined,
    sourceRef: typeof job.sourceRef === "string" ? job.sourceRef.slice(0, 260) : undefined,
    sourceHeadSha: typeof job.sourceHeadSha === "string" ? job.sourceHeadSha.slice(0, 80) : undefined,
    sourceObservedAt: typeof job.sourceObservedAt === "number" ? job.sourceObservedAt : undefined,
    sourceAdmissionDigest: typeof job.sourceAdmissionDigest === "string" ? job.sourceAdmissionDigest.slice(0, 64) : undefined,
    integrationBranch: typeof job.integrationBranch === "string" ? job.integrationBranch.slice(0, 240) : undefined,
    workerBranch: typeof job.workerBranch === "string" ? job.workerBranch.slice(0, 240) : undefined,
    workerLineage: typeof job.workerLineage === "string" ? job.workerLineage.slice(0, 240) : undefined,
    workspaceLineage: typeof job.workspaceLineage === "string" ? job.workspaceLineage.slice(0, 240) : undefined,
    retryLineage: typeof job.retryLineage === "string" ? job.retryLineage.slice(0, 240) : undefined,
    integrationLineage: typeof job.integrationLineage === "string" ? job.integrationLineage.slice(0, 1_200) : undefined,
    integrationAttemptId: job.integrationAttemptId,
    integrationState: typeof job.integrationState === "string" ? job.integrationState.slice(0, 40) : undefined,
    evidenceSummary: typeof job.evidenceSummary === "string" ? job.evidenceSummary.slice(0, 500) : undefined,
    branch: typeof job.branch === "string" ? job.branch.slice(0, 240) : undefined,
    pullRequestUrl: typeof job.pullRequestUrl === "string" ? job.pullRequestUrl.slice(0, 500) : undefined,
    deliveryMode: typeof job.deliveryMode === "string" ? job.deliveryMode.slice(0, 32) : undefined,
    deliveryStatus: typeof job.deliveryStatus === "string" ? job.deliveryStatus.slice(0, 32) : undefined,
    mergeCommitSha: typeof job.mergeCommitSha === "string" ? job.mergeCommitSha.slice(0, 80) : undefined,
    deliveryLeaseVersion: Math.max(0, Number(job.deliveryLeaseVersion ?? 0)),
    deliveryGeneration: Math.max(0, Number(job.deliveryGeneration ?? 0)),
    deliveryRunId: job.deliveryRunId,
    startedAt: typeof job.startedAt === "number" ? job.startedAt : undefined,
    completedAt: typeof job.completedAt === "number" ? job.completedAt : undefined,
    createdAt,
    updatedAt: Math.max(
      createdAt,
      Number(job.startedAt ?? 0),
      Number(job.heartbeatAt ?? 0),
      Number(job.completedAt ?? 0),
      Number(job.updatedAt ?? 0),
    ),
  });
}

export async function jobRuntimeFor(ctx: any, jobId: any) {
  return await ctx.db
    .query("jobRuntime")
    .withIndex("by_job", (q: any) => q.eq("jobId", jobId))
    .first();
}

/**
 * Rebuild the one bounded queue head for an immutable project group. The
 * projection is never execution authority; selected jobs are still checked
 * against their admission and attempt ledgers before reservation. Keeping one
 * row per group makes every due group index-visible regardless of backlog
 * depth in another group.
 */
export async function refreshWorkGroupQueueProjection(ctx: any, groupKey: unknown, now = Date.now()) {
  if (typeof groupKey !== "string" || !groupKey) return null;
  const groups = await ctx.db.query("workGroupScheduling")
    .withIndex("by_group", (q: any) => q.eq("groupKey", groupKey)).take(2);
  if (groups.length !== 1) return null;
  const group = groups[0];
  let head = await ctx.db.query("jobRuntime")
    .withIndex("by_group_dispatch_ready", (q: any) => q
      .eq("schedulingGroupKey", groupKey)
      .eq("status", "pending")
      .eq("schedulingBound", true)
      .eq("dispatchReady", true)
      .gte("nextRunAt", 0))
    .order("asc")
    .first();
  // A compact row is not authority. If it was corrupted wholesale (including
  // its group key), the authoritative group's durable head is still the one
  // immutable pointer that can locate and repair it. Never discover work by
  // scanning another group or by trusting a mutable label/latest pointer.
  if (!head && group.queueHeadJobId) {
    const durable: any = await ctx.db.get(group.queueHeadJobId);
    const authority = durable ? await readJobSchedulingAuthority(ctx, durable) : null;
    if (durable?.status === "pending" && durable.dispatchReady === true
      && authority?.binding.schedulingGroupKey === groupKey) {
      const repaired = projectJobRuntime(durable);
      const existing = await jobRuntimeFor(ctx, durable._id);
      if (existing) await ctx.db.replace(existing._id, repaired);
      else await ctx.db.insert("jobRuntime", repaired);
      head = repaired;
    }
  }
  const queueHeadNextRunAt = typeof head?.nextRunAt === "number" ? head.nextRunAt : undefined;
  const patch = head && queueHeadNextRunAt !== undefined ? {
    queueHeadJobId: head.jobId,
    queueHeadNextRunAt,
    queueEligible: queueHeadNextRunAt <= now,
    updatedAt: now,
  } : {
    queueHeadJobId: undefined,
    queueHeadNextRunAt: undefined,
    queueEligible: false,
    updatedAt: now,
  };
  await ctx.db.patch(group._id, patch);
  return { ...group, ...patch };
}

export async function upsertJobRuntime(ctx: any, job: any) {
  const existing = await jobRuntimeFor(ctx, job._id);
  // A rollout backfill may meet a row that a live heartbeat already created.
  // Preserve that newer activity while the authoritative status still agrees;
  // a status mismatch is recovery evidence and is rebuilt from the job.
  const source = existing && existing.status === job.status
    ? mergeJobRuntimeSource(job, {}, existing)
    : job;
  const projected = projectJobRuntime(source);
  if (existing) await ctx.db.replace(existing._id, projected);
  else await ctx.db.insert("jobRuntime", projected);
  await refreshWorkGroupQueueProjection(ctx, projected.schedulingGroupKey);
}

const LIVE_JOB_ACTIVITY_FIELDS = ["stage", "percent", "progress", "heartbeatAt", "progressAt", "providerRunState", "providerObservedAt", "updatedAt"] as const;

// Progress heartbeats intentionally do not rewrite the durable job. When a
// later authority transition patches an unrelated field (for example a pull
// request receipt), retain the newer compact activity instead of rebuilding it
// from the deliberately stale durable progress snapshot.
export function mergeJobRuntimeSource(
  job: Record<string, unknown>,
  patch: Record<string, unknown>,
  activity?: Record<string, unknown> | null,
) {
  const merged: Record<string, unknown> = { ...job, ...patch, _id: job._id };
  if (!activity) return merged;
  for (const field of LIVE_JOB_ACTIVITY_FIELDS) {
    if (!(field in patch) && activity[field] !== undefined) merged[field] = activity[field];
  }
  return merged;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- shared internal Convex document helpers follow this module's rollout-compatible shape */
export const IMMUTABLE_JOB_BINDING_FIELDS = [
  "repo", "readonly", "missionId", "planParentMissionId",
  "missionGroupId", "projectGroupId", "canonicalProjectId", "projectRepository", "schedulingGroupKey",
  "schedulingProtocolVersion", "schedulingAdmissionId", "schedulingBindingDigest", "schedulingBound",
  "sourceProvider", "sourceBranch", "sourceRef", "sourceHeadSha", "sourceObservedAt", "sourceAdmissionDigest",
  "workerBranch", "workerLineage", "workspaceLineage", "retryLineage", "integrationBranch", "integrationLineage",
] as const;

export const ACTIVE_WORK_ORDER_FIELDS = [
  "task", "policyTask", "steer", "acceptanceCriteria", "repo", "readonly",
  "model", "reasoningEffort", "backgroundExecutionProfile", "mcp", "toolScope", "deliveryMode", "risk",
  "approvalRequired", "approvalReason", "agentId", "agentRole", "machineClass",
  "triggerMachinePreset", "triggerMachineReason",
  "workOrderProtocolVersion", "workOrderRevision", "workOrderRevisionId", "workOrderRevisionDigest",
] as const;

export function identityForJob(job: any) {
  const jobId = String(job._id);
  return workItemIdentity({
    missionId: job.missionId ?? `standalone-${jobId}`,
    jobId,
    workstreamId: job.goalWorkstreamId,
    readonly: Boolean(job.readonly || !job.repo),
  });
}

