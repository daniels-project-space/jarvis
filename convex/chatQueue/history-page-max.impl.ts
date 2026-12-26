import { query } from "../_generated/server";
import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { conversationViewerIdentity, scopedConversationThread, viewerAuthArgs } from "../controlAuth";
import { attachFileBadgesToMessages } from "../fileHelpers";

export const HISTORY_PAGE_MAX = 20;

// Older rows are loaded only by the explicitly mounted history drawer. Clamp
// every cursor request server-side: pagination's numItems is advisory for a
// reactive query, while maximumRowsRead is the actual database read ceiling.
export const paginatedMessages = query({
  args: {
    threadId: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
    ...viewerAuthArgs,
  },
  handler: async (ctx, a) => {
    const identity = await conversationViewerIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    const result = await ctx.db
      .query("chatMessages")
      .withIndex("by_thread", (q: any) => q.eq("threadId", threadId))
      .order("desc")
      .paginate({
        ...a.paginationOpts,
        numItems: Math.min(
          HISTORY_PAGE_MAX,
          Math.max(
            1,
            Math.floor(a.paginationOpts.numItems || HISTORY_PAGE_MAX),
          ),
        ),
        maximumRowsRead: HISTORY_PAGE_MAX,
        maximumBytesRead: 256 * 1024,
      });
    return {
      ...result,
      page: await attachFileBadgesToMessages(ctx, threadId, result.page),
    };
  },
});

