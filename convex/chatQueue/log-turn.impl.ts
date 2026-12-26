import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { actorAuthArgs, conversationIdentity, scopedConversationThread } from "../controlAuth";

// Mirror a finished live-voice exchange into history (both sides already spoken).
export const logTurn = mutation({
  args: {
    threadId: v.optional(v.string()),
    role: v.string(),
    text: v.string(),
    model: v.optional(v.string()),
    ...actorAuthArgs,
  },
  handler: async (ctx, a) => {
    const identity = await conversationIdentity(ctx, a);
    await ctx.db.insert("chatMessages", {
      threadId: scopedConversationThread(identity, a.threadId),
      role: a.role,
      text: a.text,
      status: "done",
      model: a.model,
      delivery: "foreground",
      createdAt: Date.now(),
    });
  },
});

