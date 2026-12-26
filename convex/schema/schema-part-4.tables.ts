import { defineTable } from "convex/server";
import { v } from "convex/values";
import { backgroundExecutionProfileValidator } from "./project-source-admission.tables";

export const SCHEMA_PART_4 = {

  jobs: defineTable({
    admissionProtocolVersion: v.optional(v.number()),
    protocolHoldReason: v.optional(v.string()),
    repo: v.optional(v.string()),
    task: v.string(),
    policyTask: v.optional(v.string()),
    status: v.string(), // pending | dispatching | running | done | error
    result: v.optional(v.string()),
    readonly: v.optional(v.boolean()), // if true, runner never commits/pushes
    model: v.optional(v.string()), // optional Codex tier override (luna|terra|sol)
    reasoningEffort: v.optional(v.string()), // optional per-job override (low|medium|high|max)
    backgroundExecutionProfile: v.optional(backgroundExecutionProfileValidator),
    mcp: v.optional(v.array(v.string())), // MCP servers to attach (playwright, context7)
    toolScope: v.optional(v.array(v.string())),
    agentRole: v.optional(v.string()),
    machineClass: v.optional(v.string()),
    triggerMachinePreset: v.optional(v.string()),
    triggerMachineReason: v.optional(v.string()),
    triggerObservedMachinePreset: v.optional(v.string()),
    triggerObservedMachineReason: v.optional(v.string()),
    triggerPlatformAttempt: v.optional(v.number()),
    incidentId: v.optional(v.string()), // set on self-repair jobs → resolves the incident on success
    retried: v.optional(v.boolean()), // failed once already — no second retry
    missionId: v.optional(v.string()), // part of an orchestrated fleet
    // Additive provenance only. Future supervisor mutations bind each admitted
    // job to the exact epoch and immutable decision receipt that created it.
    supervisorEpoch: v.optional(v.number()),
    supervisorDecisionKey: v.optional(v.string()),
    supervisorJobOrdinal: v.optional(v.number()),
    label: v.optional(v.string()), // short fleet-view label ("pricing research")
    progress: v.optional(v.string()), // live activity line the runner streams
    log: v.optional(v.string()), // rolling CLI session transcript tail (pill live view)
    // Durable work-control metadata. Trigger executes bounded segments; these
    // fields let the supervisor resume the same branch for hours or days while
    // the UI reports real state rather than an elapsed-time guess.
    originThreadId: v.optional(v.string()),
    originTurnId: v.optional(v.string()),
    // conversation = Daniel explicitly asked for this work; system = routine
    // maintenance/monitoring. System work remains observable in project and
    // agent views but does not occupy the live conversation strip.
    visibility: v.optional(v.union(v.literal("conversation"), v.literal("system"))),
    agentId: v.optional(v.string()),
    risk: v.optional(v.string()), // low | medium | high | consequential
    priority: v.optional(v.number()), // 0-100
    approvalRequired: v.optional(v.boolean()),
    approvalReason: v.optional(v.string()),
    approvalStatus: v.optional(v.string()), // pending | approved | declined
    stage: v.optional(v.string()),
    percent: v.optional(v.number()),
    // Liveness and progress deliberately have separate clocks. A worker can
    // still be alive while making no durable, causal progress.
    progressAt: v.optional(v.number()),
    stallCount: v.optional(v.number()),
    stalledAt: v.optional(v.number()),
    stallReason: v.optional(v.string()),
    steer: v.optional(v.string()),
    steerRevision: v.optional(v.number()),
    heartbeatAt: v.optional(v.number()),
    nextRunAt: v.optional(v.number()), // retry/continuation eligibility; prevents hot-loop retries
    // Trigger-native fleet dispatch. A short reservation fences one exact job
    // before its independent cloud run is created; the worker run id then
    // connects Trigger Realtime to the durable Convex work record.
    dispatchId: v.optional(v.string()),
    dispatchGeneration: v.optional(v.number()),
    dispatchPhase: v.optional(v.string()),
    dispatchReceiptId: v.optional(v.id("dispatchReceipts")),
    dispatchReceiptDigest: v.optional(v.string()),
    dispatchPayloadDigest: v.optional(v.string()),
    // Snapshot produced by the claim transaction. Exact redelivery returns
    // this immutable envelope rather than re-reading changing upstream work.
    upstreamEvidence: v.optional(v.array(v.object({
      label: v.string(), status: v.string(), result: v.string(), verificationNote: v.string(),
      planDigest: v.optional(v.string()), planGeneration: v.optional(v.number()),
      sourceNodeId: v.optional(v.string()), sourceJobId: v.optional(v.string()),
      sourceAttempt: v.optional(v.number()), sourceSteerRevision: v.optional(v.number()),
      workOrderRevisionDigest: v.optional(v.string()),
      reviewReceiptDigest: v.optional(v.string()), integrationReceiptDigest: v.optional(v.string()),
      repository: v.optional(v.string()), sourceBranch: v.optional(v.string()), sourceHeadSha: v.optional(v.string()),
      integrationBranch: v.optional(v.string()), integrationHeadSha: v.optional(v.string()),
      artifactRefs: v.optional(v.array(v.string())), resultDigest: v.optional(v.string()),
      handoffPayloadDigest: v.optional(v.string()),
    }))),
    dispatchLeaseUntil: v.optional(v.number()),
    dispatchReason: v.optional(v.string()),
    workerRunId: v.optional(v.string()),
    // New Trigger claims opt into the exact heartbeat fence. Keep this
    // optional for a short rolling-deploy handoff so an already-running
    // legacy worker cannot be reaped merely because it predates the field.
    heartbeatProtocolVersion: v.optional(v.literal(2)),
    workerRuntime: v.optional(v.string()),
    providerRunState: v.optional(v.string()),
    providerObservedAt: v.optional(v.number()),
    providerEffectLeaseUntil: v.optional(v.number()),
    // Exact reason for a system-held cloud setup pause. It is deliberately
    // separate from human-readable progress so bounded cleanup never parses
    // broad failure text.
    cloudWorkspaceBlockCode: v.optional(v.string()),
    // Machine-readable terminal controller-session hold. This only records a
    // known-safe, finite error code; session credentials never enter Convex.
    controllerSessionHoldCode: v.optional(v.string()),
    controllerSessionRepairGeneration: v.optional(v.number()),
    controllerSessionRepairRequired: v.optional(v.boolean()),
    checkpoint: v.optional(v.string()),
    attempt: v.optional(v.number()),
    maxAttempts: v.optional(v.number()),
    parentJobId: v.optional(v.string()),
    dependsOn: v.optional(v.array(v.string())),
    // Immutable parent-plan binding for executable Goal Mode DAG nodes. A job
    // may live in a repository child mission, but this authority never moves.
    planParentMissionId: v.optional(v.id("missions")),
    planDigest: v.optional(v.string()),
    planGeneration: v.optional(v.number()),
    planNodeId: v.optional(v.string()),
    goalStage: v.optional(v.string()), // planning | building | validating | refining
    goalWorkstreamId: v.optional(v.string()),
    goalWave: v.optional(v.number()),
    // Immutable scheduler admission. missionGroupId is the top-level request;
    // projectGroupId is its executable repository/evidence child. The group
    // key also includes projectRepository and is never derived from a label,
    // UI selection, branch, or latest pointer during dispatch.
    missionGroupId: v.optional(v.string()),
    projectGroupId: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    projectRepository: v.optional(v.string()),
    schedulingGroupKey: v.optional(v.string()),
    schedulingProtocolVersion: v.optional(v.number()),
    schedulingAdmissionId: v.optional(v.id("jobSchedulingAdmissions")),
    schedulingBindingDigest: v.optional(v.string()),
    schedulingBound: v.optional(v.boolean()),
    workOrderProtocolVersion: v.optional(v.number()),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevisionDigest: v.optional(v.string()),
    pendingWorkOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    pendingWorkOrderRevisionDigest: v.optional(v.string()),
    // False keeps dependency-blocked and historical unbound work out of the
    // hot due index; completion/migration explicitly promotes it.
    dispatchReady: v.optional(v.boolean()),
    acceptanceCriteria: v.optional(v.array(v.string())),
    modelReason: v.optional(v.string()),
    // Immutable work-item isolation identities. `branch` remains the legacy
    // display/transport alias for workerBranch during the rollout.
    sourceProvider: v.optional(v.string()),
    sourceBranch: v.optional(v.string()),
    sourceRef: v.optional(v.string()),
    sourceHeadSha: v.optional(v.string()),
    sourceObservedAt: v.optional(v.number()),
    sourceAdmissionDigest: v.optional(v.string()),
    integrationBranch: v.optional(v.string()),
    workerBranch: v.optional(v.string()),
    workerLineage: v.optional(v.string()),
    workspaceLineage: v.optional(v.string()),
    retryLineage: v.optional(v.string()),
    integrationLineage: v.optional(v.string()),
    integrationAttemptId: v.optional(v.id("integrationAttempts")),
    integrationState: v.optional(v.string()),
    evidenceSummary: v.optional(v.string()),
    branch: v.optional(v.string()),
    pullRequestUrl: v.optional(v.string()),
    // read_only = evidence only; auto_merge = the delivery controller merges
    // a verified branch in Daniel's org; manual = protected external action.
    deliveryMode: v.optional(v.string()),
    deliveryStatus: v.optional(v.string()), // branch | pull_request | merged | blocked
    mergeCommitSha: v.optional(v.string()),
    mergedAt: v.optional(v.number()),
    // Monotonic controller linearization token for consequential delivery.
    deliveryLeaseVersion: v.optional(v.number()),
    // Delivery retries are distinct from specialist work attempts. They retain
    // a pointer to the immutable source review without relabelling it.
    deliveryGeneration: v.optional(v.number()),
    deliveryRunId: v.optional(v.string()),
    // The active controller generation is an authority pointer, not merely
    // display state.  A specialist never owns this row after review.
    activeDeliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    // Controller-owned delivery lease.  The opaque token never reaches an
    // agent sandbox; its version makes stale controller writes harmless.
    deliveryLeaseOwner: v.optional(v.string()),
    deliveryLeaseToken: v.optional(v.string()),
    deliveryLeaseUntil: v.optional(v.number()),
    // One job-wide causal cursor. Attempt cursors are retained for rolling
    // compatibility, but new events are ordered against this single cursor.
    lifecycleSequence: v.optional(v.number()),
    lifecycleEventKey: v.optional(v.string()),
    // A signed controller receipt is persisted before repository delivery.
    reviewReceiptJson: v.optional(v.string()),
    reviewReceiptSignature: v.optional(v.string()),
    // Compact pointer only. The potentially large immutable review document
    // lives in reviewReceipts, never on this hot control document.
    reviewReceiptId: v.optional(v.id("reviewReceipts")),
    reviewReceiptDigest: v.optional(v.string()),
    verificationVerdict: v.optional(v.string()), // pass | unavailable
    verificationNote: v.optional(v.string()),
    verifiedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_status", ["status", "createdAt"])
    .index("by_status_next_run", ["status", "nextRunAt"])
    .index("by_mission", ["missionId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_agent", ["agentId", "createdAt"])
    .index("by_visibility_status", ["visibility", "status", "createdAt"])
    .index("by_status_provider_observed", ["status", "providerRunState", "providerObservedAt"])
};

