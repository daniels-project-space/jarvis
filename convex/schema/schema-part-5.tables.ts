import { defineTable } from "convex/server";
import { v } from "convex/values";
import { backgroundExecutionProfileValidator } from "./project-source-admission.tables";

export const SCHEMA_PART_5 = {

  // Compact control-plane read model. Live subscriptions, scheduler polls and
  // execution lease checks use this table instead of materialising the much
  // larger durable jobs (task/result/checkpoint/transcript). Durable state
  // transitions still commit to jobs and update this projection atomically.
  jobRuntime: defineTable({
    jobId: v.id("jobs"),
    admissionProtocolVersion: v.optional(v.number()),
    protocolHoldReason: v.optional(v.string()),
    task: v.string(),
    label: v.optional(v.string()),
    repo: v.optional(v.string()),
    status: v.string(),
    visibility: v.optional(v.string()),
    incidentId: v.optional(v.string()),
    missionId: v.optional(v.string()),
    originThreadId: v.optional(v.string()),
    agentId: v.optional(v.string()),
    model: v.optional(v.string()),
    reasoningEffort: v.optional(v.string()),
    modelReason: v.optional(v.string()),
    agentRole: v.optional(v.string()),
    machineClass: v.optional(v.string()),
    triggerMachinePreset: v.optional(v.string()),
    triggerMachineReason: v.optional(v.string()),
    triggerObservedMachinePreset: v.optional(v.string()),
    triggerObservedMachineReason: v.optional(v.string()),
    triggerPlatformAttempt: v.optional(v.number()),
    risk: v.optional(v.string()),
    priority: v.number(),
    approvalRequired: v.optional(v.boolean()),
    approvalStatus: v.optional(v.string()),
    stage: v.string(),
    percent: v.number(),
    progress: v.optional(v.string()),
    // Optional during the first projection rollout. The bounded migration
    // supplies these values before a later schema-tightening release.
    progressAt: v.optional(v.number()),
    stallCount: v.optional(v.number()),
    stalledAt: v.optional(v.number()),
    stallReason: v.optional(v.string()),
    steerRevision: v.optional(v.number()),
    // A compact one-index read model for live UI work. This stays optional in
    // rollout one so existing runtime rows remain schema-valid.
    active: v.optional(v.boolean()),
    // True only while a paused specialist still owns the one claimed dispatch
    // allowed to submit a final checkpoint. This prevents ordinary paused
    // history from starving the bounded liveness reconciler.
    pauseCheckpointPending: v.optional(v.boolean()),
    attempt: v.number(),
    maxAttempts: v.number(),
    heartbeatAt: v.number(),
    nextRunAt: v.optional(v.number()),
    dispatchId: v.optional(v.string()),
    dispatchGeneration: v.optional(v.number()),
    dispatchPhase: v.optional(v.string()),
    dispatchReceiptId: v.optional(v.id("dispatchReceipts")),
    dispatchReceiptDigest: v.optional(v.string()),
    dispatchPayloadDigest: v.optional(v.string()),
    dispatchLeaseUntil: v.optional(v.number()),
    workerRunId: v.optional(v.string()),
    workerRuntime: v.optional(v.string()),
    providerRunState: v.optional(v.string()),
    providerObservedAt: v.optional(v.number()),
    providerEffectLeaseUntil: v.optional(v.number()),
    cloudWorkspaceBlockCode: v.optional(v.string()),
    controllerSessionHoldCode: v.optional(v.string()),
    controllerSessionRepairGeneration: v.optional(v.number()),
    controllerSessionRepairRequired: v.optional(v.boolean()),
    readonly: v.optional(v.boolean()),
    parentJobId: v.optional(v.string()),
    dependsOn: v.optional(v.array(v.string())),
    planParentMissionId: v.optional(v.id("missions")),
    planDigest: v.optional(v.string()),
    planGeneration: v.optional(v.number()),
    planNodeId: v.optional(v.string()),
    goalStage: v.optional(v.string()),
    goalWorkstreamId: v.optional(v.string()),
    goalWave: v.optional(v.number()),
    missionGroupId: v.optional(v.string()),
    projectGroupId: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    projectRepository: v.optional(v.string()),
    schedulingGroupKey: v.optional(v.string()),
    schedulingProtocolVersion: v.optional(v.number()),
    schedulingAdmissionId: v.optional(v.id("jobSchedulingAdmissions")),
    schedulingBindingDigest: v.optional(v.string()),
    schedulingBound: v.optional(v.boolean()),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    dispatchReady: v.optional(v.boolean()),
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
    deliveryMode: v.optional(v.string()),
    deliveryStatus: v.optional(v.string()),
    mergeCommitSha: v.optional(v.string()),
    deliveryLeaseVersion: v.optional(v.number()),
    deliveryGeneration: v.optional(v.number()),
    deliveryRunId: v.optional(v.string()),
    deliveryLeaseUntil: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_job", ["jobId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_status_priority", ["status", "priority", "createdAt"])
    .index("by_status_next_run", ["status", "nextRunAt", "createdAt"])
    .index("by_dispatch_ready", ["status", "schedulingBound", "dispatchReady", "nextRunAt", "createdAt"])
    .index("by_group_dispatch_ready", ["schedulingGroupKey", "status", "schedulingBound", "dispatchReady", "nextRunAt", "createdAt"])
    .index("by_status_scheduling_bound", ["status", "schedulingBound", "priority", "createdAt"])
    .index("by_status_heartbeat", ["status", "heartbeatAt"])
    .index("by_pause_checkpoint_heartbeat", [
      "status",
      "pauseCheckpointPending",
      "heartbeatAt",
    ])
    .index("by_status_progress", ["status", "progressAt"])
    .index("by_status_dispatch_lease", ["status", "dispatchLeaseUntil"])
    .index("by_controller_session_repair", ["controllerSessionRepairRequired", "status", "updatedAt"])
    .index("by_active_priority", ["active", "priority", "createdAt"])
    .index("by_visibility_status_priority", ["visibility", "status", "priority", "createdAt"])
    .index("by_thread_visibility_status_priority", ["originThreadId", "visibility", "status", "priority", "createdAt"])
    .index("by_thread_visibility_active_priority", ["originThreadId", "visibility", "active", "priority", "createdAt"])
    // Powers the main (non-embedded) page's fleet-wide command center: every
    // active conversation-visibility job across every thread, not just the
    // one currently active thread. See convex/commandCenter.ts:fleetSnapshot.
    .index("by_visibility_active_priority", ["visibility", "active", "priority", "createdAt"])
    .index("by_plan_parent_generation_node", ["planParentMissionId", "planGeneration", "planNodeId"])
    .index("by_mission", ["missionId", "createdAt"])
    .index("by_mission_active_priority", [
      "missionId",
      "active",
      "priority",
      "createdAt",
    ]),

  // Durable fair-queue state for one immutable executable project group.
  // Rows are admitted atomically with jobs and survive worker/controller
  // retries; the scheduler never treats a mutable "latest" row as authority.
  workGroupScheduling: defineTable({
    groupKey: v.string(),
    missionGroupId: v.string(),
    projectGroupId: v.string(),
    canonicalProjectId: v.optional(v.string()),
    projectRepository: v.optional(v.string()),
    // One indexed queue head per immutable group replaces sampling arbitrary
    // ends of the global jobs index. `queueEligible` is a durable time cursor:
    // future heads become eligible in bounded due pages, and reservations
    // move the group behind every not-yet-served peer.
    queueHeadJobId: v.optional(v.id("jobs")),
    queueHeadNextRunAt: v.optional(v.number()),
    queueEligible: v.optional(v.boolean()),
    lastServedSequence: v.number(),
    reservationCount: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_group", ["groupKey"])
    .index("by_queue_due", ["queueEligible", "queueHeadNextRunAt", "groupKey"])
    .index("by_queue_service", ["queueEligible", "lastServedSequence", "groupKey"]),

  // Per-job immutable admission prevents a wholesale rewrite of the mutable
  // job document from moving work to another mission or repository group.
  jobSchedulingAdmissions: defineTable({
    jobId: v.id("jobs"),
    protocolVersion: v.optional(v.number()),
    missionGroupId: v.string(),
    projectGroupId: v.string(),
    canonicalProjectId: v.optional(v.string()),
    projectRepository: v.optional(v.string()),
    schedulingGroupKey: v.string(),
    readonly: v.optional(v.boolean()),
    sourceProvider: v.optional(v.string()),
    sourceBranch: v.optional(v.string()),
    sourceRef: v.optional(v.string()),
    sourceHeadSha: v.optional(v.string()),
    sourceObservedAt: v.optional(v.number()),
    sourceAdmissionDigest: v.optional(v.string()),
    workerBranch: v.optional(v.string()),
    workerLineage: v.optional(v.string()),
    workspaceLineage: v.optional(v.string()),
    retryLineage: v.optional(v.string()),
    integrationBranch: v.optional(v.string()),
    integrationLineage: v.optional(v.string()),
    bindingDigest: v.optional(v.string()),
    initialWorkOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    initialWorkOrderRevisionDigest: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_job", ["jobId"])
    .index("by_group", ["schedulingGroupKey", "jobId"]),

  // Append-only executable authority. Mutable progress, logs, results,
  // checkpoints and provider observations are deliberately excluded.
  workOrderRevisions: defineTable({
    protocolVersion: v.number(),
    jobId: v.id("jobs"),
    revision: v.number(),
    parentRevisionId: v.optional(v.id("workOrderRevisions")),
    parentRevisionDigest: v.optional(v.string()),
    executableTask: v.string(),
    policyTask: v.string(),
    steeringInstruction: v.optional(v.string()),
    acceptanceCriteria: v.array(v.string()),
    schedulingBindingDigest: v.string(),
    canonicalProjectId: v.string(),
    repository: v.optional(v.string()),
    sourceProvider: v.string(),
    sourceBranch: v.optional(v.string()),
    sourceRef: v.optional(v.string()),
    sourceHeadSha: v.optional(v.string()),
    sourceObservedAt: v.number(),
    sourceAdmissionDigest: v.string(),
    readonly: v.boolean(),
    toolScope: v.array(v.string()),
    mcpScope: v.array(v.string()),
    deliveryPolicy: v.string(),
    risk: v.string(),
    approvalRequired: v.boolean(),
    approvalReason: v.optional(v.string()),
    approvalResult: v.string(),
    agentId: v.string(),
    agentRole: v.string(),
    minimumModel: v.string(),
    minimumReasoningEffort: v.string(),
    // Optional only for active protocol-v2 rows created before the execution
    // profile existed. New work orders must carry the hashed snapshot.
    backgroundExecutionProfile: v.optional(backgroundExecutionProfileValidator),
    machineClass: v.string(),
    // Optional only for Convex-first rollout compatibility. Protocol-v2
    // readers reject historical rows that do not carry both exact bindings.
    triggerMachinePreset: v.optional(v.string()),
    triggerMachineReason: v.optional(v.string()),
    revisionDigest: v.string(),
    createdAt: v.number(),
  })
    .index("by_job_revision", ["jobId", "revision"])
    .index("by_job_digest", ["jobId", "revisionDigest"]),

  // One optimistic-concurrency fence allocates monotonically increasing fair
  // service tickets across every background mission/project group.
  dispatchSchedulerState: defineTable({
    key: v.string(),
    nextSequence: v.number(),
    lastGroupKey: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_key", ["key"])
};

