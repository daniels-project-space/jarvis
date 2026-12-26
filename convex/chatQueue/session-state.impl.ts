import { query } from "../_generated/server";
import { v } from "convex/values";
import { conversationViewerIdentity, scopedConversationThread, viewerAuthArgs } from "../controlAuth";

export const sessionState = query({
  args: { threadId: v.optional(v.string()), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    const identity = await conversationViewerIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    return await ctx.db
      .query("chatSessions")
      .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
      .first();
  },
});

