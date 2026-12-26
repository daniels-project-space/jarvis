import { v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";

// Internal object coordinates are returned only across an authenticated
// server-to-Convex call. The browser receives an application upload URL, never
// an R2 key or storage credential.
export const getUploadReservation = query({
  args: { batchId: v.id("uploadBatches"), fileId: v.id("files"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const [batch, file] = await Promise.all([ctx.db.get(args.batchId), ctx.db.get(args.fileId)]);
    if (!batch || !file || !batch.fileIds.some((fileId) => String(fileId) === String(args.fileId))) return null;
    if (batch.expiresAt <= Date.now()) return null;
    return {
      fileId: String(file._id),
      r2Key: file.r2Key,
      status: file.status,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      expectedSha256: file.expectedSha256,
      ingestVersion: file.ingestVersion,
      expiresAt: batch.expiresAt,
    };
  },
});

