import { defineTable } from "convex/server";
import { v } from "convex/values";
import { missionSupervisorControlActionValidator, missionSupervisorDecisionKindValidator, missionSupervisorDecisionOriginValidator, missionSupervisorModelTierValidator, missionSupervisorStateValidator, supervisorFleetManifestMemberValidator } from "./project-source-admission.tables";

export const SCHEMA_PART_7 = {

  // One atomically maintained command-center row per supervised mission.
  // The UI reads this compact projection by thread and never discovers
  // supervisor state through global scheduler indexes or mission N+1 reads.
  missionSupervisorCommand: defineTable({
    protocolVersion: v.literal(1),
    missionId: v.id("missions"),
    originThreadId: v.string(),
    active: v.boolean(),
    priority: v.number(),
    goal: v.string(),
    mode: v.literal("supervised"),
    status: v.string(),
    phase: v.string(),
    percent: v.number(),
    primaryRepo: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    state: missionSupervisorStateValidator,
    inputRevision: v.number(),
    steerRevision: v.number(),
    deadlineAt: v.number(),
    totalJobs: v.number(),
    nonterminalJobCount: v.optional(v.number()),
    activeJobControlProtocolVersion: v.optional(v.literal(1)),
    activeJobControlActions: v.optional(v.array(v.union(
      v.literal("pause"),
      v.literal("resume"),
    ))),
    controlAffordanceProtocolVersion: v.optional(v.literal(1)),
    supportedControlActions: v.optional(v.array(v.union(
      v.literal("pause"),
      v.literal("resume"),
      v.literal("cancel"),
      v.literal("steer"),
      v.literal("provide_input"),
    ))),
    pauseCohortProtocolVersion: v.optional(v.literal(1)),
    pauseCohortJobCount: v.optional(v.number()),
    inputTargeted: v.boolean(),
    nextTickAt: v.optional(v.number()),
    leaseUntil: v.optional(v.number()),
    question: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_mission", ["missionId"])
    .index("by_thread_active_priority", [
      "originThreadId",
      "active",
      "priority",
      "updatedAt",
    ]),

  // Append-only model decision receipts. A future commit mutation checks this
  // ledger before its live lease so a lost response can replay the exact prior
  // result without creating duplicate jobs, attention items, or chat delivery.
  missionSupervisorDecisions: defineTable({
    protocolVersion: v.literal(1),
    missionId: v.id("missions"),
    epoch: v.number(),
    sequence: v.number(),
    decisionKey: v.string(),
    observedInputRevision: v.number(),
    snapshotDigest: v.string(),
    kind: missionSupervisorDecisionKindValidator,
    payloadJson: v.string(),
    payloadDigest: v.string(),
    rationale: v.string(),
    decisionOrigin: missionSupervisorDecisionOriginValidator,
    modelProvider: v.union(
      v.literal("codex-subscription"),
      v.literal("deterministic-policy"),
    ),
    modelTier: missionSupervisorModelTierValidator,
    modelId: v.string(),
    reasoningEffort: v.string(),
    tierReason: v.string(),
    supervisorPromptVersion: v.string(),
    leaseVersion: v.number(),
    triggerRunId: v.string(),
    deploymentVersion: v.optional(v.string()),
    createdJobIds: v.array(v.id("jobs")),
    supersessionIds: v.optional(v.array(v.id("missionSupervisorSupersessions"))),
    inputTargetJobId: v.optional(v.id("jobs")),
    inputTargetReceiptDigest: v.optional(v.string()),
    attentionItemId: v.optional(v.id("attentionItems")),
    chatMessageIds: v.array(v.id("chatMessages")),
    resultState: v.string(),
    nextTickAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_key", ["decisionKey"])
    .index("by_mission_epoch_sequence", ["missionId", "epoch", "sequence"]),

  // Immutable user-control receipts make retries safe even after later
  // supervisor progress. Rejections are receipts too: a stale request key can
  // never become applicable merely because the mission changes afterwards.
  missionSupervisorControls: defineTable({
    protocolVersion: v.literal(1),
    missionId: v.id("missions"),
    requestKey: v.string(),
    requestDigest: v.string(),
    action: missionSupervisorControlActionValidator,
    expectedInputRevision: v.number(),
    inputDigest: v.optional(v.string()),
    applied: v.boolean(),
    noop: v.boolean(),
    reason: v.string(),
    scope: v.string(),
    resultState: v.optional(missionSupervisorStateValidator),
    resultInputRevision: v.optional(v.number()),
    batchProtocolVersion: v.optional(v.literal(1)),
    affectedJobIds: v.optional(v.array(v.id("jobs"))),
    affectedJobCount: v.optional(v.number()),
    batchDigest: v.optional(v.string()),
    sourcePauseControlReceiptId: v.optional(
      v.id("missionSupervisorControls"),
    ),
    // A resume receipt seals only the exact post-transition members that were
    // immediately executable. The server uses this immutable scope for one
    // targeted fleet offer; browsers never receive these private pointers.
    fleetManifestProtocolVersion: v.optional(v.literal(1)),
    fleetManifest: v.optional(v.array(
      supervisorFleetManifestMemberValidator,
    )),
    fleetManifestCount: v.optional(v.number()),
    fleetManifestDigest: v.optional(v.string()),
    wakeRequested: v.boolean(),
    ticketLeaseVersion: v.optional(v.number()),
    ticketEpoch: v.optional(v.number()),
    ticketDecisionSequence: v.optional(v.number()),
    ticketInputRevision: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_key", ["requestKey"])
    .index("by_mission_created", ["missionId", "createdAt"]),

  // Append-only recovery lineage. A terminal supervisor job is never revived
  // in place: one exact receipt-bound leaf may point to exactly one freshly
  // admitted successor, with generation and autonomous-recovery counts derived
  // from the preceding ledger rather than supplied by a caller.
  missionSupervisorSupersessions: defineTable({
    protocolVersion: v.literal(1),
    supersessionKey: v.string(),
    supersessionDigest: v.string(),
    missionId: v.id("missions"),
    decisionKey: v.string(),
    decisionOrdinal: v.number(),
    mode: v.union(
      v.literal("retry"),
      v.literal("remediate"),
      v.literal("input_revision"),
    ),
    rootJobId: v.id("jobs"),
    generation: v.number(),
    autonomousRecoveryCount: v.number(),
    predecessorJobId: v.id("jobs"),
    predecessorAttempt: v.number(),
    predecessorReceiptId: v.id("workReceipts"),
    predecessorReceiptDigest: v.string(),
    successorJobId: v.id("jobs"),
    successorSchedulingBindingDigest: v.string(),
    successorWorkOrderRevisionId: v.id("workOrderRevisions"),
    successorWorkOrderRevisionDigest: v.string(),
    successorCanonicalProjectId: v.string(),
    successorRepository: v.optional(v.string()),
    successorSourceAdmissionDigest: v.string(),
    observedInputRevision: v.number(),
    inputControlReceiptId: v.optional(v.id("missionSupervisorControls")),
    inputControlRequestDigest: v.optional(v.string()),
    inputControlDigest: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_key", ["supersessionKey"])
    .index("by_mission_created", ["missionId", "createdAt"])
    .index("by_predecessor", ["predecessorJobId"])
    .index("by_successor", ["successorJobId"])
    .index("by_root_generation", ["rootJobId", "generation"]),

  // Resumable cursors make the legacy backfill and policy repairs one-time,
  // bounded work. Once both cursors finish, minute maintenance reads this one
  // tiny row and performs no historical scan.
  controlPlaneMigrations: defineTable({
    key: v.string(),
    jobsCursor: v.optional(v.string()),
    jobsComplete: v.boolean(),
    jobsScanned: v.number(),
    jobsRepaired: v.number(),
    missionsCursor: v.optional(v.string()),
    missionsComplete: v.boolean(),
    missionsScanned: v.number(),
    missionsRepaired: v.number(),
    completedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // A one-way deployment cutover for worker heartbeat fencing. The first V2
  // Trigger worker records availability before it claims work; versionless
  // workers that were already running get only their bounded drain window.
  workerProtocolRollouts: defineTable({
    key: v.string(),
    protocolVersion: v.literal(2),
    activatedAt: v.number(),
    activatedByDeploymentVersion: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // One-time bounded cursor for assigning indexed ownership to legacy
  // proactive attention rows. The recurring reconciler never falls back to a
  // whole-table scan while this rollout is incomplete.
  attentionAuthorityMigrations: defineTable({
    key: v.string(),
    cursor: v.optional(v.string()),
    complete: v.boolean(),
    scanned: v.number(),
    repaired: v.number(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Opaque, revocable browser sessions for Daniel. The raw bearer token only
  // exists in an HttpOnly cookie; Convex stores its SHA-256 digest. Privileged
  // user mutations require a live digest, while Trigger uses a separate
  // server-held worker capability.
  adminSessions: defineTable({
    tokenHash: v.string(),
    userAgent: v.optional(v.string()),
    createdAt: v.number(),
    // Old auto-minted rows have no enrollment receipt and are intentionally
    // invalid. New rows are created only through the fail-closed route gate.
    enrolledAt: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_token", ["tokenHash"])
    .index("by_expiry", ["expiresAt"]),

  // One-time owner pairing capabilities. Only a trusted worker can create a
  // ticket; possession of the high-entropy plaintext ticket can consume it
  // exactly once to enroll Daniel's browser. The plaintext is never stored.
  ownerPairingTickets: defineTable({
    tokenHash: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_expiry", ["expiresAt"]),

  // Revocable owner-control capabilities for an explicitly trusted embedded
  // host. They avoid third-party cookies without ever promoting the read-only
  // Convex viewer JWT into a control credential.
  embedControlSessions: defineTable({
    tokenHash: v.string(),
    adminTokenHash: v.string(),
    hostOrigin: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_admin", ["adminTokenHash"])
    .index("by_expiry", ["expiresAt"])
};

