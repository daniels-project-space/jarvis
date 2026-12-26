import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { CHAT_FILE_LIMITS } from "../../src/lib/chat-files";
import { activeIngestCleanupRetryAfter, activeTurnFileLeaseRetryAfter, cleanupKeysForFile } from "./ingest-claim-stale-ms.impl";

async function retireUploadBatch(ctx: { db: any }, batch: any, status: "expired" | "cancelled") {
  const now = Date.now();
  const cleanup: Array<{ fileId: string; r2Keys: string[]; deferred: boolean }> = [];
  let retired = 0;
  for (const fileId of batch.fileIds.slice(0, CHAT_FILE_LIMITS.maxFilesPerBatch)) {
    const file = await ctx.db.get(fileId);
    if (!file || file.status === "deleted") continue;
    const claimActive = file.status === "uploading" && Number(file.uploadClaimExpiresAt ?? 0) > now;
    const ingestRetryAfterMs = activeIngestCleanupRetryAfter(file, now);
    const turnLeaseRetryAfterMs = await activeTurnFileLeaseRetryAfter(ctx, file._id, now);
    await ctx.db.patch(fileId, claimActive ? {
      cancelRequestedAt: now,
      errorCode: `upload_${status}`,
      libraryVisible: false,
      updatedAt: now,
    } : ingestRetryAfterMs !== null || turnLeaseRetryAfterMs !== null ? {
      status: "deleting",
      deletePreviousStatus: file.status === "processing"
        ? "processing"
        : file.status === "deleting"
          ? file.deletePreviousStatus
          : file.status,
      uploadClaimToken: undefined,
      uploadClaimExpiresAt: undefined,
      cancelRequestedAt: now,
      errorCode: `upload_${status}`,
      libraryVisible: false,
      updatedAt: now,
    } : {
      status: "deleting",
      deletePreviousStatus: file.status,
      uploadClaimToken: undefined,
      uploadClaimExpiresAt: undefined,
      cancelRequestedAt: now,
      ingestClaimToken: undefined,
      errorCode: `upload_${status}`,
      libraryVisible: false,
      updatedAt: now,
    });
    cleanup.push({
      fileId: String(fileId),
      r2Keys: cleanupKeysForFile(file),
      deferred: claimActive || ingestRetryAfterMs !== null || turnLeaseRetryAfterMs !== null,
    });
    retired += 1;
  }
  await ctx.db.patch(batch._id, { status, updatedAt: now });
  return { batchId: String(batch._id), retired, cleanup };
}

export const cleanupExpiredReservations = mutation({
  args: { limit: v.optional(v.number()), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const limit = Math.min(2, Math.max(1, Math.floor(args.limit ?? 2)));
    const now = Date.now();
    const [reserved, uploading] = await Promise.all([
      ctx.db.query("uploadBatches").withIndex("by_expiry", (q) => q.eq("status", "reserved").lt("expiresAt", now)).take(limit),
      ctx.db.query("uploadBatches").withIndex("by_expiry", (q) => q.eq("status", "uploading").lt("expiresAt", now)).take(limit),
    ]);
    const batches = [...reserved, ...uploading].sort((left, right) => left.expiresAt - right.expiresAt).slice(0, limit);
    const cleaned = [];
    for (const batch of batches) cleaned.push(await retireUploadBatch(ctx, batch, "expired"));
    return cleaned;
  },
});

export const cancelBatch = mutation({
  args: { batchId: v.id("uploadBatches"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const batch = await ctx.db.get(args.batchId);
    if (!batch) return null;
    if (batch.status === "complete") {
      throw new ConvexError({ code: "UPLOAD_BATCH_COMPLETE", message: "A completed upload batch cannot be cancelled" });
    }
    return await retireUploadBatch(ctx, batch, "cancelled");
  },
});

