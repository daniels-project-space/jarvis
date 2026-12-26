import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

export const updateStream = mutation({
  args: {
    messageId: v.id("chatMessages"),
    text: v.string(),
    revision: v.number(),
    claimToken: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const m = await ctx.db.get(a.messageId);
    if (!m || m.role !== "assistant" || m.status !== "streaming") return false;
    if (m.claimToken !== a.claimToken) return false;
    if (a.revision <= (m.streamRevision ?? 0)) return false;
    await ctx.db.patch(a.messageId, {
      text: a.text,
      streamRevision: a.revision,
      lastProgressAt: Date.now(),
    });
    return true;
  },
});

