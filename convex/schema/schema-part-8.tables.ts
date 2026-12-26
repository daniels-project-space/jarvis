import { defineTable } from "convex/server";
import { v } from "convex/values";

export const SCHEMA_PART_8 = {

  // Short-lived, read-only capabilities issued only after an HttpOnly admin
  // session is validated. The browser may hold this scoped token in memory,
  // but the admin bearer never leaves its cookie and mutations reject viewers.
  viewerSessions: defineTable({
    token: v.string(),
    adminTokenHash: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_token", ["token"])
    .index("by_admin", ["adminTokenHash"])
    .index("by_expiry", ["expiresAt"]),

  // Permanent team roster. These are durable identities with stable roles,
  // scope and model policy; jobs reference the profile rather than inventing
  // an anonymous agent on every turn.
  agentProfiles: defineTable({
    slug: v.string(),
    name: v.string(),
    role: v.string(),
    description: v.string(),
    capabilities: v.array(v.string()),
    projectScopes: v.array(v.string()),
    defaultModel: v.string(),
    autonomy: v.string(),
    status: v.string(), // available | working | blocked | offline
    currentJobId: v.optional(v.string()),
    completedJobs: v.number(),
    failedJobs: v.number(),
    averageDurationMs: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_status", ["status", "updatedAt"]),

  // Append-only execution journal. The rolling log remains convenient, while
  // events make stage history, supervision and post-mortems reliable.
  workEvents: defineTable({
    jobId: v.optional(v.string()),
    missionId: v.optional(v.string()),
    agentId: v.optional(v.string()),
    type: v.string(),
    message: v.string(),
    stage: v.optional(v.string()),
    percent: v.optional(v.number()),
    // Event fields are write-once evidence. Causation is optional while old
    // rows age out, but every new attempt transition supplies it.
    attempt: v.optional(v.number()),
    causationId: v.optional(v.string()),
    evidenceKind: v.optional(v.string()),
    eventKey: v.optional(v.string()),
    sequence: v.optional(v.number()),
    predecessorKey: v.optional(v.string()),
    data: v.optional(v.any()),
    createdAt: v.number(),
  })
    .index("by_job", ["jobId", "createdAt"])
    .index("by_mission", ["missionId", "createdAt"])
    .index("by_createdAt", ["createdAt"])
    .index("by_job_event", ["jobId", "eventKey"])
    .index("by_job_sequence", ["jobId", "sequence", "createdAt"]),

  // One immutable row per fenced Trigger attempt. Jobs remain the authority
  // for scheduling; this table makes intent → workspace → session lineage
  // auditable without putting a second control plane beside Convex.
  workAttempts: defineTable({
    jobId: v.id("jobs"),
    attempt: v.number(),
    status: v.string(), // queued | dispatching | running | checkpointed | paused | steered | needs_input | stalled | done | error | cancelled
    // A lifecycle record is created while queued. Launch identities remain
    // optional until the exact dispatch crosses the worker fence, allowing
    // every event from enqueue onward to use one causal cursor.
    workspaceKey: v.optional(v.string()),
    authorityDigest: v.optional(v.string()),
    schedulingBindingDigest: v.optional(v.string()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    repository: v.optional(v.string()),
    missionGroupId: v.optional(v.string()),
    projectGroupId: v.optional(v.string()),
    sourceBranch: v.optional(v.string()),
    sourceAdmissionDigest: v.optional(v.string()),
    workspaceLineage: v.optional(v.string()),
    workerLineage: v.optional(v.string()),
    workerBranch: v.optional(v.string()),
    retryLineage: v.optional(v.string()),
    integrationLineage: v.optional(v.string()),
    sessionId: v.optional(v.string()),
    workerRunId: v.optional(v.string()),
    // Mirrors the job-level immutable claim protocol for audit and replay.
    heartbeatProtocolVersion: v.optional(v.literal(2)),
    dispatchId: v.optional(v.string()),
    dispatchGeneration: v.optional(v.number()),
    dispatchPhase: v.optional(v.string()),
    dispatchReceiptId: v.optional(v.id("dispatchReceipts")),
    dispatchReceiptDigest: v.optional(v.string()),
    dispatchPayloadDigest: v.optional(v.string()),
    triggerMachinePreset: v.optional(v.string()),
    triggerMachineReason: v.optional(v.string()),
    triggerObservedMachinePreset: v.optional(v.string()),
    triggerObservedMachineReason: v.optional(v.string()),
    triggerPlatformAttempt: v.optional(v.number()),
    parentAttempt: v.optional(v.number()),
    sourceHeadSha: v.optional(v.string()),
    workspaceBaseSha: v.optional(v.string()),
    parentCheckpointHeadSha: v.optional(v.string()),
    checkpointHeadSha: v.optional(v.string()),
    // Immutable claim envelope. Exact Trigger redelivery returns this exact
    // snapshot and must never re-read changing dependencies.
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
    // The Trigger run is only delivery metadata. Sandbox/provider sessions
    // are deliberately separate identities for the sandbox adapter workstream.
    providerName: v.optional(v.string()),
    providerWorkspaceId: v.optional(v.string()),
    providerSessionId: v.optional(v.string()),
    providerCreatedAt: v.optional(v.number()),
    providerTerminatedAt: v.optional(v.number()),
    workspaceRuntime: v.optional(v.string()),
    workspaceLockfileDigest: v.optional(v.string()),
    workspaceTemplate: v.optional(v.string()),
    sourceArchiveDigest: v.optional(v.string()),
    sourceArchiveBytes: v.optional(v.number()),
    checkpointRef: v.optional(v.string()),
    checkpointDigest: v.optional(v.string()),
    checkpointBytes: v.optional(v.number()),
    checkpointManifestDigest: v.optional(v.string()),
    checkpointManifest: v.optional(v.string()),
    // No auth material is stored here. This is a replay-safety receipt for
    // the exact Codex turn boundary and first external tool effect.
    codexTurnReceiptId: v.optional(v.string()),
    codexTurnReceiptSequence: v.optional(v.number()),
    codexTurnReceiptPhase: v.optional(v.string()),
    codexTurnReceiptAt: v.optional(v.number()),
    // This write-once marker is the replay lookup authority. It is set in
    // the same mutation as the complete immutable receipt so replay never
    // has to scan historical attempts or infer availability from fragments.
    checkpointAvailable: v.optional(v.boolean()),
    // Terminal cloud workspaces are retried independently from job dispatch.
    // Keeping the due time on the attempt prevents a provider outage from
    // repeatedly monopolizing the fleet supervisor's minute sweep.
    cloudWorkspaceCleanupEligible: v.optional(v.boolean()),
    cleanupAttempts: v.optional(v.number()),
    cleanupNextRetryAt: v.optional(v.number()),
    cleanupBlockedCode: v.optional(v.string()),
    cleanupBlockedReason: v.optional(v.string()),
    cleanupBlockedAt: v.optional(v.number()),
    lastEventSeq: v.optional(v.number()),
    lastEventKey: v.optional(v.string()),
    launchedAt: v.optional(v.number()),
    livenessAt: v.number(),
    progressAt: v.number(),
    lastEventAt: v.number(),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_job_attempt", ["jobId", "attempt"])
    .index("by_job_checkpoint_available_attempt", ["jobId", "checkpointAvailable", "attempt"])
    .index("by_status_progress", ["status", "progressAt"])
    .index("by_cloud_workspace_cleanup_status", ["cloudWorkspaceCleanupEligible", "status", "providerTerminatedAt", "cleanupNextRetryAt"])
    .index("by_provider_termination_cleanup_retry", ["providerName", "providerTerminatedAt", "cleanupNextRetryAt"]),

  // Convex is the sole authority for one logical Trigger launch. A receipt is
  // append-only across generations; transport ambiguity only changes its
  // reconciliation status and lease, never its identity, payload, or machine.
  dispatchReceipts: defineTable({
    jobId: v.id("jobs"),
    attempt: v.number(),
    generation: v.number(),
    phase: v.string(),
    dispatchId: v.string(),
    authorityDigest: v.string(),
    workOrderRevisionDigest: v.string(),
    triggerMachinePreset: v.string(),
    triggerMachineReason: v.string(),
    payloadJson: v.string(),
    payloadDigest: v.string(),
    receiptDigest: v.string(),
    // Present only when a resume receipt, rather than the generic queue scan,
    // selected this normal dispatch. These fields participate in both receipt
    // hashing and the exact replay lookup.
    sourceSupervisorControlReceiptId: v.optional(
      v.id("missionSupervisorControls"),
    ),
    sourceSupervisorFleetDigest: v.optional(v.string()),
    sourceSupervisorMemberDigest: v.optional(v.string()),
    // "claimed" is executable only while the jobs projection still names the
    // same running dispatch. Terminal/continuation writers close it; a
    // paused/cancelled worker or a response-lost review may remain
    // historical-claimed solely for its one exact fenced final callback.
    status: v.string(), // reserved | reconciling | claimed | closed | superseded
    workerRunId: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    closeReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    closedAt: v.optional(v.number()),
  })
    .index("by_job_generation", ["jobId", "generation"])
    .index("by_status_lease", ["status", "leaseUntil"])
    .index("by_supervisor_control_member", [
      "sourceSupervisorControlReceiptId",
      "jobId",
    ])
    .index("by_digest", ["receiptDigest"]),

  // Accepted GoalPlan authority is normalized once. These compact rows map
  // every original id exactly once to its executable job and repository/evidence
  // child without making mission summaries or heartbeats authoritative.
  goalPlanNodes: defineTable({
    parentMissionId: v.id("missions"),
    planDigest: v.string(),
    planGeneration: v.number(),
    nodeId: v.string(),
    childMissionId: v.id("missions"),
    jobId: v.id("jobs"),
    label: v.string(),
    agentId: v.string(),
    repository: v.optional(v.string()),
    readonly: v.boolean(),
    dependencyCount: v.number(),
    weight: v.number(),
    createdAt: v.number(),
  })
    .index("by_parent_generation", ["parentMissionId", "planGeneration", "nodeId"])
    .index("by_child", ["childMissionId", "nodeId"])
    .index("by_job", ["jobId"]),

  goalPlanEdges: defineTable({
    parentMissionId: v.id("missions"),
    planDigest: v.string(),
    planGeneration: v.number(),
    edgeId: v.string(),
    sourceNodeId: v.string(),
    targetNodeId: v.string(),
    sourceJobId: v.id("jobs"),
    targetJobId: v.id("jobs"),
    createdAt: v.number(),
  })
    .index("by_parent_generation", ["parentMissionId", "planGeneration", "edgeId"])
    .index("by_target", ["targetJobId", "planGeneration", "sourceNodeId"])
    .index("by_source", ["sourceJobId", "planGeneration", "targetNodeId"])
};

