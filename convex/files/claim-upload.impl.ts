import { ConvexError, v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { CHAT_FILE_LIMITS, normalizeUploadMime, normalizeUploadSha256 } from "../../src/lib/chat-files";

export const claimUpload = mutation({
  args: {
    batchId: v.id("uploadBatches"),
    fileId: v.id("files"),
    claimToken: v.string(),
    contentType: v.string(),
    sha256: v.string(),
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const claimToken = args.claimToken.trim();
    if (!/^[a-zA-Z0-9_-]{16,120}$/.test(claimToken)) throw new ConvexError({ code: "INVALID_UPLOAD_CLAIM", message: "Upload claim is invalid" });
    const [batch, file] = await Promise.all([ctx.db.get(args.batchId), ctx.db.get(args.fileId)]);
    if (!batch || !file || !batch.fileIds.some((id) => String(id) === String(file._id))) {
      throw new ConvexError({ code: "UPLOAD_NOT_RESERVED", message: "Upload reservation was not found" });
    }
    const expectedKey = `owners/daniel/files/${String(file._id)}/v${Number(file.ingestVersion)}/original`;
    if (file.r2Key !== expectedKey) throw new ConvexError({ code: "UPLOAD_KEY_MISMATCH", message: "Private object identity is invalid" });
    if (normalizeUploadMime(args.contentType) !== file.mimeType || normalizeUploadSha256(args.sha256) !== file.expectedSha256) {
      throw new ConvexError({ code: "UPLOAD_MISMATCH", message: "Upload metadata does not match its reservation" });
    }
    if (["uploaded", "processing", "ready", "stored_only"].includes(file.status)) {
      return { claimed: false as const, idempotent: true as const, status: file.status, ingestVersion: file.ingestVersion };
    }
    const now = Date.now();
    if (file.cancelRequestedAt || batch.expiresAt <= now || ["cancelled", "expired", "complete"].includes(batch.status)) {
      throw new ConvexError({ code: "UPLOAD_EXPIRED", message: "Upload reservation is no longer writable" });
    }
    if (file.status === "uploading" && Number(file.uploadClaimExpiresAt ?? 0) > now) {
      return { claimed: false as const, idempotent: false as const, status: "uploading", retryAfterMs: Number(file.uploadClaimExpiresAt) - now };
    }
    if (!["reserved", "uploading"].includes(file.status)) {
      throw new ConvexError({ code: "UPLOAD_STATE_CONFLICT", message: "File is not awaiting upload" });
    }
    const uploadClaimExpiresAt = now + CHAT_FILE_LIMITS.uploadClaimLeaseMs;
    await ctx.db.patch(file._id, {
      status: "uploading",
      uploadClaimToken: claimToken,
      uploadClaimExpiresAt,
      lastProgressAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(batch._id, { status: "uploading", updatedAt: now });
    return {
      claimed: true as const,
      idempotent: false as const,
      status: "uploading",
      r2Key: file.r2Key,
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      expectedSha256: file.expectedSha256,
      ingestVersion: file.ingestVersion,
      expiresAt: batch.expiresAt,
    };
  },
});

