import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

export const pendingSignal = query({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const pending = await ctx.db
      .query("chatMessages")
      .withIndex("by_status", (q: any) => q.eq("status", "pending"))
      .first();
    return pending ? { messageId: pending._id, threadId: pending.threadId } : null;
  },
});

