import { query } from "../_generated/server";
import { v } from "convex/values";
import { conversationViewerIdentity, scopedConversationThread, viewerAuthArgs } from "../controlAuth";
import { attachFileBadgesToMessages } from "../fileHelpers";

export const listMessages = query({
  args: { threadId: v.optional(v.string()), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    const identity = await conversationViewerIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    const rows = await ctx.db
      .query("chatMessages")
      .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
      .order("desc")
      // The always-mounted foreground surface needs only the newest visible
      // turns. A streamed token therefore re-reads at most twenty rows.
      .take(20);
    return await attachFileBadgesToMessages(ctx, threadId, rows.reverse());
  },
});

