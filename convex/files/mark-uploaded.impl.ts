import { ConvexError, v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { normalizeUploadMime, normalizeUploadSha256 } from "../../src/lib/chat-files";
import { cleanupKeysForFile } from "./ingest-claim-stale-ms.impl";

export const markUploaded = mutation({
  args: {
    batchId: v.id("uploadBatches"),
    fileId: v.id("files"),
    sizeBytes: v.number(),
    contentType: v.string(),
    sha256: v.string(),
    etag: v.optional(v.string()),
    claimToken: v.string(),
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const [batch, file] = await Promise.all([ctx.db.get(args.batchId), ctx.db.get(args.fileId)]);
    if (!batch || !file || !batch.fileIds.some((fileId) => String(fileId) === String(args.fileId))) {
      throw new ConvexError({ code: "UPLOAD_NOT_RESERVED", message: "Upload reservation was not found" });
    }
    const sha256 = normalizeUploadSha256(args.sha256);
    if (args.sizeBytes !== file.sizeBytes || sha256 !== file.expectedSha256 || normalizeUploadMime(args.contentType) !== file.mimeType) {
      await ctx.db.patch(file._id, { status: "quarantined", errorCode: "upload_metadata_mismatch", updatedAt: Date.now() });
      throw new ConvexError({ code: "UPLOAD_MISMATCH", message: "Uploaded object does not match its reservation" });
    }
    if (["uploaded", "processing", "ready", "stored_only"].includes(file.status)) {
      return { ok: true, fileId: String(file._id), ingestVersion: file.ingestVersion, idempotent: true };
    }
    if (file.status !== "uploading" || file.uploadClaimToken !== args.claimToken) {
      throw new ConvexError({ code: "UPLOAD_STATE_CONFLICT", message: "File is not awaiting upload" });
    }
    const now = Date.now();
    if (file.cancelRequestedAt || batch.expiresAt <= now || ["cancelled", "expired"].includes(batch.status)) {
      await ctx.db.patch(file._id, {
        status: "deleting",
        deletePreviousStatus: "uploading",
        uploadEtag: args.etag?.slice(0, 160),
        uploadClaimToken: undefined,
        uploadClaimExpiresAt: undefined,
        libraryVisible: false,
        updatedAt: now,
      });
      return { ok: false, cancelled: true, fileId: String(file._id), r2Keys: cleanupKeysForFile(file) };
    }
    if (Number(file.uploadClaimExpiresAt ?? 0) <= now) {
      throw new ConvexError({ code: "UPLOAD_STATE_CONFLICT", message: "Upload claim expired before completion" });
    }
    await ctx.db.patch(file._id, {
      status: "uploaded",
      uploadEtag: args.etag?.slice(0, 160),
      uploadClaimToken: undefined,
      uploadClaimExpiresAt: undefined,
      cancelRequestedAt: undefined,
      lastProgressAt: now,
      errorCode: undefined,
      updatedAt: now,
    });
    const siblings = await Promise.all(batch.fileIds.map((fileId) => ctx.db.get(fileId)));
    const completedStates = new Set(["uploaded", "processing", "ready", "stored_only", "error", "quarantined"]);
    const complete = siblings.every((row) => row && (String(row._id) === String(file._id) || completedStates.has(String(row.status))));
    await ctx.db.patch(batch._id, { status: complete ? "complete" : "uploading", updatedAt: now });
    return { ok: true, fileId: String(file._id), ingestVersion: file.ingestVersion, idempotent: false };
  },
});

