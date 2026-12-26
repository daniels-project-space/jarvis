import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";

export const abortDelete = mutation({
  args: { fileId: v.id("files"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status !== "deleting") return false;
    // Byte deletion is irreversible and may already have partly succeeded.
    // Keep the durable outbox state so the exact-key cleanup can be retried.
    return false;
  },
});

