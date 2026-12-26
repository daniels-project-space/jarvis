import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { cleanupKeysForFile } from "./ingest-claim-stale-ms.impl";

export const releaseUploadClaim = mutation({
  args: { fileId: v.id("files"), claimToken: v.string(), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status !== "uploading" || file.uploadClaimToken !== args.claimToken) return false;
    const cancelled = Boolean(file.cancelRequestedAt);
    await ctx.db.patch(file._id, {
      status: cancelled ? "deleting" : "reserved",
      deletePreviousStatus: cancelled ? "uploading" : file.deletePreviousStatus,
      uploadClaimToken: undefined,
      uploadClaimExpiresAt: undefined,
      lastProgressAt: Date.now(),
      updatedAt: Date.now(),
    });
    return { released: true, cancelled, ...(cancelled ? { r2Keys: cleanupKeysForFile(file) } : {}) };
  },
});

