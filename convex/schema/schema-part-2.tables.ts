import { defineTable } from "convex/server";
import { v } from "convex/values";

export const SCHEMA_PART_2 = {

  // One browser reservation covers a bounded multi-file or folder upload.
  // requestId and its returned fileIds make retries idempotent before any R2
  // bytes are accepted.
  uploadBatches: defineTable({
    requestId: v.string(),
    threadId: v.string(),
    status: v.string(), // reserved | uploading | complete | expired | cancelled
    fileIds: v.array(v.id("files")),
    fileCount: v.number(),
    totalBytes: v.number(),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_request", ["requestId"])
    .index("by_createdAt", ["createdAt"])
    .index("by_expiry", ["status", "expiresAt"]),

  // A file is reusable across chats without duplicating R2 bytes. Removing it
  // from one chat deletes this link, not the globally durable source file.
  threadFiles: defineTable({
    threadId: v.string(),
    fileId: v.id("files"),
    pinned: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_thread_file", ["threadId", "fileId"])
    .index("by_thread_updated", ["threadId", "updatedAt"])
    .index("by_file", ["fileId", "threadId"]),

  // Immutable turn provenance. Assistant media cards continue to use the
  // legacy singular `chatMessages.attachment`; user files use this join.
  messageFiles: defineTable({
    messageId: v.id("chatMessages"),
    threadId: v.string(),
    fileId: v.id("files"),
    position: v.number(),
    createdAt: v.number(),
  })
    .index("by_message", ["messageId", "position"])
    .index("by_message_file", ["messageId", "fileId"])
    .index("by_thread_created", ["threadId", "createdAt"])
    .index("by_file", ["fileId", "createdAt"]),

  // A short-lived, worker-only source fence. It is created only after the
  // exact claimed user/assistant pair is still streaming and its attached
  // source file is ready. Deletion leaves the row durable but must defer byte
  // cleanup until this lease is released or expires, so a source cannot flip
  // state between final validation and foreground model admission.
  chatTurnFileLeases: defineTable({
    fileId: v.id("files"),
    threadId: v.string(),
    messageId: v.id("chatMessages"),
    assistantId: v.id("chatMessages"),
    claimToken: v.string(),
    leaseId: v.string(),
    sourceKey: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_file_expiry", ["fileId", "expiresAt"])
    .index("by_assistant_claim_lease", ["assistantId", "claimToken", "leaseId"]),

  // Small search documents keep prompt retrieval bounded. Full deterministic
  // extraction remains in private R2 and is never placed in a chat row.
  fileChunks: defineTable({
    fileId: v.id("files"),
    fileKey: v.string(),
    ordinal: v.number(),
    text: v.string(),
    page: v.optional(v.number()),
    sheet: v.optional(v.string()),
    cellRange: v.optional(v.string()),
    chars: v.number(),
    createdAt: v.number(),
  })
    .index("by_file_ordinal", ["fileId", "ordinal"])
    .searchIndex("search_text", { searchField: "text", filterFields: ["fileKey"] }),

  // Stable citations let maps/charts/boards show where a value came from and
  // prevent permanent deletion while a saved creation still depends on it.
  creationFileRefs: defineTable({
    creationId: v.id("creations"),
    fileId: v.id("files"),
    chunkId: v.optional(v.id("fileChunks")),
    blockId: v.optional(v.string()),
    nodeId: v.optional(v.string()),
    role: v.string(),
    createdAt: v.number(),
  })
    .index("by_creation", ["creationId", "createdAt"])
    .index("by_creation_file", ["creationId", "fileId"])
    .index("by_file", ["fileId", "createdAt"]),

  // Snapshot of project / cloud-stack state so JARVIS can answer "state of my apps".
  projectState: defineTable({
    slug: v.string(),
    status: v.string(),
    summary: v.string(),
    data: v.optional(v.any()),
    updatedAt: v.number(),
  }).index("by_slug", ["slug"]),

  // Durable outcomes, not ephemeral task lists. Project state tells Jarvis
  // what is deployed; goals tell it why the app exists and what progress
  // should be judged against across conversations and agent missions.
  projectGoals: defineTable({
    fingerprint: v.string(),
    project: v.string(),
    title: v.string(),
    outcome: v.string(),
    status: v.string(), // proposed | active | blocked | achieved | dropped
    priority: v.number(),
    progress: v.number(),
    nextAction: v.optional(v.string()),
    blockedBy: v.optional(v.string()),
    evidence: v.array(v.string()),
    owner: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_fingerprint", ["fingerprint"])
    .index("by_project_status", ["project", "status"])
    .index("by_status_priority", ["status", "priority"])
    .index("by_updatedAt", ["updatedAt"]),

  // Background agent jobs: the brain enqueues, Trigger executes the routed
  // subscription agent in bounded segments, and JARVIS reviews the evidence.
  // Storage-only archive from the retired unleased watch implementation. All
  // rows were inactive at retirement; watchRules is the sole live system.
  watches: defineTable({
    query: v.string(),
    targetGbp: v.optional(v.number()),
    lastGbp: v.optional(v.number()),
    status: v.string(), // active | cancelled
    checkedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_status", ["status"]),

  // Canonical deterministic product hunts and asset thresholds. Due work is
  // indexed and leased; observations carry provider/freshness provenance.
  watchRules: defineTable({
    kind: v.string(), // product | asset
    subjectKey: v.string(),
    label: v.string(),
    status: v.string(), // active | paused | completed | cancelled
    definition: v.any(),
    cadenceMs: v.number(),
    nextCheckAt: v.number(),
    version: v.number(),
    triggerSeq: v.number(),
    leaseToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    lastObservation: v.optional(v.any()),
    conditionMet: v.optional(v.boolean()),
    lastTriggeredAt: v.optional(v.number()),
    cooldownUntil: v.optional(v.number()),
    lastNotifiedValue: v.optional(v.number()),
    failureCount: v.number(),
    lastError: v.optional(v.string()),
    originThreadId: v.optional(v.string()),
    // Hunts that never find their price should stop on their own rather than
    // run forever. Absent = open-ended, which keeps every pre-existing watch
    // behaving exactly as before.
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status_nextCheckAt", ["status", "nextCheckAt"])
    .index("by_subject_status", ["subjectKey", "status"])
    .index("by_updatedAt", ["updatedAt"]),

  watchEvents: defineTable({
    eventKey: v.string(),
    watchId: v.id("watchRules"),
    ruleVersion: v.number(),
    kind: v.string(),
    reason: v.string(),
    previousValue: v.optional(v.number()),
    observation: v.any(),
    title: v.string(),
    spoken: v.string(),
    detail: v.string(),
    status: v.string(), // open | seen | dismissed
    glowUntil: v.number(),
    chatMessageId: v.optional(v.id("chatMessages")),
    pushStatus: v.string(), // pending | sent | failed
    pushAttemptedAt: v.optional(v.number()),
    pushSentAt: v.optional(v.number()),
    createdAt: v.number(),
    seenAt: v.optional(v.number()),
  })
    .index("by_eventKey", ["eventKey"])
    .index("by_watch_createdAt", ["watchId", "createdAt"])
    .index("by_status_createdAt", ["status", "createdAt"]),

  // Timed reminders — delivered by the agent-runner cron as push + weave.
  reminders: defineTable({
    text: v.string(),
    at: v.number(), // epoch ms when it should fire
    status: v.string(), // pending | delivering | done | cancelled
    /** Opaque server-derived identity for retry-safe automated reminders. */
    sourceKey: v.optional(v.string()),
    originThreadId: v.optional(v.string()),
    deliverStartedAt: v.optional(v.number()),
    deliveryAttempts: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_status", ["status", "at"])
    .index("by_status_deliverStartedAt", ["status", "deliverStartedAt"])
    .index("by_sourceKey", ["sourceKey"])
};

