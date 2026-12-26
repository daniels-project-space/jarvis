import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { ownerThread } from "./ingest-claim-stale-ms.impl";

export const linkToThread = mutation({
  args: { fileId: v.id("files"), threadId: v.optional(v.string()), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const threadId = ownerThread(args.threadId);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status === "deleted" || file.status === "deleting") throw new Error("file not found");
    const prior = await ctx.db
      .query("threadFiles")
      .withIndex("by_thread_file", (q) => q.eq("threadId", threadId).eq("fileId", args.fileId))
      .first();
    const now = Date.now();
    if (prior) {
      await ctx.db.patch(prior._id, { updatedAt: now });
      return String(prior._id);
    }
    return String(await ctx.db.insert("threadFiles", { threadId, fileId: args.fileId, pinned: false, createdAt: now, updatedAt: now }));
  },
});

