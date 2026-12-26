import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireActor } from "../controlAuth";
import { safeChatAttachment } from "../fileHelpers";

// Drop a persistent media card into the stream (everything shown stays findable).
export const postCard = mutation({
  args: {
    threadId: v.optional(v.string()),
    type: v.string(),
    value: v.string(),
    title: v.optional(v.string()),
    downloadUrl: v.optional(v.string()),
    authTokenHash: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    await requireActor(ctx, a);
    await ctx.db.insert("chatMessages", {
      threadId: a.threadId ?? "main",
      role: "assistant",
      text: "",
      status: "done",
      delivery: "foreground",
      attachment: await safeChatAttachment(ctx, { type: a.type, value: a.value, title: a.title, downloadUrl: a.downloadUrl }),
      createdAt: Date.now(),
    });
  },
});

