import { v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";

export const getForOwner = query({
  args: { fileId: v.id("files"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const row = await ctx.db.get(args.fileId);
    return row && row.status !== "deleted" ? row : null;
  },
});

