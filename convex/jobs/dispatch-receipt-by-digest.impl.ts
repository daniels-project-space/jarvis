import { query } from "../_generated/server";
import { verifiedGoalHandoffsForJob } from "../goalHandoffs";
import { readAttemptExecutionAuthority } from "../controlPlane";
import { resolveBackgroundExecutionProfile, resolveBackgroundExecutionProfileForWorkOrder } from "../../src/lib/background-execution-profile";

export async function dispatchReceiptByDigest(ctx: any, digest: string) {
  const rows = await ctx.db.query("dispatchReceipts")
    .withIndex("by_digest", (q: any) => q.eq("receiptDigest", digest))
    .take(2);
  return rows.length === 1 ? rows[0] : null;
}

export function dispatchReceiptMatchesRequest(receipt: any, row: any, a: any) {
  return Boolean(receipt
    && receipt.jobId === row._id
    && receipt.attempt === a.expectedAttempt
    && receipt.generation === a.dispatchGeneration
    && receipt.phase === a.dispatchPhase
    && receipt.dispatchId === a.dispatchId
    && receipt.receiptDigest === a.dispatchReceiptDigest
    && receipt.payloadDigest === a.dispatchPayloadDigest
    && receipt.authorityDigest === a.authorityDigest
    && receipt.workOrderRevisionDigest === a.workOrderRevisionDigest
    && receipt.triggerMachinePreset === a.triggerMachinePreset
    && receipt.triggerMachineReason === a.triggerMachineReason);
}

/* eslint-enable @typescript-eslint/no-explicit-any */

export async function claimedJob(ctx: any, j: any, upstreamEvidence: readonly any[] = []) {
  const attemptAuthority = await readAttemptExecutionAuthority(ctx, j, j.attempt ?? 1);
  if (!attemptAuthority) return null;
  const order = attemptAuthority.workOrder;
  const executionProfile = order.backgroundExecutionProfile === undefined
    ? resolveBackgroundExecutionProfileForWorkOrder({
      modelTier: order.minimumModel,
      readonly: order.readonly,
      repositoryCapabilities: order.toolScope,
    })
    : resolveBackgroundExecutionProfile(order.backgroundExecutionProfile);
  if (!executionProfile.accepted) return null;
  const delivery: any = j.activeDeliveryAttemptId ? await ctx.db.get(j.activeDeliveryAttemptId) : null;
  return {
    jobId: j._id,
    task: order.executableTask,
    policyTask: order.policyTask,
    repo: order.repository ?? null,
    readonly: order.readonly,
    model: order.minimumModel,
    reasoningEffort: order.minimumReasoningEffort,
    backgroundExecutionProfile: executionProfile.profile,
    mcp: [...order.mcpScope],
    toolScope: [...order.toolScope],
    agentRole: order.agentRole,
    machineClass: order.machineClass,
    triggerMachinePreset: order.triggerMachinePreset,
    triggerMachineReason: order.triggerMachineReason,
    triggerObservedMachinePreset: j.triggerObservedMachinePreset ?? null,
    triggerObservedMachineReason: j.triggerObservedMachineReason ?? null,
    triggerPlatformAttempt: j.triggerPlatformAttempt ?? null,
    dispatchId: j.dispatchId ?? null,
    dispatchGeneration: j.dispatchGeneration ?? null,
    dispatchPhase: j.dispatchPhase ?? null,
    dispatchReceiptDigest: j.dispatchReceiptDigest ?? null,
    dispatchPayloadDigest: j.dispatchPayloadDigest ?? null,
    workOrderRevisionId: attemptAuthority.workOrderRevisionId,
    workOrderRevision: attemptAuthority.workOrderRevision,
    workOrderRevisionDigest: attemptAuthority.workOrderRevisionDigest,
    incidentId: j.incidentId ?? null,
    retried: j.retried ?? false,
    missionId: j.missionId ?? null,
    missionGroupId: j.missionGroupId ?? null,
    projectGroupId: j.projectGroupId ?? null,
    projectRepository: order.repository ?? null,
    schedulingGroupKey: j.schedulingGroupKey ?? null,
    canonicalProjectId: j.canonicalProjectId ?? null,
    sourceProvider: j.sourceProvider ?? null,
    sourceRef: j.sourceRef ?? null,
    sourceObservedAt: j.sourceObservedAt ?? null,
    sourceAdmissionDigest: j.sourceAdmissionDigest ?? null,
    schedulingBindingDigest: j.schedulingBindingDigest ?? null,
    authorityDigest: attemptAuthority.authorityDigest,
    label: j.label ?? null,
    originThreadId: j.originThreadId ?? "main",
    originTurnId: j.originTurnId ?? null,
    agentId: order.agentId,
    risk: order.risk,
    priority: j.priority ?? 50,
    attempt: j.attempt ?? 1,
    maxAttempts: j.maxAttempts ?? 12,
    checkpoint: j.checkpoint ?? null,
    result: j.result ?? null,
    branch: j.branch ?? null,
    sourceBranch: j.sourceBranch ?? null,
    sourceHeadSha: j.sourceHeadSha ?? null,
    integrationBranch: j.integrationBranch ?? null,
    workerBranch: j.workerBranch ?? null,
    workerLineage: j.workerLineage ?? null,
    workspaceLineage: j.workspaceLineage ?? null,
    retryLineage: j.retryLineage ?? null,
    integrationAttemptId: j.integrationAttemptId ?? null,
    integrationState: j.integrationState ?? null,
    deliveryMode: order.deliveryPolicy,
    deliveryStatus: j.deliveryStatus ?? null,
    pullRequestUrl: j.pullRequestUrl ?? null,
    mergeCommitSha: j.mergeCommitSha ?? null,
    sourceWorkAttempt: j.attempt ?? 1,
    deliveryGeneration: j.deliveryGeneration ?? null,
    deliveryRunId: j.deliveryRunId ?? null,
    workerRunId: j.workerRunId ?? null,
    activeDeliveryAttemptId: j.activeDeliveryAttemptId ?? null,
    deliveryOutcome: delivery?.outcome ?? null,
    deliveryPolicy: delivery?.policy ?? null,
    deliveryStep: delivery?.currentStep ?? null,
    deliveryReviewKeyId: delivery?.reviewKeyId ?? null,
    deliveryPullRequestNumber: delivery?.pullRequestNumber ?? null,
    deliveryPullRequestUrl: delivery?.pullRequestUrl ?? null,
    deliveryPullRequestNodeId: delivery?.pullRequestNodeId ?? null,
    deliveryPullRequestDraft: delivery?.pullRequestDraft ?? null,
    deliveryObservedHeadSha: delivery?.observedPullRequestHead ?? null,
    deliveryObservedBaseSha: delivery?.observedPullRequestBase ?? null,
    deliveryMergeCommitSha: delivery?.mergeCommitSha ?? null,
    deliveryPreparedEffectKind: delivery?.preparedEffectKind ?? null,
    deliveryProviderObservation: delivery?.providerObservation ?? null,
    verificationVerdict: j.verificationVerdict ?? null,
    verificationNote: j.verificationNote ?? null,
    reviewReceiptId: j.reviewReceiptId ?? null,
    reviewReceiptDigest: j.reviewReceiptDigest ?? null,
    reviewReceiptSignature: j.reviewReceiptSignature ?? null,
    acceptanceCriteria: [...order.acceptanceCriteria],
    modelReason: j.modelReason ?? null,
    parentJobId: j.parentJobId ?? null,
    planParentMissionId: j.planParentMissionId ?? null,
    planDigest: j.planDigest ?? null,
    planGeneration: j.planGeneration ?? null,
    planNodeId: j.planNodeId ?? null,
    goalStage: j.goalStage ?? null,
    goalWorkstreamId: j.goalWorkstreamId ?? null,
    goalWave: j.goalWave ?? 0,
    steer: order.steeringInstruction ?? null,
    steerRevision: j.steerRevision ?? 0,
    upstreamEvidence,
  };
}

export async function upstreamEvidenceForClaim(ctx: any, j: any) {
  if (j.planParentMissionId) return await verifiedGoalHandoffsForJob(ctx, j);
  // Dependencies are an explicit contract, not an invitation to read all
  // mission siblings. Preserve declared order so the claim snapshot is stable.
  const upstreamRows = await Promise.all((j.dependsOn ?? []).slice(0, 8).map(async (dependency: string) => {
    const id = ctx.db.normalizeId("jobs", dependency);
    return id ? await ctx.db.get(id) : null;
  }));
  return upstreamRows
    .filter((row: any) => row && row._id !== j._id && row.status === "done" && String(row.result ?? "").trim())
    .map((row: any) => ({
      label: String(row.label ?? row.task ?? "Upstream workstream").slice(0, 120), status: row.status,
      result: String(row.result).slice(0, 1_400), verificationNote: String(row.verificationNote ?? "").slice(0, 300),
    }));
}

