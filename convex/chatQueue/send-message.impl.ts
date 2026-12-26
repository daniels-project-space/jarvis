import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { CHAT_TURN_STALE_MS, MAX_CHAT_RECOVERY_WAKES, MAX_CHAT_TURN_ATTEMPTS, OWNER_TOOL_COMMITTED_REPLY_TEXT, TERMINAL_RECOVERY_TEXT, admitMessage, ensureSession, hasCommittedForegroundOwnerToolRequest, reacquireGuestTurn, sendMessageArgs } from "./chat-turn-stale-ms.impl";
import { RUNNER_KEY, deleteTurnEphemera, releaseGuestTurn, settleSession } from "./browser-errand-id-re.impl";
import { sealWorkerCancellationFence } from "./request-recovery.impl";

export const sendMessage = mutation({
  args: sendMessageArgs,
  handler: admitMessage,
});

export const sendMessageWithRunnerLease = mutation({
  args: sendMessageArgs,
  handler: async (ctx, a) => {
    const messageId = await admitMessage(ctx, a);
    const runner = await ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", RUNNER_KEY))
      .first();
    return {
      messageId,
      warmRunner: Boolean(
        runner?.updatedAt && Date.now() - runner.updatedAt < 25_000,
      ),
    };
  },
});

export async function recoverAssistant(ctx: { db: any }, assistant: any) {
  const parent = assistant.parentMessageId
    ? await ctx.db.get(assistant.parentMessageId)
    : null;
  const attempts = Number(parent?.attemptCount ?? assistant.attemptCount ?? 1);
  const ownerToolCommitted = parent?.role === "user"
    && await hasCommittedForegroundOwnerToolRequest(ctx, parent._id);
  await sealWorkerCancellationFence(ctx, assistant, `recovery:${Date.now()}`);
  if (ownerToolCommitted || !parent || parent.role !== "user" || attempts >= MAX_CHAT_TURN_ATTEMPTS) {
    await ctx.db.patch(assistant._id, {
      status: "error",
      text: ownerToolCommitted
        ? OWNER_TOOL_COMMITTED_REPLY_TEXT
        : assistant.text || TERMINAL_RECOVERY_TEXT,
      lastProgressAt: Date.now(),
    });
    if (parent?.role === "user") {
      await ctx.db.patch(parent._id, {
        status: "error",
        lastProgressAt: Date.now(),
      });
      await releaseGuestTurn(ctx, parent);
      await deleteTurnEphemera(ctx, parent._id);
    }
    await settleSession(ctx, assistant.threadId);
    return {
      status: "failed" as const,
      messageId: parent?._id ?? null,
      attemptCount: attempts,
      ownerToolCommitted,
    };
  }
  await ctx.db.patch(assistant._id, {
    status: "superseded",
    text: "",
    lastProgressAt: Date.now(),
  });
  await ctx.db.patch(parent._id, {
    status: "pending",
    lastProgressAt: Date.now(),
  });
  const session = await ensureSession(ctx, assistant.threadId);
  if (session)
    await ctx.db.patch(session._id, {
      status: "working",
      lastActiveAt: Date.now(),
    });
  return {
    status: "requeued" as const,
    messageId: parent._id,
    attemptCount: attempts,
  };
}

export async function issueRecoveryWake(
  ctx: { db: any },
  user: any,
  status: "pending" | "requeued",
) {
  const dispatchEpoch = Number(user.dispatchEpoch ?? 0) + 1;
  if (dispatchEpoch > MAX_CHAT_RECOVERY_WAKES) {
    await ctx.db.patch(user._id, {
      status: "error",
      dispatchEpoch,
      lastProgressAt: Date.now(),
    });
    await ctx.db.insert("chatMessages", {
      threadId: user.threadId,
      role: "assistant",
      text: TERMINAL_RECOVERY_TEXT,
      status: "error",
      parentMessageId: user._id,
      delivery: "foreground",
      attemptCount: Number(user.attemptCount ?? 0),
      dispatchEpoch,
      lastProgressAt: Date.now(),
      createdAt: user.createdAt + 1,
    });
    await releaseGuestTurn(ctx, user);
    await deleteTurnEphemera(ctx, user._id);
    await settleSession(ctx, user.threadId);
    return {
      status: "failed" as const,
      attemptCount: Number(user.attemptCount ?? 0),
      dispatchEpoch,
    };
  }
  await reacquireGuestTurn(ctx, user);
  await ctx.db.patch(user._id, { dispatchEpoch, lastProgressAt: Date.now() });
  return {
    status,
    messageId: user._id,
    attemptCount: Number(user.attemptCount ?? 0),
    dispatchEpoch,
  };
}

export async function expirePending(ctx: { db: any }, user: any) {
  const text =
    "This request expired while Jarvis was unavailable. Tap retry to send it again.";
  await ctx.db.patch(user._id, { status: "error", lastProgressAt: Date.now() });
  await ctx.db.insert("chatMessages", {
    threadId: user.threadId,
    role: "assistant",
    text,
    status: "error",
    parentMessageId: user._id,
    delivery: "foreground",
    attemptCount: Number(user.attemptCount ?? 0),
    dispatchEpoch: Number(user.dispatchEpoch ?? 0),
    lastProgressAt: Date.now(),
    createdAt: user.createdAt + 1,
  });
  await releaseGuestTurn(ctx, user);
  await deleteTurnEphemera(ctx, user._id);
  await settleSession(ctx, user.threadId);
}

async function reapStuckForegroundTurns(ctx: { db: any }) {
  const rows = await ctx.db
    .query("chatMessages")
    .withIndex("by_status", (q: any) => q.eq("status", "streaming"))
    .take(100);
  let requeued = 0;
  let failed = 0;
  let sessionsSettled = 0;
  const cutoff = Date.now() - CHAT_TURN_STALE_MS;
  for (const r of rows) {
    if (Number(r.lastProgressAt ?? r.createdAt) < cutoff) {
      const result = await recoverAssistant(ctx, r);
      if (result.status === "requeued") requeued += 1;
      else failed += 1;
    }
  }
  const staleSessions = await ctx.db
    .query("chatSessions")
    .withIndex("by_status_activity", (q: any) =>
      q.eq("status", "working").lt("lastActiveAt", cutoff),
    )
    .take(100);
  for (const session of staleSessions) {
    await settleSession(ctx, session.threadId);
    sessionsSettled += 1;
  }
  return { requeued, failed, sessionsSettled };
}

// A killed route cannot strand a claimed turn. Fresh heartbeats fence active
// work; only genuinely stale attempts are requeued, and retries are bounded.
export const reapStuck = mutation({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    return await reapStuckForegroundTurns(ctx);
  },
});

// The minute recovery schedule previously spent three Convex invocations per
// tick: reap stale turns, read the runner lease, then read the pending queue.
// Keep that recovery boundary while making the decision from one transaction.
// The lease read is conditional because idle ticks have no work to dispatch.
export const recoverySnapshot = mutation({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const reaped = await reapStuckForegroundTurns(ctx);
    const pending = await ctx.db
      .query("chatMessages")
      .withIndex("by_status", (q: any) => q.eq("status", "pending"))
      .first();
    if (!pending) return { reaped, pending: null, warmRunner: false };

    const lease = await ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", RUNNER_KEY))
      .first();
    const warmRunner = Boolean(lease?.updatedAt && Date.now() - lease.updatedAt < 25_000);
    return {
      reaped,
      pending: { messageId: pending._id, threadId: pending.threadId },
      warmRunner,
    };
  },
});

