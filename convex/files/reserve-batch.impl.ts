import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { CHAT_FILE_LIMITS, normalizeRelativeUploadPath, normalizeUploadMime, normalizeUploadName, normalizeUploadSha256 } from "../../src/lib/chat-files";
import { ownerThread, publicFile } from "./ingest-claim-stale-ms.impl";

const uploadDescriptor = v.object({
  clientId: v.string(),
  name: v.string(),
  relativePath: v.string(),
  mimeType: v.string(),
  sizeBytes: v.number(),
  sha256: v.string(),
});

function boundedRequestId(value: string): string {
  const requestId = value.trim();
  if (!/^[a-zA-Z0-9:_-]{8,120}$/.test(requestId)) {
    throw new ConvexError({ code: "INVALID_UPLOAD_REQUEST", message: "Upload request identity is invalid" });
  }
  return requestId;
}

function validatedDescriptor(input: {
  clientId: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}) {
  const clientId = input.clientId.trim().slice(0, 120);
  const name = normalizeUploadName(input.name);
  const relativePath = name ? normalizeRelativeUploadPath(input.relativePath, name) : null;
  const sha256 = normalizeUploadSha256(input.sha256);
  if (!clientId || !name || !relativePath || !sha256) {
    throw new ConvexError({ code: "INVALID_UPLOAD_FILE", message: "Upload metadata is invalid" });
  }
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > CHAT_FILE_LIMITS.maxFileBytes) {
    throw new ConvexError({ code: "INVALID_UPLOAD_SIZE", message: "File size is outside the upload limit" });
  }
  return {
    clientId,
    name,
    relativePath,
    mimeType: normalizeUploadMime(input.mimeType),
    sizeBytes: input.sizeBytes,
    sha256,
  };
}

export const reserveBatch = mutation({
  args: {
    requestId: v.string(),
    threadId: v.optional(v.string()),
    files: v.array(uploadDescriptor),
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const requestId = boundedRequestId(args.requestId);
    const threadId = ownerThread(args.threadId);
    if (!args.files.length || args.files.length > CHAT_FILE_LIMITS.maxFilesPerBatch) {
      throw new ConvexError({ code: "UPLOAD_BATCH_LIMIT", message: "Upload batch has too many files" });
    }
    const files = args.files.map(validatedDescriptor);
    if (new Set(files.map((file) => file.clientId)).size !== files.length) {
      throw new ConvexError({ code: "INVALID_UPLOAD_FILE", message: "Upload client identities must be unique" });
    }
    const totalBytes = files.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (!Number.isSafeInteger(totalBytes) || totalBytes > CHAT_FILE_LIMITS.maxBatchBytes) {
      throw new ConvexError({ code: "UPLOAD_BATCH_LIMIT", message: "Upload batch is too large" });
    }

    const prior = await ctx.db
      .query("uploadBatches")
      .withIndex("by_request", (q) => q.eq("requestId", requestId))
      .first();
    if (prior) {
      if (prior.threadId !== threadId || prior.fileCount !== files.length || prior.totalBytes !== totalBytes) {
        throw new ConvexError({ code: "UPLOAD_REQUEST_CONFLICT", message: "Upload request identity was reused with different metadata" });
      }
      const rows = await Promise.all(prior.fileIds.map((fileId) => ctx.db.get(fileId)));
      if (rows.some((row, index) => !row || row.originalName !== files[index].name || row.expectedSha256 !== files[index].sha256)) {
        throw new ConvexError({ code: "UPLOAD_REQUEST_CONFLICT", message: "Upload request identity was reused with different files" });
      }
      return {
        batchId: String(prior._id),
        expiresAt: prior.expiresAt,
        files: rows.map((row, index) => ({ clientId: files[index].clientId, ...publicFile(row) })),
      };
    }

    const recentBatches = await ctx.db
      .query("uploadBatches")
      .withIndex("by_createdAt", (q) => q.gte("createdAt", Date.now() - 60_000))
      .take(CHAT_FILE_LIMITS.maxNewBatchesPerMinute + 1);
    if (recentBatches.length >= CHAT_FILE_LIMITS.maxNewBatchesPerMinute) {
      throw new ConvexError({ code: "UPLOAD_RATE_LIMIT", message: "Too many new upload batches; wait a minute" });
    }
    const activeStatuses = ["reserved", "uploading", "uploaded", "processing", "ready", "stored_only", "quarantined", "error", "deleting"];
    const activeGroups = await Promise.all(activeStatuses.map((status) => ctx.db
      .query("files")
      .withIndex("by_status_updated", (q) => q.eq("status", status))
      .take(CHAT_FILE_LIMITS.maxLibraryFiles + 1)));
    const active = activeGroups.flat();
    const activeBytes = active.reduce((sum, row) => sum + Number(row.sizeBytes), 0);
    if (active.length + files.length > CHAT_FILE_LIMITS.maxLibraryFiles || activeBytes + totalBytes > CHAT_FILE_LIMITS.maxLibraryBytes) {
      throw new ConvexError({ code: "UPLOAD_QUOTA", message: "Private file library quota reached" });
    }

    const now = Date.now();
    const fileIds = [];
    for (const file of files) {
      const fileId = await ctx.db.insert("files", {
        originalName: file.name,
        relativePath: file.relativePath,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        expectedSha256: file.sha256,
        r2Key: "pending",
        status: "reserved",
        ingestVersion: 1,
        ingestAttempt: 0,
        searchText: `${file.name} ${file.relativePath}`.slice(0, 1_000),
        libraryVisible: true,
        reviewState: "unreviewed",
        createdAt: now,
        updatedAt: now,
      });
      const r2Key = `owners/daniel/files/${String(fileId)}/v1/original`;
      await ctx.db.patch(fileId, { r2Key });
      await ctx.db.insert("threadFiles", { threadId, fileId, pinned: false, createdAt: now, updatedAt: now });
      fileIds.push(fileId);
    }
    const expiresAt = now + CHAT_FILE_LIMITS.uploadReservationTtlMs;
    const batchId = await ctx.db.insert("uploadBatches", {
      requestId,
      threadId,
      status: "reserved",
      fileIds,
      fileCount: fileIds.length,
      totalBytes,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });
    const rows = await Promise.all(fileIds.map((fileId) => ctx.db.get(fileId)));
    return {
      batchId: String(batchId),
      expiresAt,
      files: rows.map((row, index) => ({ clientId: files[index].clientId, ...publicFile(row) })),
    };
  },
});

