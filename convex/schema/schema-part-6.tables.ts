import { defineTable } from "convex/server";
import { v } from "convex/values";
import { missionSupervisorStateValidator, projectSourceAdmission } from "./project-source-admission.tables";

export const SCHEMA_PART_6 = {

  // Orchestrated agent fleets: one mission = a decomposed goal running as
  // parallel jobs; when the last one lands, a synthesis pass merges the
  // results into ONE coherent report back to Daniel.
  missions: defineTable({
    admissionProtocolVersion: v.optional(v.number()),
    protocolHoldReason: v.optional(v.string()),
    goal: v.string(),
    status: v.string(), // running | synthesizing | done | failed
    mode: v.optional(v.string()), // fleet | goal
    agentCount: v.number(),
    summary: v.optional(v.string()),
    originThreadId: v.optional(v.string()),
    managerAgentId: v.optional(v.string()),
    parentMissionId: v.optional(v.id("missions")),
    splitChildMissionIds: v.optional(v.array(v.id("missions"))),
    splitChildKind: v.optional(v.string()),
    planDigest: v.optional(v.string()),
    planGeneration: v.optional(v.number()),
    planNodeCount: v.optional(v.number()),
    materializationStatus: v.optional(v.string()),
    materializationCursor: v.optional(v.number()),
    materializationWaitingApprovals: v.optional(v.number()),
    materializationCompletedAt: v.optional(v.number()),
    controlRequested: v.optional(v.string()),
    controlRequestedAt: v.optional(v.number()),
    steer: v.optional(v.string()),
    steerRevision: v.optional(v.number()),
    priority: v.optional(v.number()),
    risk: v.optional(v.string()),
    phase: v.optional(v.string()),
    percent: v.optional(v.number()),
    acceptanceCriteria: v.optional(v.array(v.string())),
    route: v.optional(v.string()),
    routeReason: v.optional(v.string()),
    primaryRepo: v.optional(v.string()),
    projectAdmissions: v.optional(v.array(projectSourceAdmission)),
    canonicalProjectId: v.optional(v.string()),
    sourceProvider: v.optional(v.string()),
    sourceRef: v.optional(v.string()),
    sourceHeadSha: v.optional(v.string()),
    sourceObservedAt: v.optional(v.number()),
    sourceAdmissionDigest: v.optional(v.string()),
    infrastructureContext: v.optional(v.string()),
    plan: v.optional(v.any()),
    validation: v.optional(v.any()),
    validationHistory: v.optional(v.array(v.any())),
    planningJobId: v.optional(v.string()),
    validatorJobId: v.optional(v.string()),
    sharedBranch: v.optional(v.string()),
    // `sharedBranch` is legacy display state. Only integrationBranch may be
    // advanced, and only by the fenced integration queue below.
    sourceBranch: v.optional(v.string()),
    integrationBranch: v.optional(v.string()),
    integrationHeadSha: v.optional(v.string()),
    integrationObservedAt: v.optional(v.number()),
    integrationGeneration: v.optional(v.number()),
    activeIntegrationAttemptId: v.optional(v.id("integrationAttempts")),
    integrationLeaseOwner: v.optional(v.string()),
    integrationLeaseToken: v.optional(v.string()),
    integrationLeaseVersion: v.optional(v.number()),
    integrationLeaseUntil: v.optional(v.number()),
    revisionWave: v.optional(v.number()),
    maxRevisionWaves: v.optional(v.number()),
    maxBuildSessions: v.optional(v.number()),
    advanceAttempt: v.optional(v.number()),
    // Goal result parsing and external handoff are a separate durable control
    // boundary.  Fence its owner just like delivery/integration so a quiet or
    // restarted Trigger turn cannot commit an old planner/validator output.
    advanceLeaseOwner: v.optional(v.string()),
    advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()),
    advanceLeaseHeartbeatAt: v.optional(v.number()),
    advanceLeaseUntil: v.optional(v.number()),
    pausedPhase: v.optional(v.string()),
    pendingRefinements: v.optional(v.any()),
    failureReason: v.optional(v.string()),
    externalKind: v.optional(v.string()),
    externalRunId: v.optional(v.string()),
    externalSlug: v.optional(v.string()),
    externalStatus: v.optional(v.string()),
    externalStage: v.optional(v.string()),
    externalUpdatedAt: v.optional(v.number()),
    externalPollFailures: v.optional(v.number()),
    externalPollError: v.optional(v.string()),
    externalPollAlertedAt: v.optional(v.number()),
    externalControlRequested: v.optional(v.string()),
    externalControlUpdatedAt: v.optional(v.number()),
    externalRevisionRequested: v.optional(v.string()),
    externalRevisionWave: v.optional(v.number()),
    externalRevisionUpdatedAt: v.optional(v.number()),
    externalActionFailures: v.optional(v.number()),
    externalActionError: v.optional(v.string()),
    externalActionAlertedAt: v.optional(v.number()),
    synthesisAttempt: v.optional(v.number()),
    synthesisLeaseUntil: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status", "createdAt"])
    .index("by_createdAt", ["createdAt"])
    .index("by_external_control", ["externalControlRequested", "createdAt"])
    .index("by_external_revision", ["externalRevisionRequested", "createdAt"]),

  // Mission list/status projection. Rich plans, validation histories and final
  // reports remain in missions and are fetched only by the dedicated detail
  // query, so a job heartbeat cannot amplify into a reread of those payloads.
  missionRuntime: defineTable({
    missionId: v.id("missions"),
    admissionProtocolVersion: v.optional(v.number()),
    protocolHoldReason: v.optional(v.string()),
    goal: v.string(),
    mode: v.string(),
    status: v.string(),
    agentCount: v.number(),
    originThreadId: v.optional(v.string()),
    managerAgentId: v.optional(v.string()),
    priority: v.number(),
    phase: v.string(),
    percent: v.number(),
    route: v.optional(v.string()),
    primaryRepo: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    revisionWave: v.number(),
    maxRevisionWaves: v.number(),
    maxBuildSessions: v.number(),
    planningJobId: v.optional(v.string()),
    validatorJobId: v.optional(v.string()),
    planDigest: v.optional(v.string()),
    planGeneration: v.optional(v.number()),
    planNodeCount: v.optional(v.number()),
    materializationStatus: v.optional(v.string()),
    materializationCursor: v.optional(v.number()),
    materializationWaitingApprovals: v.optional(v.number()),
    materializationCompletedAt: v.optional(v.number()),
    sourceBranch: v.optional(v.string()),
    sourceHeadSha: v.optional(v.string()),
    integrationBranch: v.optional(v.string()),
    integrationHeadSha: v.optional(v.string()),
    integrationObservedAt: v.optional(v.number()),
    integrationGeneration: v.optional(v.number()),
    activeIntegrationAttemptId: v.optional(v.id("integrationAttempts")),
    integrationLeaseUntil: v.optional(v.number()),
    advanceLeaseOwner: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()),
    advanceLeaseHeartbeatAt: v.optional(v.number()),
    advanceLeaseUntil: v.optional(v.number()),
    pausedPhase: v.optional(v.string()),
    failureReason: v.optional(v.string()),
    externalKind: v.optional(v.string()),
    externalRunId: v.optional(v.string()),
    externalSlug: v.optional(v.string()),
    externalStatus: v.optional(v.string()),
    externalStage: v.optional(v.string()),
    externalPollFailures: v.number(),
    externalControlRequested: v.optional(v.string()),
    externalRevisionRequested: v.optional(v.string()),
    externalRevisionWave: v.optional(v.number()),
    externalActionFailures: v.number(),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_mission", ["missionId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_status", ["status", "createdAt"])
    .index("by_external_control", ["externalControlRequested", "createdAt"])
    .index("by_external_revision", ["externalRevisionRequested", "createdAt"]),

  // Compact, authoritative scheduler state for a future re-entrant Mastra
  // supervisor. Convex owns every lease/revision fence; model calls remain
  // stateless workers operating on one bounded snapshot at a time.
  missionSupervisorState: defineTable({
    protocolVersion: v.literal(1),
    missionId: v.id("missions"),
    requestKey: v.string(),
    requestDigest: v.string(),
    requestPayloadJson: v.string(),
    idempotencyDigest: v.optional(v.string()),
    state: missionSupervisorStateValidator,
    epoch: v.number(),
    nextDecisionSequence: v.number(),
    inputRevision: v.number(),
    handledInputRevision: v.number(),
    dirtyJobIds: v.array(v.id("jobs")),
    nextTickAt: v.optional(v.number()),
    leaseOwner: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseVersion: v.number(),
    leaseHeartbeatAt: v.optional(v.number()),
    leaseUntil: v.optional(v.number()),
    lastSnapshotDigest: v.optional(v.string()),
    lastDecisionKey: v.optional(v.string()),
    lastDecisionDigest: v.optional(v.string()),
    lastDecisionAt: v.optional(v.number()),
    totalJobs: v.number(),
    // Optional during rolling backfill. New supervisor writes maintain this
    // exact counter so command-center reads never infer active controls from
    // historical terminal rows included in totalJobs.
    nonterminalJobCount: v.optional(v.number()),
    // Rollout-safe capability advertisement. Protocol 1 intentionally
    // supports only atomic pause/resume; cancel and steer stay hidden until
    // their own full-ledger transactions exist.
    activeJobControlProtocolVersion: v.optional(v.literal(1)),
    activeJobControlActions: v.optional(v.array(v.union(
      v.literal("pause"),
      v.literal("resume"),
    ))),
    // The active pause cohort is one immutable control receipt, not every job
    // that happens to be paused when a later resume arrives.
    pauseCohortProtocolVersion: v.optional(v.literal(1)),
    pauseCohortControlReceiptId: v.optional(
      v.id("missionSupervisorControls"),
    ),
    pauseCohortInputRevision: v.optional(v.number()),
    pauseCohortJobCount: v.optional(v.number()),
    pauseCohortDigest: v.optional(v.string()),
    maxJobs: v.number(),
    decisionCount: v.number(),
    maxDecisions: v.number(),
    deadlineAt: v.number(),
    consecutiveFailures: v.number(),
    lastErrorCode: v.optional(v.string()),
    lastErrorAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_mission", ["missionId"])
    .index("by_request", ["requestKey"])
    .index("by_state_due", ["state", "nextTickAt"])
    .index("by_state_lease", ["state", "leaseUntil"])
};

