import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

// Background work reports through a distinct delivery class. These rows remain
// visible/findable, but the browser must never confuse one with the foreground
// answer to Daniel's current turn or speak it minutes later.
export const postAssistant = mutation({
  args: {
    threadId: v.string(),
    text: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    await ctx.db.insert("chatMessages", {
      threadId: a.threadId,
      role: "assistant",
      text: a.text,
      status: "done",
      delivery: "notification",
      createdAt: Date.now(),
    });
  },
});

