import { mutation, query } from "../_generated/server";
import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { v } from "convex/values";
import { actorAuthArgs, conversationIdentity, scopedConversationThread } from "../controlAuth";
import { cancellationReceiptKey, deleteTurnEphemera, releaseGuestTurn, settleSession } from "./browser-errand-id-re.impl";
import { issueRecoveryWake, recoverAssistant } from "./send-message.impl";
import { CANCELLED_REPLY_TEXT, CHAT_TURN_STALE_MS, MAX_CHAT_TURN_ATTEMPTS, OWNER_TOOL_COMMITTED_REPLY_TEXT, TURN_CANCELLATION_PREFIX, hasCommittedForegroundOwnerToolRequest } from "./chat-turn-stale-ms.impl";

// Browser recovery is a single event-driven request, never a polling loop. It
// can wake pending work and can reclaim only an attempt whose heartbeat died.
export const requestRecovery = mutation({
  args: {
    messageId: v.id("chatMessages"),
    threadId: v.optional(v.string()),
    ...actorAuthArgs,
  },
  handler: async (ctx, a) => {
    const identity = await conversationIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    const user = await ctx.db.get(a.messageId);
    if (!user || user.role !== "user" || user.threadId !== threadId)
      return { status: "missing" as const };
    const cancellation = await ctx.db
      .query("ui")
      .withIndex("by_key", (q) =>
        q.eq("key", cancellationReceiptKey(String(user._id))),
      )
      .first();
    if (cancellation) {
      return { status: "cancelled" as const, messageId: user._id };
    }
    if (user.status === "pending") {
      return await issueRecoveryWake(ctx, user, "pending");
    }
    const assistant = await ctx.db
      .query("chatMessages")
      .withIndex("by_parent", (q: any) => q.eq("parentMessageId", user._id))
      .order("desc")
      .first();
    if (!assistant)
      return {
        status:
          user.status === "done"
            ? ("completed" as const)
            : ("missing" as const),
      };
    if (assistant.status === "done") {
      // Recovery is also a delivery path. A browser can miss the reactive
      // transition while reconnecting, so return the finished assistant row
      // instead of merely saying that it exists.
      return {
        status: "completed" as const,
        assistant: {
          _id: assistant._id,
          role: assistant.role,
          text: assistant.text,
          status: assistant.status,
          model: assistant.model,
          delivery: assistant.delivery,
          parentMessageId: assistant.parentMessageId,
          createdAt: assistant.createdAt,
        },
      };
    }
    if (assistant.status === "streaming") {
      if (
        Date.now() - Number(assistant.lastProgressAt ?? assistant.createdAt) <
        CHAT_TURN_STALE_MS
      ) {
        return {
          status: "active" as const,
          attemptCount: Number(user.attemptCount ?? 1),
        };
      }
      const recovered = await recoverAssistant(ctx, assistant);
      if (recovered.status !== "requeued") return recovered;
      return await issueRecoveryWake(
        ctx,
        await ctx.db.get(user._id),
        "requeued",
      );
    }
    if (
      assistant.status === "error" &&
      Number(user.attemptCount ?? 0) < MAX_CHAT_TURN_ATTEMPTS
    ) {
      const recovered = await recoverAssistant(ctx, assistant);
      if (recovered.status !== "requeued") return recovered;
      return await issueRecoveryWake(
        ctx,
        await ctx.db.get(user._id),
        "requeued",
      );
    }
    return {
      status: "failed" as const,
      attemptCount: Number(user.attemptCount ?? 0),
    };
  },
});

const cancellationTokenFingerprint = (claimToken: string) => {
  let hash = 2_166_136_261;
  for (const char of claimToken.slice(0, 120)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(36);
};

export const workerCancellationKey = (assistantId: string, claimToken: string) =>
  `${TURN_CANCELLATION_PREFIX}:worker:${assistantId}:${cancellationTokenFingerprint(claimToken)}`;

export async function sealWorkerCancellationFence(
  ctx: Pick<MutationCtx, "db">,
  assistant: Doc<"chatMessages"> | null | undefined,
  receipt: string,
) {
  if (!assistant?.claimToken) return;
  const key = workerCancellationKey(
    String(assistant._id),
    assistant.claimToken,
  );
  const existing = await ctx.db
    .query("ui")
    .withIndex("by_key", (q) => q.eq("key", key))
    .first();
  if (!existing) {
    await ctx.db.insert("ui", {
      key,
      type: "foreground-turn-cancellation-fence",
      value: receipt,
      updatedAt: Date.now(),
    });
  }
}

export const cancelTurn = mutation({
  args: {
    messageId: v.id("chatMessages"),
    threadId: v.optional(v.string()),
    ...actorAuthArgs,
  },
  handler: async (ctx, a) => {
    const identity = await conversationIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    const user = await ctx.db.get(a.messageId);
    if (!user || user.role !== "user" || user.threadId !== threadId) {
      return { status: "missing" as const };
    }

    const assistant = await ctx.db
      .query("chatMessages")
      .withIndex("by_parent", (q) => q.eq("parentMessageId", user._id))
      .order("desc")
      .first();
    if (assistant?.status === "done") {
      await deleteTurnEphemera(ctx, user._id);
      return { status: "completed" as const };
    }

    // Redemption is an irrevocable external-action commit point. If it won a
    // race with this cancellation, we stop the reply but report truthfully
    // that the already-started provider request may still finish.
    const ownerToolCommitted = await hasCommittedForegroundOwnerToolRequest(ctx, user._id);
    const cancellationText = ownerToolCommitted
      ? OWNER_TOOL_COMMITTED_REPLY_TEXT
      : CANCELLED_REPLY_TEXT;

    const receiptKey = cancellationReceiptKey(String(user._id));
    const existingReceipt = await ctx.db
      .query("ui")
      .withIndex("by_key", (q) => q.eq("key", receiptKey))
      .first();
    if (existingReceipt) {
      await deleteTurnEphemera(ctx, user._id);
      return {
        status: "cancelled" as const,
        messageId: user._id,
        fenceReceipt: existingReceipt.value,
        ownerToolCommitted: ownerToolCommitted
          || assistant?.text === OWNER_TOOL_COMMITTED_REPLY_TEXT,
      };
    }

    const now = Date.now();
    const fenceReceipt = `${String(user._id)}:${Number(user.dispatchEpoch ?? 0)}:${now}`;
    await ctx.db.insert("ui", {
      key: receiptKey,
      type: "foreground-turn-cancellation-receipt",
      value: fenceReceipt,
      updatedAt: now,
    });

    // The worker-only tombstone is separate from the frequently heartbeated
    // message row. Its realtime query wakes exactly once when cancellation is
    // sealed, avoiding both polling and heartbeat-driven subscription churn.
    await sealWorkerCancellationFence(ctx, assistant, fenceReceipt);

    if (assistant?.status === "streaming") {
      await ctx.db.patch(assistant._id, {
        status: "error",
        text: cancellationText,
        lastProgressAt: now,
      });
    } else if (!assistant || assistant.status === "superseded") {
      await ctx.db.insert("chatMessages", {
        threadId,
        role: "assistant",
        text: cancellationText,
        status: "error",
        parentMessageId: user._id,
        delivery: "foreground",
        lastProgressAt: now,
        createdAt: now,
      });
    }
    if (user.status === "pending" || user.status === "done") {
      await ctx.db.patch(user._id, { status: "error", lastProgressAt: now });
    }
    await releaseGuestTurn(ctx, user);
    await deleteTurnEphemera(ctx, user._id);
    await settleSession(ctx, threadId);
    return {
      status: "cancelled" as const,
      messageId: user._id,
      fenceReceipt,
      ownerToolCommitted,
    };
  },
});

