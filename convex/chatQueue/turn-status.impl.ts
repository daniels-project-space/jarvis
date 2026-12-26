import { query } from "../_generated/server";
import { v } from "convex/values";
import { conversationViewerIdentity, scopedConversationThread, viewerAuthArgs } from "../controlAuth";

// Exact reactive status for the browser's active turn. It avoids both polling
// and losing recovery visibility when a busy thread pushes the parent outside
// the twenty-row conversation window.
export const turnStatus = query({
  args: {
    messageId: v.id("chatMessages"),
    threadId: v.optional(v.string()),
    ...viewerAuthArgs,
  },
  handler: async (ctx, a) => {
    const identity = await conversationViewerIdentity(ctx, a);
    const threadId = scopedConversationThread(identity, a.threadId);
    const user = await ctx.db.get(a.messageId);
    if (!user || user.role !== "user" || user.threadId !== threadId)
      return null;
    const assistant = await ctx.db
      .query("chatMessages")
      .withIndex("by_parent", (q: any) => q.eq("parentMessageId", user._id))
      .order("desc")
      .first();
    return {
      messageId: user._id,
      status: user.status,
      attemptCount: Number(user.attemptCount ?? 0),
      assistant: assistant
        ? {
            _id: assistant._id,
            status: assistant.status,
            text: assistant.text,
            parentMessageId: user._id,
          }
        : null,
    };
  },
});

