import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { activeIngestCleanupRetryAfter, activeTurnFileLeaseRetryAfter, cleanupKeysForFile, earliestRetryAfter } from "./ingest-claim-stale-ms.impl";

export const claimCancelledUploadCleanup = mutation({
  args: { fileId: v.id("files"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status === "deleted") return null;
    const now = Date.now();
    if (file.status === "deleting") {
      const retryAfterMs = earliestRetryAfter(
        activeIngestCleanupRetryAfter(file, now),
        await activeTurnFileLeaseRetryAfter(ctx, file._id, now),
      );
      return retryAfterMs === null
        ? { ready: true as const, r2Keys: cleanupKeysForFile(file) }
        : { ready: false as const, retryAfterMs };
    }
    if (file.status !== "uploading" || !file.cancelRequestedAt) return null;
    if (Number(file.uploadClaimExpiresAt ?? 0) > now) {
      return { ready: false as const, retryAfterMs: Number(file.uploadClaimExpiresAt) - now };
    }
    await ctx.db.patch(file._id, {
      status: "deleting",
      deletePreviousStatus: "uploading",
      uploadClaimToken: undefined,
      uploadClaimExpiresAt: undefined,
      updatedAt: now,
    });
    return { ready: true as const, r2Keys: cleanupKeysForFile(file) };
  },
});

