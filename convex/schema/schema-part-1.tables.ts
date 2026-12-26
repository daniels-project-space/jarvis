import { defineTable } from "convex/server";
import { v } from "convex/values";

export const SCHEMA_PART_1 = {
  memory: defineTable({
    kind: v.string(), // "daily" | "knowledge" | "weekly" | "fact" | "project"
    title: v.string(),
    body: v.string(), // short/distilled body; full text in R2 via r2Key
    tags: v.array(v.string()),
    r2Key: v.optional(v.string()),
    // Canonical-memory metadata. Source identifiers are opaque message IDs;
    // raw conversation is never duplicated into provenance fields.
    dedupeKey: v.optional(v.string()),
    confidence: v.optional(v.number()),
    sourceMessageIds: v.optional(v.array(v.string())),
    revision: v.optional(v.number()),
    lastConfirmedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_kind", ["kind"])
    .index("by_createdAt", ["createdAt"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_dedupeKey", ["dedupeKey"])
    .searchIndex("search_body", { searchField: "body", filterFields: ["kind"] }),

  // A durable page cursor for the Git-backed Obsidian mirror. It advances only
  // after the corresponding page has been committed and pushed by Trigger.
  memoryVaultReconciliations: defineTable({
    key: v.string(),
    cycle: v.number(),
    cutoffAt: v.number(),
    cursor: v.optional(v.string()),
    complete: v.boolean(),
    updatedAt: v.number(),
  }).index("by_key", ["key"]),

  // Small, superseding facts needed on the very next turn (for example the
  // city Daniel is currently in). Raw chat stays private in chatMessages;
  // this table stores only a bounded value and its provenance receipt.
  currentState: defineTable({
    key: v.string(),
    value: v.string(),
    confidence: v.number(),
    sourceMessageId: v.string(),
    observedAt: v.number(),
    expiresAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_expiry", ["expiresAt"]),

  // Performance counters only: no transcript, source URLs, device fingerprint,
  // or wall-clock activity history is retained with a voice turn.
  voiceTurnMetrics: defineTable({
    turnId: v.string(),
    transcriptSource: v.union(v.literal("browser-final"), v.literal("server")),
    endpointStrategy: v.optional(v.union(v.literal("standard"), v.literal("trusted-browser-final"))),
    researchState: v.union(v.literal("none"), v.literal("ready"), v.literal("discarded"), v.literal("promoted")),
    researchSourceCount: v.number(),
    outcome: v.union(v.literal("queued"), v.literal("audible"), v.literal("failed")),
    captureToSpeechClosedMs: v.optional(v.number()),
    speechClosedToTranscriptMs: v.optional(v.number()),
    transcriptToQueuedMs: v.optional(v.number()),
    queuedToFirstAudioMs: v.optional(v.number()),
    captureToFirstAudioMs: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_turn", ["turnId"])
    .index("by_updatedAt", ["updatedAt"]),

  // Storage-only archive from the pre-streaming chat transport (6 rows on the
  // canonical deployment at retirement). No runtime function reads/writes it;
  // chatMessages is the sole conversation source. Keep the archive until
  // Daniel explicitly authorises historical data deletion.
  chat: defineTable({
    threadId: v.string(),
    role: v.string(), // "user" | "assistant"
    content: v.string(),
    createdAt: v.number(),
  }).index("by_thread", ["threadId", "createdAt"]),

  // Queue transport for the subscription brain: UI writes a pending user row;
  // the Trigger dispatcher claims it, opens a streaming assistant row, streams
  // Codex subscription deltas in, and finalizes. UI subscribes reactively.
  chatMessages: defineTable({
    threadId: v.string(),
    role: v.string(), // "user" | "assistant"
    text: v.string(),
    status: v.string(), // "pending" | "streaming" | "done" | "error" | "superseded"
    model: v.optional(v.string()), // Codex model/tier that answered (Luna|Terra|Sol|live)
    // One durable turn identity crosses browser -> Vercel -> Convex -> Trigger.
    // requestId makes client retries idempotent; parentMessageId prevents a
    // concurrent/late assistant row from being mistaken for another turn.
    requestId: v.optional(v.string()),
    parentMessageId: v.optional(v.id("chatMessages")),
    // Background work may inform Daniel, but it is never a foreground answer
    // and therefore never owns captions, narration, or microphone turn-taking.
    delivery: v.optional(v.union(v.literal("foreground"), v.literal("notification"))),
    // Streaming text is an idempotent snapshot, not an append-only byte pipe.
    // Convex rejects old revisions and all writes after finalization.
    streamRevision: v.optional(v.number()),
    // Foreground turns use a bounded, fenced recovery protocol. `attemptCount`
    // lives on both sides of a turn for inspection, while `claimToken` prevents
    // a timed-out worker from painting or finalizing over its replacement.
    attemptCount: v.optional(v.number()),
    dispatchEpoch: v.optional(v.number()),
    claimToken: v.optional(v.string()),
    lastProgressAt: v.optional(v.number()),
    guestSlotReleased: v.optional(v.boolean()),
    // Cheap presence bits let the worker skip side-table reads for the common
    // text-only turn. Undefined preserves compatibility with older rows.
    hasLinkedFiles: v.optional(v.boolean()),
    hasResearchPrefetch: v.optional(v.boolean()),
    // Persistent media card: everything JARVIS shows also lands in the stream
    // so Daniel can always get back to it later.
    attachment: v.optional(
      v.object({
        type: v.string(),
        value: v.string(),
        title: v.optional(v.string()),
        // Persistent artifacts carry a first-party attachment route so a
        // visual card and its direct-download action never depend on an R2
        // browser header or a temporary third-party URL.
        downloadUrl: v.optional(v.string()),
      }),
    ),
    createdAt: v.number(),
  })
    .index("by_thread", ["threadId", "createdAt"])
    .index("by_thread_status", ["threadId", "status", "createdAt"])
    .index("by_status", ["status", "createdAt"])
    .index("by_parent", ["parentMessageId", "createdAt"])
    .index("by_request", ["requestId"]),

  // Short-lived, non-reactive evidence gathered while an owner is still
  // speaking. Keeping this beside (rather than on) chatMessages prevents a
  // few KB of search context from being resent to every browser on each
  // 350 ms assistant-stream update. It is read only by the claimed worker and
  // deleted on every terminal turn path.
  chatTurnPrefetches: defineTable({
    messageId: v.id("chatMessages"),
    threadId: v.string(),
    basis: v.string(),
    context: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_message", ["messageId"])
    .index("by_thread", ["threadId"]),

  // A non-reactive proof that this exact user row was admitted through the
  // authenticated owner conversation. It never stores the browser session or
  // a portable bearer; a short per-call receipt is additionally fenced to the
  // live assistant claim before a foreground owner capability can run.
  chatTurnOwnerToolGrants: defineTable({
    messageId: v.id("chatMessages"),
    threadId: v.string(),
    // The exact direct-command scope is minted at authenticated owner-message
    // admission. Never reconstruct this from conversation/model text later.
    toolNames: v.array(v.string()),
    // Present only when the direct owner command explicitly requested both a
    // iCloud Calendar create and a Jarvis Hub to-do. This capability is
    // consumed by the foreground worker; it is never inferred from model text.
    calendarAndHubTodo: v.optional(v.boolean()),
    // Browser execution needs more than a generic tool name: the exact ID is
    // parsed from the owner’s direct message and is the only errand this grant
    // can redeem. Undefined is retained only for pre-browser legacy grants.
    browserErrandId: v.optional(v.string()),
    issuedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_message", ["messageId"])
    .index("by_thread", ["threadId"]),

  // A redeemed dynamic-call receipt is the irrevocable linearization point for
  // its Gmail/iCloud Calendar request. A later cancellation may stop the
  // reply, but cannot claim an already-committed provider request vanished.
  // Bounded cleanup happens with the owning terminal chat turn.
  chatTurnOwnerToolUses: defineTable({
    receiptKey: v.string(),
    messageId: v.id("chatMessages"),
    assistantId: v.id("chatMessages"),
    callId: v.string(),
    toolName: v.string(),
    // Present only for a browser run. It binds the redeemed one-time
    // foreground receipt to one exact durable errand ID before `claim` will
    // hand any sealed browser steps to the provider.
    browserErrandId: v.optional(v.string()),
    committedAt: v.number(),
  })
    .index("by_receipt", ["receiptKey"])
    .index("by_message", ["messageId"]),

  chatSessions: defineTable({
    threadId: v.string(),
    status: v.string(), // "idle" | "working"
    // Storage-only compatibility for sessions written before the Codex cutover.
    // Active workers no longer read or write this value.
    claudeSessionId: v.optional(v.string()),
    lastActiveAt: v.number(),
  })
    .index("by_thread", ["threadId"])
    .index("by_status_activity", ["status", "lastActiveAt"]),

  chatGuestLimits: defineTable({
    guestId: v.string(),
    tokens: v.number(),
    refilledAt: v.number(),
    day: v.string(),
    dailyCount: v.number(),
    inFlight: v.number(),
  }).index("by_guest", ["guestId"]),

  // Private user-provided source files. Original and derived bytes live in the
  // non-public `jarvis-private-files` R2 bucket; Convex owns only durable,
  // reactive metadata and bounded extracted chunks. This is deliberately
  // separate from `creations`, whose historical URLs may be public.
  files: defineTable({
    originalName: v.string(),
    relativePath: v.string(),
    mimeType: v.string(),
    detectedMimeType: v.optional(v.string()),
    sizeBytes: v.number(),
    expectedSha256: v.string(),
    sha256: v.optional(v.string()),
    uploadEtag: v.optional(v.string()),
    uploadClaimToken: v.optional(v.string()),
    uploadClaimExpiresAt: v.optional(v.number()),
    cancelRequestedAt: v.optional(v.number()),
    r2Key: v.string(),
    extractedTextR2Key: v.optional(v.string()),
    previewR2Key: v.optional(v.string()),
    status: v.string(), // reserved | uploading | uploaded | processing | ready | stored_only | quarantined | error | deleting | deleted
    ingestVersion: v.number(),
    ingestAttempt: v.number(),
    ingestClaimToken: v.optional(v.string()),
    lastProgressAt: v.optional(v.number()),
    summary: v.optional(v.string()),
    searchText: v.string(),
    extractedChars: v.optional(v.number()),
    chunkCount: v.optional(v.number()),
    pageCount: v.optional(v.number()),
    sheetNames: v.optional(v.array(v.string())),
    errorCode: v.optional(v.string()),
    libraryVisible: v.optional(v.boolean()),
    // A reversible owner review marker. It intentionally does not affect the
    // private R2 object or a file's thread/message provenance.
    reviewState: v.optional(v.union(
      v.literal("unreviewed"),
      v.literal("favorite"),
      v.literal("review_remove"),
    )),
    deletePreviousStatus: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status_updated", ["status", "updatedAt"])
    .index("by_library_updated", ["libraryVisible", "updatedAt"])
    .index("by_library_review_updated", ["libraryVisible", "reviewState", "updatedAt"])
    .index("by_sha256", ["sha256"])
    .index("by_updatedAt", ["updatedAt"])
    .searchIndex("search_metadata", { searchField: "searchText", filterFields: ["status", "libraryVisible", "reviewState"] })
};

