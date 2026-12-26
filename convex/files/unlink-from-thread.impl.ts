import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { ownerThread } from "./ingest-claim-stale-ms.impl";

export const unlinkFromThread = mutation({
  args: { fileId: v.id("files"), threadId: v.optional(v.string()), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const threadId = ownerThread(args.threadId);
    const link = await ctx.db
      .query("threadFiles")
      .withIndex("by_thread_file", (q) => q.eq("threadId", threadId).eq("fileId", args.fileId))
      .first();
    if (link) await ctx.db.delete(link._id);
    return { ok: true, removed: Boolean(link) };
  },
});

