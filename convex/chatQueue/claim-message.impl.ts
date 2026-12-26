import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { FILE_READY_STATUSES } from "../../src/lib/chat-files";
import { FOREGROUND_OWNER_TOOL_NAMES } from "../../src/lib/tool-belts";
import { stripAssistantApprovals } from "../../src/lib/sanitize";
import { requireWorker } from "../controlAuth";
import { isDeterministicFileFollowUp, isLikelyFileReference, requestedPrivateMediaKind, linkFilesToMessage, messageFileManifests, namedThreadFileManifest, recentThreadFileManifest, threadFileCatalog } from "../fileHelpers";
import { BROWSER_ERRAND_ID_RE } from "./browser-errand-id-re.impl";
import { CHAT_PENDING_EXPIRY_MS, FOREGROUND_HISTORY_MESSAGE_LIMIT, boundedForegroundHistory, visibleTurnText } from "./chat-turn-stale-ms.impl";
import { expirePending } from "./send-message.impl";
import { workerCancellationKey } from "./request-recovery.impl";

async function claimPending(
  ctx: { db: any },
  pending: any,
  claimToken: string,
) {
  const attemptCount = Number(pending.attemptCount ?? 0) + 1;
  const now = Date.now();
  await ctx.db.patch(pending._id, {
    status: "done",
    attemptCount,
    lastProgressAt: now,
  });

  const session = await ctx.db
    .query("chatSessions")
    .withIndex("by_thread", (q: any) => q.eq("threadId", pending.threadId))
    .first();
  if (session)
    await ctx.db.patch(session._id, {
      status: "working",
      lastActiveAt: Date.now(),
    });

  const assistantId = await ctx.db.insert("chatMessages", {
    threadId: pending.threadId,
    role: "assistant",
    text: "",
    status: "streaming",
    parentMessageId: pending._id,
    delivery: "foreground",
    streamRevision: 0,
    attemptCount,
    claimToken,
    lastProgressAt: now,
    createdAt: pending.createdAt + 1,
  });
  const ownerToolGrant = await ctx.db
    .query("chatTurnOwnerToolGrants")
    .withIndex("by_message", (q: any) => q.eq("messageId", pending._id))
    .first();
  const liveOwnerToolGrant = Boolean(
    ownerToolGrant
      && ownerToolGrant.threadId === pending.threadId
      && ownerToolGrant.expiresAt > now
      && Array.isArray(ownerToolGrant.toolNames),
  );
  const browserErrandId = typeof ownerToolGrant?.browserErrandId === "string"
    && BROWSER_ERRAND_ID_RE.test(ownerToolGrant.browserErrandId)
    ? ownerToolGrant.browserErrandId
    : undefined;
  // Carry only the exact, admission-persisted scope into this active claim.
  // Model-generated wording and the remaining conversation never participate
  // in this decision.
  const ownerToolNames = liveOwnerToolGrant
    ? [...FOREGROUND_OWNER_TOOL_NAMES].filter((name) =>
      ownerToolGrant.toolNames.includes(name)
      && (name !== "browser_errand_run" || Boolean(browserErrandId)),
    )
    : [];
  const ownerToolAccess = ownerToolNames.length > 0;
  const ownerCalendarAndHubTodo = ownerToolNames.includes("icloud_calendar_create")
    && ownerToolGrant?.calendarAndHubTodo === true;

  const all = await ctx.db
    .query("chatMessages")
    .withIndex("by_thread", (q: any) => q.eq("threadId", pending.threadId))
    .order("desc")
    .take(40);
  const historyRows = all
    .filter(
      (m: any) =>
        m._id !== assistantId &&
        m._id !== pending._id &&
        m.status === "done" &&
        m.delivery !== "notification" &&
        m.createdAt < pending.createdAt,
    )
    .sort((a: any, b: any) => a.createdAt - b.createdAt)
    .slice(-FOREGROUND_HISTORY_MESSAGE_LIMIT)
    .map((m: any) => ({
      role: m.role,
      // Approval markers are bearer receipts. Keep the source row intact so
      // the owner can still redeem its dedicated card, but never put a live
      // receipt into another model turn's context.
      text: m.role === "user" ? visibleTurnText(m.text) : stripAssistantApprovals(m.text),
    }));
  const history = boundedForegroundHistory(historyRows);
  const prefetchRow =
    pending.hasResearchPrefetch === false
      ? null
      : await ctx.db
          .query("chatTurnPrefetches")
          .withIndex("by_message", (q: any) => q.eq("messageId", pending._id))
          .first();
  const researchPrefetch =
    prefetchRow && prefetchRow.expiresAt > now
      ? {
          basis: prefetchRow.basis,
          context: prefetchRow.context,
          expiresAt: prefetchRow.expiresAt,
        }
      : undefined;
  if (prefetchRow && !researchPrefetch) await ctx.db.delete(prefetchRow._id);
  // Attachment scope is intentionally the exact claimed user row. Thread
  // library files and files on any earlier/later message never enter this
  // turn implicitly.
  const messageAttachments =
    pending.hasLinkedFiles === false
      ? []
      : await messageFileManifests(ctx, pending._id, pending.text);
  const fileRelevant =
    messageAttachments.length > 0 || isLikelyFileReference(pending.text);
  const requestedMediaKind = requestedPrivateMediaKind(pending.text);
  const namedReference =
    !messageAttachments.length && fileRelevant
      ? await namedThreadFileManifest(ctx, pending.threadId, pending.text)
      : null;
  const recentFallback =
    !messageAttachments.length &&
    !namedReference &&
    isDeterministicFileFollowUp(pending.text)
      ? await recentThreadFileManifest(ctx, pending.threadId, requestedMediaKind)
      : null;
  const resolvedFallback = namedReference ?? recentFallback;
  if (resolvedFallback) {
    const file = await ctx.db.get(resolvedFallback.fileId);
    if (file && FILE_READY_STATUSES.has(String(file.status))) {
      // Persist deterministic named/recent resolution on the invoking turn
      // before any model/tool runs. Retries now see the same exact source,
      // history shows it, and creations can cite it durably.
      await linkFilesToMessage(
        ctx,
        pending._id,
        pending.threadId,
        [file],
        pending.createdAt,
      );
      await ctx.db.patch(pending._id, { hasLinkedFiles: true });
    }
  }
  const attachments = resolvedFallback
    ? (await messageFileManifests(ctx, pending._id, pending.text)).map(
        (file) => ({
          ...file,
          ...(file.fileId === resolvedFallback.fileId
            ? { selection: resolvedFallback.selection }
            : {}),
        }),
      )
    : messageAttachments;
  const fileCatalog =
    fileRelevant && !attachments.length && !requestedMediaKind
      ? await threadFileCatalog(ctx, pending.threadId)
      : [];

  return {
    threadId: pending.threadId,
    guest: pending.threadId.startsWith("guest:"),
    userText: pending.text,
    requestId: pending.requestId,
    userMessageId: pending._id,
    assistantId,
    claimToken,
    ownerToolAccess,
    ...(ownerToolAccess ? { ownerToolNames } : {}),
    ...(ownerCalendarAndHubTodo ? { ownerCalendarAndHubTodo: true } : {}),
    attemptCount,
    history,
    researchPrefetch,
    attachments,
    fileCatalog,
  };
}

// Immediate Trigger runs claim exactly the message that woke it. The one
// foreground lease then prevents duplicate workers from racing a shared drain.
export const claimMessage = mutation({
  args: {
    messageId: v.id("chatMessages"),
    claimToken: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const pending = await ctx.db.get(a.messageId);
    if (!pending || pending.role !== "user" || pending.status !== "pending")
      return null;
    if (
      Date.now() - Number(pending.lastProgressAt ?? pending.createdAt) >=
      CHAT_PENDING_EXPIRY_MS
    ) {
      await expirePending(ctx, pending);
      return null;
    }
    return await claimPending(ctx, pending, a.claimToken);
  },
});

// Recovery-only FIFO claim for a lost Trigger wake-up.
export const claimNext = mutation({
  args: { claimToken: v.string(), workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const pendingRows = await ctx.db
      .query("chatMessages")
      .withIndex("by_status", (q: any) => q.eq("status", "pending"))
      .take(100);
    for (const pending of pendingRows) {
      if (
        Date.now() - Number(pending.lastProgressAt ?? pending.createdAt) >=
        CHAT_PENDING_EXPIRY_MS
      ) {
        await expirePending(ctx, pending);
        continue;
      }
      return await claimPending(ctx, pending, a.claimToken);
    }
    return null;
  },
});

export const turnCancellationForWorker = query({
  args: {
    messageId: v.id("chatMessages"),
    claimToken: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db
      .query("ui")
      .withIndex("by_key", (q) =>
        q.eq("key", workerCancellationKey(String(a.messageId), a.claimToken)),
      )
      .first();
    return Boolean(row);
  },
});

