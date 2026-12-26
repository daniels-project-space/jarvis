import { defineTable } from "convex/server";
import { v } from "convex/values";

export const SCHEMA_PART_10 = {

  // Receipts are only inserted by terminal authority transitions and are
  // never patched. They bind acceptance evidence and artifacts to one exact
  // attempt, closing the replay/substitution gap at completion.
  workReceipts: defineTable({
    protocolVersion: v.optional(v.literal(2)),
    jobId: v.id("jobs"),
    attempt: v.number(),
    receiptDigest: v.optional(v.string()),
    terminalCode: v.optional(v.string()),
    recoveryDisposition: v.optional(v.union(
      v.literal("none"),
      v.literal("retryable"),
      v.literal("remediable"),
      v.literal("needs_input"),
      v.literal("operator_stop"),
    )),
    observedInputRevision: v.optional(v.number()),
    authorityDigest: v.optional(v.string()),
    schedulingBindingDigest: v.optional(v.string()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    repository: v.optional(v.string()),
    status: v.string(),
    acceptanceEvidence: v.array(v.string()),
    artifacts: v.array(v.string()),
    verification: v.string(),
    deliveryOutcome: v.optional(v.string()),
    terminalEventKey: v.optional(v.string()),
    resultDigest: v.optional(v.string()),
    evidenceDigest: v.optional(v.string()),
    // Controller-issued signed review binding for repository work.
    reviewReceiptSignature: v.optional(v.string()),
    reviewDiffSha256: v.optional(v.string()),
    reviewReceiptId: v.optional(v.id("reviewReceipts")),
    reviewReceiptDigest: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_job_attempt", ["jobId", "attempt"])
    .index("by_createdAt", ["createdAt"]),

  // One irrevocable, hash-only reservation per immutable work-order revision
  // fences the optional paid Novita draft across all worker retries. A lost
  // worker deliberately leaves this held rather than risking a second egress.
  novitaPatchProposalReceipts: defineTable({
    protocolVersion: v.literal(1),
    workOrderRevisionId: v.id("workOrderRevisions"),
    workOrderRevision: v.number(),
    workOrderRevisionDigest: v.string(),
    jobId: v.id("jobs"),
    canonicalProjectId: v.string(),
    repository: v.optional(v.string()),
    schedulingBindingDigest: v.string(),
    authorityDigest: v.string(),
    workAttemptId: v.id("workAttempts"),
    ownerAttempt: v.number(),
    ownerWorkerRunId: v.string(),
    ownerDispatchReceiptDigest: v.string(),
    ownerDispatchPayloadDigest: v.string(),
    adapterId: v.literal("novita-qwen-patch-proposer-v1"),
    configDigest: v.string(),
    endpointId: v.string(),
    // New reservations always write this immutable work-order proof. Optional
    // preserves readability of any pre-hardening receipt, which remains held
    // and can never trigger another paid call.
    policyTaskDigest: v.optional(v.string()),
    requestDigest: v.string(),
    sourceFileCount: v.number(),
    inputBytes: v.number(),
    reservationDigest: v.string(),
    status: v.union(v.literal("reserved"), v.literal("settled")),
    outcome: v.optional(v.union(
      v.literal("proposed"), v.literal("no_change"), v.literal("skipped"),
      v.literal("unavailable"), v.literal("rejected"),
    )),
    outcomeDigest: v.optional(v.string()),
    outputBytes: v.optional(v.number()),
    failureClass: v.optional(v.union(
      v.literal("configuration"), v.literal("input"), v.literal("transport"),
      v.literal("timeout"), v.literal("http"), v.literal("response"),
    )),
    reservedAt: v.number(),
    settledAt: v.optional(v.number()),
  }).index("by_work_order_revision", ["workOrderRevisionId"]),

  // Cold, append-only repository review evidence. It is content-addressed
  // and never patched; jobs retain only the small binding fields above.
  reviewReceipts: defineTable({
    jobId: v.id("jobs"),
    attempt: v.number(),
    authorityDigest: v.optional(v.string()),
    schedulingBindingDigest: v.optional(v.string()),
    workOrderRevisionId: v.optional(v.id("workOrderRevisions")),
    workOrderRevision: v.optional(v.number()),
    workOrderRevisionDigest: v.optional(v.string()),
    canonicalProjectId: v.optional(v.string()),
    repository: v.string(),
    workerBranch: v.optional(v.string()),
    sourceBranch: v.optional(v.string()),
    workspaceLineage: v.optional(v.string()),
    retryLineage: v.optional(v.string()),
    receiptJson: v.string(),
    receiptDigest: v.string(),
    signature: v.string(),
    keyId: v.optional(v.string()),
    diffSha256: v.string(),
    baseSha: v.string(),
    headSha: v.string(),
    baseTreeSha: v.string(),
    headTreeSha: v.string(),
    agentEvidenceSha256: v.string(),
    createdAt: v.number(),
  })
    .index("by_job_attempt", ["jobId", "attempt"])
    .index("by_job_attempt_digest", ["jobId", "attempt", "receiptDigest"]),

  // Compact, append-only supervisor receipts. These deliberately describe
  // coordination rather than changing it, so viewers can audit Trigger's
  // five-minute Goal Mode owner without receiving a control capability.
  goalCoordinatorReceipts: defineTable({
    deploymentVersion: v.string(),
    demandNeeded: v.boolean(),
    demandReasons: v.array(v.string()),
    demandError: v.optional(v.string()),
    controlsChecked: v.number(),
    controlsApplied: v.number(),
    controlsBlocked: v.number(),
    controlsError: v.optional(v.string()),
    revisionsChecked: v.number(),
    revisionsApplied: v.number(),
    revisionsBlocked: v.number(),
    revisionsError: v.optional(v.string()),
    externalChecked: v.number(),
    externalUpdated: v.number(),
    externalBlocked: v.number(),
    externalError: v.optional(v.string()),
    wakeRequested: v.boolean(),
    wakeResult: v.string(), // not_requested | dispatched | not_dispatched
    wakeTarget: v.optional(v.string()),
    // Historical GitHub-harness receipt fields. New receipts use wakeTarget;
    // retain these optional fields until old production documents age out.
    wakeWorkflow: v.optional(v.string()),
    wakeRef: v.optional(v.string()),
    wakeReason: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_createdAt", ["createdAt"]),

  // Consequential work is suspended here until Daniel explicitly approves or
  // declines it. Approval changes are separate from execution logs for audit.
  approvals: defineTable({
    jobId: v.string(),
    kind: v.string(),
    summary: v.string(),
    risk: v.string(),
    payload: v.optional(v.any()),
    status: v.string(), // pending | approved | declined | expired
    requestedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })
    .index("by_status", ["status", "requestedAt"])
    .index("by_job", ["jobId"])
    .index("by_job_status", ["jobId", "status"]),

  // Ranked, evidence-carrying attention queue. This replaces generic insight
  // spam with a small list of decisions, blockers and safe suggested fixes.
  attentionItems: defineTable({
    fingerprint: v.string(),
    project: v.optional(v.string()),
    title: v.string(),
    detail: v.string(),
    evidence: v.optional(v.array(v.string())),
    severity: v.string(),
    impact: v.number(),
    urgency: v.number(),
    confidence: v.number(),
    actionClass: v.string(), // inform | ask | propose | safe-auto-fix
    authority: v.optional(v.string()),
    status: v.string(), // open | working | resolved | dismissed
    jobId: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status", "updatedAt"])
    .index("by_authority_status", ["authority", "status", "updatedAt"])
    .index("by_fingerprint", ["fingerprint"])
    .index("by_jobId", ["jobId"])
    .index("by_updatedAt", ["updatedAt"]),

  // "Show me" panel — the brain sets what to display (site / doc / image); the UI
  // reactively shows it in place of the orb. Single row keyed "panel".
  ui: defineTable({
    key: v.string(),
    type: v.string(), // "url" | "markdown" | "image"
    value: v.string(),
    title: v.optional(v.string()),
    // Mood rows keep their model-originating thread so a delayed answer from
    // another conversation cannot recolour the active one.
    source: v.optional(v.string()),
    threadId: v.optional(v.string()),
    // The live-mode row uses these to fence delayed claims and releases from a
    // superseded browser start. Other UI rows intentionally leave them empty.
    liveLeaseId: v.optional(v.string()),
    liveLeaseSequence: v.optional(v.number()),
    // Standby wake recognition has an independent lease. Its generation token
    // turns a local timeout/release into a durable tombstone, so a delayed
    // network mutation cannot restart a recognizer after it has stopped.
    standbyLeaseId: v.optional(v.string()),
    standbyLeaseSequence: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Immutable revocations for individual standby wake leases. This remains
  // separate from the singleton active-lease row because an older network
  // request must stay blocked after later tabs claim and release that row.
  standbyListenerRevocations: defineTable({
    leaseId: v.string(),
    client: v.string(),
    sequence: v.number(),
    releasedAt: v.number(),
  }).index("by_leaseId", ["leaseId"]),

  // Web-push subscriptions (per device) — JARVIS pings the phone even when closed.
  pushSubs: defineTable({
    endpoint: v.string(),
    keys: v.object({ p256dh: v.string(), auth: v.string() }),
    createdAt: v.number(),
  }).index("by_endpoint", ["endpoint"]),

  // Which categories are allowed to interrupt Daniel, and when.
  //
  // Single row (key "default"). Deliberately fail-OPEN on a missing row: a
  // never-configured install should still deliver a price hit rather than
  // silently swallow it. Only an explicit false suppresses a category, so
  // silence is always something Daniel chose.
  notificationPrefs: defineTable({
    key: v.string(), // "default"
    pushEnabled: v.boolean(), // master switch; false = in-app bell only
    categories: v.object({
      price_hunt: v.boolean(),
      errand: v.boolean(),
      work: v.boolean(),
      reminder: v.boolean(),
      incident: v.boolean(),
    }),
    // Local-time quiet window, e.g. 23 -> 7. Suppresses push only; the bell
    // still fills up, so nothing is lost, just deferred.
    quietHoursStart: v.optional(v.number()),
    quietHoursEnd: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Live business intelligence: pollers pull real metrics (rentals, per-item
  // earnings, YouTube, music sales, wealth) into per-domain snapshots the brain
  // injects so JARVIS naturally knows how everything is doing. The "web of intel".
  businessState: defineTable({
    domain: v.string(), // "rental" | "youtube" | "music" | "wealth" | "ads"
    headline: v.string(), // one-line spoken summary
    detail: v.optional(v.string()), // richer detail for when asked
    data: v.optional(v.any()), // structured payload for future UI
    updatedAt: v.number(),
  }).index("by_domain", ["domain"])
};

