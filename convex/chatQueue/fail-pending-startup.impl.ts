import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { deleteTurnEphemera, releaseGuestTurn, settleSession } from "./browser-errand-id-re.impl";

const FOREGROUND_STARTUP_FAILURE_TEXT =
  "Jarvis couldn't start this reply right now. Tap retry to try again.";

// A Trigger task can fail before it has claimed its exact wake-up row (for
// example, while validating the subscription session). Settle only that still
// pending row: a concurrent worker claim wins this race and remains untouched.
export const failPendingStartup = mutation({
  args: {
    messageId: v.id("chatMessages"),
    threadId: v.string(),
    expectedDispatchEpoch: v.number(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const user = await ctx.db.get(a.messageId);
    if (
      !user
      || user.role !== "user"
      || user.threadId !== a.threadId
      || user.status !== "pending"
      || !Number.isSafeInteger(a.expectedDispatchEpoch)
      || a.expectedDispatchEpoch < 0
      || Number(user.dispatchEpoch ?? 0) !== a.expectedDispatchEpoch
    ) return false;

    const assistant = await ctx.db
      .query("chatMessages")
      .withIndex("by_parent", (q: any) => q.eq("parentMessageId", user._id))
      .order("desc")
      .first();
    // A worker that won the claim will have inserted its streaming child. Do
    // not overwrite it merely because this wake-up lost a startup race.
    if (assistant) return false;

    const now = Date.now();
    await ctx.db.patch(user._id, { status: "error", lastProgressAt: now });
    await ctx.db.insert("chatMessages", {
      threadId: user.threadId,
      role: "assistant",
      text: FOREGROUND_STARTUP_FAILURE_TEXT,
      status: "error",
      parentMessageId: user._id,
      delivery: "foreground",
      attemptCount: Number(user.attemptCount ?? 0),
      dispatchEpoch: Number(user.dispatchEpoch ?? 0),
      lastProgressAt: now,
      createdAt: user.createdAt + 1,
    });
    await releaseGuestTurn(ctx, user);
    await deleteTurnEphemera(ctx, user._id);
    await settleSession(ctx, user.threadId);
    return true;
  },
});

