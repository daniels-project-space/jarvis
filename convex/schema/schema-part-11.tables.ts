import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { browserErrandEnvelopeValidator, browserErrandStepValidator } from "./project-source-admission.tables";
import { SCHEMA_PART_1 } from "./schema-part-1.tables";
import { SCHEMA_PART_2 } from "./schema-part-2.tables";
import { SCHEMA_PART_3 } from "./schema-part-3.tables";
import { SCHEMA_PART_4 } from "./schema-part-4.tables";
import { SCHEMA_PART_5 } from "./schema-part-5.tables";
import { SCHEMA_PART_6 } from "./schema-part-6.tables";
import { SCHEMA_PART_7 } from "./schema-part-7.tables";
import { SCHEMA_PART_8 } from "./schema-part-8.tables";
import { SCHEMA_PART_9 } from "./schema-part-9.tables";
import { SCHEMA_PART_10 } from "./schema-part-10.tables";

const SCHEMA_PART_11 = {

  // Background-agent findings waiting to be woven into conversation. The runner
  // writes a short spoken line + full detail; the brain speaks the line naturally
  // and can push the detail to the panel on request. status: fresh -> woven.
  findings: defineTable({
    source: v.string(), // task description that produced it
    spoken: v.string(), // one natural sentence JARVIS can say
    detail: v.string(), // full result, panel-able
    status: v.string(), // "fresh" | "woven"
    createdAt: v.number(),
    bullets: v.optional(v.array(v.string())), // distilled card breakdown
    important: v.optional(v.boolean()), // relevance gate for popup cards
  })
    .index("by_status", ["status", "createdAt"])
    .index("by_createdAt", ["createdAt"]),

  // Self-healing: anything that breaks (client errors, route failures, dead
  // deploys, brain-reported malfunctions) lands here; the healer turns open
  // incidents into root-cause repair jobs with attempt caps.
  incidents: defineTable({
    source: v.string(), // "client" | "api/chat" | "api/tools" | "stack-poller" | "agent-runner" | "brain"
    app: v.optional(v.string()), // affected repo/app (default jarvis)
    signature: v.string(), // dedup key
    message: v.string(),
    count: v.number(),
    status: v.string(), // "open" | "dispatched" | "resolved" | "needs-daniel"
    attempts: v.number(),
    lastSeenAt: v.optional(v.number()),
    observedCountAtLastAttempt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_status", ["status", "updatedAt"])
    .index("by_updatedAt", ["updatedAt"])
    .index("by_signature", ["signature"]),

  // Everything JARVIS creates (mind maps, charts, images, PDFs, docs) lives
  // here — his atelier. `data` is the editable source (JSON/markdown). New
  // binary assets live under a private opaque R2 key; `url`/`thumb` remain for
  // legacy public objects and first-party display routes only.
  creations: defineTable({
    kind: v.string(), // "canvas" | "chart" | "image" | "pdf" | "doc"
    title: v.string(),
    data: v.optional(v.string()), // JSON (canvas/chart) or markdown (doc)
    url: v.optional(v.string()), // legacy public URL or first-party media route
    thumb: v.optional(v.string()), // legacy preview URL or first-party media route
    assetR2Key: v.optional(v.string()), // private `owners/daniel/creations/.../asset`
    assetContentType: v.optional(v.string()), // media type verified again at read time
    category: v.optional(v.string()), // emails, notes, boards, mind maps, etc.
    folder: v.optional(v.string()), // human-readable hierarchy: Projects / X, Visuals / Boards…
    project: v.optional(v.string()),
    inquiry: v.optional(v.string()),
    threadId: v.optional(v.string()), // conversation that produced the creation
    sourceFiles: v.optional(v.array(v.object({ fileId: v.id("files"), name: v.string() }))),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_kind", ["kind", "updatedAt"])
    .index("by_category", ["category", "updatedAt"])
    .index("by_folder", ["folder", "updatedAt"])
    .index("by_project", ["project", "updatedAt"])
    .index("by_thread", ["threadId", "updatedAt"])
    .index("by_url", ["url", "updatedAt"])
    .index("by_thumb", ["thumb", "updatedAt"])
    .index("by_updatedAt", ["updatedAt"]),

  // Conversational travel remains deliberately separate from Daniel's saved
  // creations until he explicitly locks a reviewed plan. `data` is a bounded
  // TripDoc-compatible JSON snapshot; planRevision fences owner itinerary
  // writes while providers can merge their own subtree without replacing it.
  travelDrafts: defineTable({
    threadId: v.string(),
    state: v.union(v.literal("draft"), v.literal("locked")),
    schemaVersion: v.number(),
    title: v.string(),
    destination: v.string(),
    data: v.string(),
    planRevision: v.number(),
    sourceMessageId: v.optional(v.id("chatMessages")),
    lockedCreationId: v.optional(v.id("creations")),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_thread_state_updated", ["threadId", "state", "updatedAt"])
    .index("by_expiry", ["expiresAt"]),

  // Storage-only archive from the retired model-generated insight loop. The
  // 50 historical rows remain untouched; attentionItems is the live queue.
  insights: defineTable({
    domain: v.string(),
    text: v.string(),
    severity: v.string(), // "info" | "opportunity" | "warning"
    surfaced: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_surfaced", ["surfaced", "createdAt"])
    .index("by_domain", ["domain", "createdAt"]),

  // Google OAuth connection (Feature 4a). One row per provider — today only
  // "google". Stores the refresh token AES-256-GCM-encrypted at rest; the
  // plaintext token never touches Convex. See src/lib/google-oauth.ts.
  googleAccounts: defineTable({
    provider: v.string(), // "google"
    encryptedRefreshToken: v.string(), // base64 AES-256-GCM envelope (schema byte + nonce + tag + ciphertext)
    scope: v.string(),
    email: v.optional(v.string()), // connected Google account address, for UI display only
    connectedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_provider", ["provider"]),

  // Browser errands: JARVIS acting as Daniel in a real logged-in browser.
  //
  // Daniel approves the PLAN once, and the plan is the permission boundary —
  // `envelope` pins the hosts, action types and send budget that jarvis-browser
  // enforces on every step. Anything outside it escalates rather than
  // proceeding. No credential material is ever stored here: `credentialId` is
  // an opaque handle into the root-only sealed store on the browser host, and
  // Convex (like the model) can never resolve it to a value.
  browserErrands: defineTable({
    objective: v.string(),
    credentialId: v.optional(v.string()),
    // Normalized, bounded proposal envelope. It is snapshotted into
    // `approvedEnvelope` with the executable steps when Daniel approves.
    envelope: browserErrandEnvelopeValidator,
    // Human-readable, server-derived summaries of `executionSteps`, shown at
    // approval time. It is never an execution input.
    plan: v.array(v.string()),
    // Legacy records may not have a sealed executable plan. They are kept for
    // audit, but cannot be approved for execution.
    executionSteps: v.optional(v.array(browserErrandStepValidator)),
    approvedSteps: v.optional(v.array(browserErrandStepValidator)),
    approvedEnvelope: v.optional(browserErrandEnvelopeValidator),
    status: v.string(), // proposed | approved | declined | expired | running | done | failed | blocked | needs_step_approval
    result: v.optional(v.string()),
    escalation: v.optional(v.string()), // why it paused, when status = needs_step_approval
    sends: v.optional(v.number()),
    chatId: v.optional(v.string()),
    requestedAt: v.number(),
    resolvedAt: v.optional(v.number()),
    approvalExpiresAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    // A random server-issued fence. It is never surfaced to the UI or model;
    // only the claimant can finish the run it started.
    leaseToken: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    // The browser service receives only the remaining bounded lifetime at
    // claim time. This absolute deadline lets Vercel stop before a late lease
    // finalization and gives audit/recovery an unambiguous browser cutoff.
    browserDeadlineAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
  })
    .index("by_status", ["status", "requestedAt"])
    .index("by_status_lease", ["status", "leaseUntil"])
    .index("by_status_finished", ["status", "finishedAt"])
    .index("by_chat", ["chatId", "requestedAt"])
};

export default defineSchema({ ...SCHEMA_PART_1, ...SCHEMA_PART_2, ...SCHEMA_PART_3, ...SCHEMA_PART_4, ...SCHEMA_PART_5, ...SCHEMA_PART_6, ...SCHEMA_PART_7, ...SCHEMA_PART_8, ...SCHEMA_PART_9, ...SCHEMA_PART_10, ...SCHEMA_PART_11 });

