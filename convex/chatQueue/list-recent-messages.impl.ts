import { query } from "../_generated/server";
import { v } from "convex/values";
import { conversationViewerIdentity, scopedConversationThread, viewerAuthArgs } from "../controlAuth";
import { attachFileBadgesToMessages } from "../fileHelpers";

// The Project Hub renders only the orb and live captions. It needs the current
// foreground turn, not a 100-row chat drawer, so keep that embedded realtime
// subscription deliberately lean while retaining enough rows for overlap.
export const listRecentMessages = query({
  args: { threadId: v.optional(v.string()), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    const identity = await conversationViewerIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    const rows = await ctx.db
      .query("chatMessages")
      .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
      .order("desc")
      .take(8);
    return await attachFileBadgesToMessages(ctx, threadId, rows.reverse());
  },
});

