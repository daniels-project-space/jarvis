import { defineTable } from "convex/server";
import { v } from "convex/values";

export const SCHEMA_PART_9 = {

  // One compact immutable receipt per successful node execution generation.
  // Full reviews, integration manifests and artifacts remain in their cold
  // authority tables and are loaded only by validators or explicit detail UI.
  goalHandoffs: defineTable({
    handoffProtocolVersion: v.optional(v.number()),
    parentMissionId: v.id("missions"),
    planDigest: v.string(),
    planGeneration: v.number(),
    sourceNodeId: v.string(),
    sourceJobId: v.id("jobs"),
    sourceAttempt: v.number(),
    sourceSteerRevision: v.number(),
    authorityDigest: v.optional(v.string()),
    schedulingBindingDigest: v.optional(v.string()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    workReceiptId: v.optional(v.id("workReceipts")),
    workReceiptDigest: v.optional(v.string()),
    acceptedResultDigest: v.optional(v.string()),
    evidenceDigest: v.optional(v.string()),
    terminalEventKey: v.optional(v.string()),
    reviewReceiptId: v.optional(v.id("reviewReceipts")),
    reviewReceiptDigest: v.optional(v.string()),
    integrationAttemptId: v.optional(v.id("integrationAttempts")),
    integrationAttempt: v.optional(v.number()),
    integrationGeneration: v.optional(v.number()),
    integrationEffectId: v.optional(v.string()),
    integrationBindingDigest: v.optional(v.string()),
    integrationTerminalReceiptId: v.optional(v.id("integrationTerminalReceipts")),
    integrationTerminalReceiptDigest: v.optional(v.string()),
    integrationReceiptDigest: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    repository: v.optional(v.string()),
    sourceAdmissionDigest: v.optional(v.string()),
    sourceBranch: v.optional(v.string()),
    sourceHeadSha: v.optional(v.string()),
    integrationBranch: v.optional(v.string()),
    integrationHeadSha: v.optional(v.string()),
    artifactRefs: v.array(v.string()),
    acceptedResultProjectionDigest: v.optional(v.string()),
    handoffPayloadDigest: v.optional(v.string()),
    resultDigest: v.string(),
    summary: v.string(),
    createdAt: v.number(),
  })
    .index("by_source_attempt", ["sourceJobId", "sourceAttempt", "planGeneration"])
    .index("by_parent_generation", ["parentMissionId", "planGeneration", "sourceNodeId"]),

  // Mission integration is distinct from specialist delivery. These rows are
  // append-only generations around one immutable review receipt. Exactly one
  // row per mission can hold the controller lease and advance the integration
  // ref; conflicts create focused repair jobs instead of replaying siblings.
  integrationAttempts: defineTable({
    missionId: v.id("missions"),
    jobId: v.id("jobs"),
    workAttempt: v.number(),
    generation: v.number(),
    revisionWave: v.number(),
    workstreamId: v.string(),
    repository: v.string(),
    authorityDigest: v.optional(v.string()),
    schedulingBindingDigest: v.optional(v.string()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    missionGroupId: v.optional(v.string()),
    projectGroupId: v.optional(v.string()),
    integrationLineage: v.optional(v.string()),
    sourceBranch: v.string(),
    workerBranch: v.string(),
    integrationBranch: v.string(),
    reviewReceiptId: v.id("reviewReceipts"),
    reviewReceiptDigest: v.string(),
    reviewedBaseSha: v.string(),
    reviewedHeadSha: v.string(),
    reviewedHeadTreeSha: v.string(),
    reviewedDiffSha256: v.string(),
    status: v.string(), // queued | claimed | prepared | provider_waiting | integrated | conflict | stale | cancelled
    controllerRunId: v.optional(v.string()),
    leaseOwner: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseVersion: v.number(),
    leaseUntil: v.optional(v.number()),
    expectedIntegrationBaseSha: v.optional(v.string()),
    // Timestamp of the exact earlier provider observation that proved the
    // expected base. Focused repair inherits it; Convex never fabricates a
    // fresh observation timestamp for an unobserved ref.
    expectedIntegrationBaseObservedAt: v.optional(v.number()),
    // Exact persisted old ref identity for GitHub updateRefs. The zero OID is
    // used only when the mission integration ref was intentionally absent.
    expectedIntegrationRefSha: v.optional(v.string()),
    preparedEffectId: v.optional(v.string()),
    preparedIntegrationHeadSha: v.optional(v.string()),
    preparedIntegrationTreeSha: v.optional(v.string()),
    providerObservation: v.optional(v.string()),
    providerObservedHeadSha: v.optional(v.string()),
    providerEffectCount: v.optional(v.number()),
    controllerState: v.optional(v.string()),
    controllerStateSince: v.optional(v.number()),
    controllerDeadlineAt: v.optional(v.number()),
    controllerHeartbeatAt: v.optional(v.number()),
    controlRequested: v.optional(v.string()), // pause | cancel | steer
    controlRequestedAt: v.optional(v.number()),
    reconcileAfter: v.optional(v.number()),
    // Set only when bounded automatic reconciliation yields to Daniel. The
    // attempt remains a nonterminal FIFO head and resume clears this marker.
    reconciliationAttentionAt: v.optional(v.number()),
    effects: v.optional(v.array(v.object({
      effectId: v.string(),
      effectKind: v.string(),
      provider: v.string(),
      providerIdentity: v.string(),
      providerMethod: v.string(),
      providerTarget: v.string(),
      requestDigest: v.string(),
      expectedBaseSha: v.optional(v.string()),
      headSha: v.string(),
      treeSha: v.string(),
      preparedAt: v.number(),
      observation: v.optional(v.string()),
      providerHeadSha: v.optional(v.string()),
      providerResponse: v.optional(v.string()),
      observedAt: v.optional(v.number()),
    }))),
    outcome: v.optional(v.string()),
    retryReason: v.optional(v.string()),
    cumulativeRetries: v.number(),
    repairJobId: v.optional(v.id("jobs")),
    terminalReceiptDigest: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_mission_status", ["missionId", "status", "createdAt"])
    .index("by_mission_generation", ["missionId", "generation"])
    .index("by_job_attempt", ["jobId", "workAttempt"])
    .index("by_status_created", ["status", "createdAt"])
    .index("by_mission_repository_status_generation", ["missionId", "repository", "status", "generation"]),

  // Provider writes are cold, independently replayable effects. Integration
  // attempts retain only compact pointers/state so large exact responses and
  // long object-staging lineages never inflate dispatch/heartbeat documents.
  integrationProviderEffects: defineTable({
    integrationAttemptId: v.id("integrationAttempts"),
    effectId: v.string(),
    effectKind: v.string(),
    provider: v.string(),
    providerIdentity: v.string(),
    providerMethod: v.string(),
    providerTarget: v.string(),
    requestDigest: v.string(),
    expectedBaseSha: v.optional(v.string()),
    headSha: v.string(),
    treeSha: v.string(),
    preparedAt: v.number(),
    observation: v.optional(v.string()),
    providerHeadSha: v.optional(v.string()),
    providerResponse: v.optional(v.string()),
    providerResponseDigest: v.optional(v.string()),
    observedAt: v.optional(v.number()),
  })
    .index("by_attempt_effect", ["integrationAttemptId", "effectId"])
    .index("by_attempt_prepared", ["integrationAttemptId", "preparedAt"]),

  // Full canonical integration terminal evidence is cold and append-only.
  // Hot mission/job/attempt rows retain only outcome and digest pointers.
  integrationTerminalReceipts: defineTable({
    missionId: v.id("missions"),
    jobId: v.id("jobs"),
    integrationAttemptId: v.id("integrationAttempts"),
    workOrderRevisionDigest: v.optional(v.string()),
    outcome: v.string(),
    receiptJson: v.string(),
    receiptDigest: v.string(),
    createdAt: v.number(),
  })
    .index("by_attempt", ["integrationAttemptId"])
    .index("by_mission", ["missionId", "createdAt"])
    .index("by_digest", ["receiptDigest"]),

  // Controller delivery has its own durable lease lineage.  It deliberately
  // points at an immutable specialist attempt rather than reusing that
  // attempt's running/liveness state while GitHub checks are pending.
  deliveryAttempts: defineTable({
    jobId: v.id("jobs"),
    authorityDigest: v.optional(v.string()),
    schedulingBindingDigest: v.optional(v.string()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    repository: v.optional(v.string()),
    missionGroupId: v.optional(v.string()),
    integrationAttemptId: v.optional(v.id("integrationAttempts")),
    sourceWorkAttempt: v.number(),
    generation: v.number(),
    // These are assigned only when the controller generation is dispatched.
    // A queued cold receipt deliberately has no Trigger identity yet.
    dispatchId: v.optional(v.string()),
    deliveryRunId: v.optional(v.string()),
    policy: v.string(),
    status: v.string(), // running | checkpointed | done | blocked | abandoned
    // The controller row is the complete authority record. Job fields are
    // projections only and cannot authorize a provider effect.
    outcome: v.optional(v.string()),
    sourceDispatchId: v.optional(v.string()),
    parentDeliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    reviewLineage: v.optional(v.array(v.object({
      sourceWorkAttempt: v.number(),
      reviewReceiptId: v.id("reviewReceipts"),
      reviewReceiptDigest: v.string(),
      keyId: v.optional(v.string()),
    }))),
    reviewReceiptId: v.optional(v.id("reviewReceipts")),
    reviewReceiptDigest: v.optional(v.string()),
    reviewKeyId: v.optional(v.string()),
    reviewedHeadSha: v.optional(v.string()),
    reviewedBaseSha: v.optional(v.string()),
    reviewedHeadTreeSha: v.optional(v.string()),
    reviewedDiffSha256: v.optional(v.string()),
    observedPullRequestHead: v.optional(v.string()),
    observedPullRequestBase: v.optional(v.string()),
    pullRequestNumber: v.optional(v.number()),
    pullRequestUrl: v.optional(v.string()),
    pullRequestNodeId: v.optional(v.string()),
    pullRequestDraft: v.optional(v.boolean()),
    preparedEffectId: v.optional(v.string()),
    preparedEffectKind: v.optional(v.string()), // create_draft_pr | create_pr | promote_pr | merge_pr
    preparedEffectAt: v.optional(v.number()),
    providerObservation: v.optional(v.string()),
    providerObservedAt: v.optional(v.number()),
    effects: v.optional(v.array(v.object({
      effectId: v.string(), effectKind: v.string(), preparedAt: v.number(),
      reviewedHeadSha: v.string(), reviewedBaseSha: v.string(),
      pullRequestNumber: v.optional(v.number()),
      observation: v.optional(v.string()), observedAt: v.optional(v.number()),
      pullRequestUrl: v.optional(v.string()), pullRequestNodeId: v.optional(v.string()),
      pullRequestDraft: v.optional(v.boolean()), observedPullRequestHead: v.optional(v.string()),
      observedPullRequestBase: v.optional(v.string()), mergeCommitSha: v.optional(v.string()),
    }))),
    mergeCommitSha: v.optional(v.string()),
    retryReason: v.optional(v.string()),
    leaseOwner: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseVersion: v.optional(v.number()),
    leaseUntil: v.optional(v.number()),
    heartbeatAt: v.number(),
    retries: v.number(),
    // Retry budget belongs to the immutable review lineage and is copied
    // forward; resetting it on every generation made the cap unreachable.
    cumulativeRetries: v.optional(v.number()),
    currentStep: v.optional(v.string()), // queued | preflight | prepared | observing | receipt | terminal
    terminalReceiptDigest: v.optional(v.string()),
    nextRunAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_job", ["jobId", "generation"])
    .index("by_job_source_generation", ["jobId", "sourceWorkAttempt", "generation"])
    .index("by_status_heartbeat", ["status", "heartbeatAt"])
};

