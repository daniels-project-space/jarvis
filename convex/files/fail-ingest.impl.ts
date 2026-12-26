import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";

export const failIngest = mutation({
  args: {
    fileId: v.id("files"),
    ingestVersion: v.number(),
    claimToken: v.string(),
    errorCode: v.string(),
    quarantined: v.optional(v.boolean()),
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    // See completeIngest above. A worker that has reached its terminal error
    // path cannot write another derivative, so release only its exact
    // delete-deferred claim rather than holding deletion for a stale timeout.
    if (
      file
      && file.status === "deleting"
      && file.deletePreviousStatus === "processing"
      && file.ingestVersion === args.ingestVersion
      && file.ingestClaimToken === args.claimToken
    ) {
      const now = Date.now();
      await ctx.db.patch(file._id, {
        ingestClaimToken: undefined,
        lastProgressAt: now,
        updatedAt: now,
      });
      return true;
    }
    if (!file || file.status !== "processing" || file.ingestVersion !== args.ingestVersion || file.ingestClaimToken !== args.claimToken) return false;
    const now = Date.now();
    await ctx.db.patch(file._id, {
      status: args.quarantined ? "quarantined" : "error",
      errorCode: args.errorCode.trim().slice(0, 120) || "ingest_failed",
      ingestClaimToken: undefined,
      lastProgressAt: now,
      updatedAt: now,
    });
    return true;
  },
});

