import { query } from "../_generated/server";
import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { ConvexError, v } from "convex/values";
import { foregroundOwnerToolGrantForDirectRequest } from "../../src/lib/tool-belts";
import { actorAuthArgs, conversationIdentity, isAdminSession, scopedConversationThread } from "../controlAuth";
import { linkFilesToMessage, validateReadyMessageFiles } from "../fileHelpers";
import { captureCurrentState } from "../currentState";

const HOST_CONTEXT_BLOCK =
  /\s*\[JARVIS_HOST_CONTEXT\][\s\S]*?\[\/JARVIS_HOST_CONTEXT\]\s*/g;

export const visibleTurnText = (text: string) =>
  text
    .replace(HOST_CONTEXT_BLOCK, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

export const CHAT_TURN_STALE_MS = 45_000;

export const MAX_CHAT_TURN_ATTEMPTS = 3;

export const MAX_CHAT_RECOVERY_WAKES = 3;

export const CHAT_PENDING_EXPIRY_MS = 15 * 60_000;

// A warm Codex process retains its native thread. This snapshot is only for
// the occasional cold process, so cap it before it becomes an unbounded model
// prompt and slows down the very first reply after a handoff or restart.
export const FOREGROUND_HISTORY_MESSAGE_LIMIT = 12;

export const FOREGROUND_HISTORY_TEXT_LIMIT = 24_000;

export const FOREGROUND_HISTORY_TEXT_PER_MESSAGE_LIMIT = 4_000;

const RESEARCH_PREFETCH_BASIS_MAX_CHARS = 720;

const RESEARCH_PREFETCH_CONTEXT_MAX_CHARS = 3_600;

const RESEARCH_PREFETCH_MAX_LIFETIME_MS = 60_000;

export const TERMINAL_RECOVERY_TEXT =
  "I couldn't complete that reply after several recovery attempts. Tap retry to try the request again.";

export const CANCELLED_REPLY_TEXT = "Reply cancelled.";

export const OWNER_TOOL_COMMITTED_REPLY_TEXT =
  "Reply cancelled. An already-started owner-authorized request may still finish; check its destination before retrying.";

export const TURN_CANCELLATION_PREFIX = "foregroundTurnCancellation";

export const FOREGROUND_HISTORY_OMISSION_MARKER = "\n… [earlier history omitted] …\n";

function boundedForegroundHistoryText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= FOREGROUND_HISTORY_OMISSION_MARKER.length) return text.slice(-limit);
  const retained = limit - FOREGROUND_HISTORY_OMISSION_MARKER.length;
  const prefixLength = Math.ceil(retained * 0.7);
  const suffixLength = retained - prefixLength;
  return [
    text.slice(0, prefixLength),
    FOREGROUND_HISTORY_OMISSION_MARKER,
    suffixLength > 0 ? text.slice(-suffixLength) : "",
  ].join("");
}

export function boundedForegroundHistory(rows: Array<{ role: string; text: string }>) {
  let remaining = FOREGROUND_HISTORY_TEXT_LIMIT;
  const history: Array<{ role: string; text: string }> = [];
  // Preserve the newest anchors first, then restore chronological ordering for
  // the model. A long old answer therefore cannot crowd out the turn Daniel
  // is most likely following up on.
  for (let index = rows.length - 1; index >= 0 && remaining > 0; index -= 1) {
    const row = rows[index];
    const text = boundedForegroundHistoryText(
      row.text,
      Math.min(FOREGROUND_HISTORY_TEXT_PER_MESSAGE_LIMIT, remaining),
    );
    history.unshift({ role: row.role, text });
    remaining -= text.length;
  }
  return history;
}

// Cloud chat transport for the subscription brain. UI calls sendMessage +
// subscribes to listMessages; the Trigger dispatcher calls claimNext /
// appendChunk / finalize over the HTTP API. Daniel and Trigger authenticate
// through separate capabilities; no public caller can manufacture work/history.

export async function ensureSession(ctx: { db: any }, threadId: string) {
  const existing = await ctx.db
    .query("chatSessions")
    .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
    .first();
  if (existing) return existing;
  const id = await ctx.db.insert("chatSessions", {
    threadId,
    status: "idle",
    lastActiveAt: Date.now(),
  });
  return await ctx.db.get(id);
}

const FOREGROUND_OWNER_TOOL_GRANT_TTL_MS = 20 * 60_000;

export async function hasCommittedForegroundOwnerToolRequest(
  ctx: { db: any },
  messageId: string,
): Promise<boolean> {
  const committed = await ctx.db
    .query("chatTurnOwnerToolUses")
    .withIndex("by_message", (q: any) => q.eq("messageId", messageId))
    .take(1);
  return committed.length > 0;
}

export async function reacquireGuestTurn(ctx: { db: any }, user: any) {
  if (!user?.guestSlotReleased || !user.threadId.startsWith("guest:")) return;
  const guestId = user.threadId.slice("guest:".length);
  const limit = await ctx.db
    .query("chatGuestLimits")
    .withIndex("by_guest", (q: any) => q.eq("guestId", guestId))
    .first();
  await ctx.db.patch(user._id, { guestSlotReleased: false });
  if (limit)
    await ctx.db.patch(limit._id, {
      inFlight: Number(limit.inFlight ?? 0) + 1,
    });
}

export const sendMessageArgs = {
  threadId: v.optional(v.string()),
  text: v.string(),
  requestId: v.optional(v.string()),
  fileIds: v.optional(v.array(v.id("files"))),
  researchPrefetch: v.optional(
    v.object({
      basis: v.string(),
      context: v.string(),
      expiresAt: v.number(),
    }),
  ),
  ...actorAuthArgs,
};

type SendMessageArgs = {
  threadId?: string;
  text: string;
  requestId?: string;
  fileIds?: Id<"files">[];
  researchPrefetch?: { basis: string; context: string; expiresAt: number };
  authTokenHash?: string;
  workerToken?: string;
  guestId?: string;
};

export async function admitMessage(
  ctx: MutationCtx,
  a: SendMessageArgs,
): Promise<Id<"chatMessages">> {
  const identity = await conversationIdentity(ctx, a);
  const threadId = scopedConversationThread(identity, a.threadId);
  const submittedText = a.text;
  const requestId = a.requestId?.slice(0, 120);
  if (requestId) {
    const prior = await ctx.db
      .query("chatMessages")
      .withIndex("by_request", (q: any) => q.eq("requestId", requestId))
      .first();
    if (prior?.role === "user") {
      if (prior.threadId !== threadId || prior.text !== submittedText) {
        throw new ConvexError({
          code: "CHAT_REQUEST_CONFLICT",
          message:
            "Chat request identity was reused with different text or thread",
        });
      }
      const requestedIds = (a.fileIds ?? []).map(String);
      const links =
        prior.hasLinkedFiles === false && requestedIds.length === 0
          ? []
          : await ctx.db
              .query("messageFiles")
              .withIndex("by_message", (q: any) => q.eq("messageId", prior._id))
              .take(9);
      const priorIds = links
        .sort((left: any, right: any) => left.position - right.position)
        .map((link: any) => String(link.fileId));
      if (
        priorIds.length !== requestedIds.length ||
        priorIds.some(
          (fileId: string, index: number) => fileId !== requestedIds[index],
        )
      ) {
        throw new ConvexError({
          code: "CHAT_REQUEST_CONFLICT",
          message: "Chat request identity was reused with different files",
        });
      }
      return prior._id;
    }
  }
  const files = await validateReadyMessageFiles(
    ctx,
    threadId,
    a.fileIds,
    false,
  );
  const session = await ensureSession(ctx, threadId);
  // Stable turn slots keep concurrent replies beside the user message that
  // caused them, even when a later fast turn finishes before an earlier one.
  const createdAt = Math.max(
    Date.now(),
    Number(session?.lastActiveAt ?? 0) + 2,
  );
  const prefetch = a.researchPrefetch;
  const validPrefetch = Boolean(
    prefetch &&
    prefetch.basis.length >= 24 &&
    prefetch.basis.length <= RESEARCH_PREFETCH_BASIS_MAX_CHARS &&
    prefetch.context.length >= 40 &&
    prefetch.context.length <= RESEARCH_PREFETCH_CONTEXT_MAX_CHARS &&
    prefetch.expiresAt > createdAt &&
    prefetch.expiresAt <= createdAt + RESEARCH_PREFETCH_MAX_LIFETIME_MS,
  );
  const id = await ctx.db.insert("chatMessages", {
    threadId,
    role: "user",
    text: submittedText,
    status: "pending",
    requestId,
    delivery: "foreground",
    attemptCount: 0,
    dispatchEpoch: 0,
    lastProgressAt: createdAt,
    hasLinkedFiles: files.length > 0,
    hasResearchPrefetch: validPrefetch,
    createdAt,
  });
  // This scope is minted only after conversationIdentity accepted the
  // authenticated owner and the submitted message starts with a direct,
  // unquoted Gmail/iCloud Calendar/browser-errand command. A browser command
  // additionally has to contain exactly one durable errand ID, persisted
  // below before the model can discover the run tool. No browser credential is
  // retained: later calls are separately bound to the active assistant claim
  // and a short receipt, and never rescan arbitrary conversation text.
  const ownerToolGrant = foregroundOwnerToolGrantForDirectRequest(submittedText);
  const ownerToolNames = ownerToolGrant.toolNames;
  if (
    ownerToolNames.length > 0
    && identity.kind === "owner"
    && await isAdminSession(ctx, a.authTokenHash)
  ) {
    await ctx.db.insert("chatTurnOwnerToolGrants", {
      messageId: id,
      threadId,
      toolNames: ownerToolNames,
      ...(ownerToolGrant.calendarAndHubTodo ? { calendarAndHubTodo: true } : {}),
      ...(ownerToolGrant.browserErrandId ? { browserErrandId: ownerToolGrant.browserErrandId } : {}),
      issuedAt: createdAt,
      expiresAt: createdAt + FOREGROUND_OWNER_TOOL_GRANT_TTL_MS,
    });
  }
  await captureCurrentState(ctx, {
    text: visibleTurnText(submittedText),
    messageId: String(id),
    observedAt: createdAt,
  });
  await linkFilesToMessage(ctx, id, threadId, files, createdAt);
  if (prefetch) {
    // Research is an optional latency optimization. A stale or drifted
    // envelope must never reject the authoritative user turn.
    if (validPrefetch) {
      await ctx.db.insert("chatTurnPrefetches", {
        messageId: id,
        threadId,
        basis: prefetch.basis,
        context: prefetch.context,
        expiresAt: prefetch.expiresAt,
        createdAt,
      });
    }
  }
  if (session) await ctx.db.patch(session._id, { lastActiveAt: createdAt });
  return id;
}

