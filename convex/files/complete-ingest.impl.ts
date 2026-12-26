import { ConvexError, v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { CHAT_FILE_LIMITS, normalizeUploadMime, normalizeUploadSha256 } from "../../src/lib/chat-files";

const extractedChunk = v.object({
  ordinal: v.number(),
  text: v.string(),
  page: v.optional(v.number()),
  sheet: v.optional(v.string()),
  cellRange: v.optional(v.string()),
});

export const completeIngest = mutation({
  args: {
    fileId: v.id("files"),
    ingestVersion: v.number(),
    claimToken: v.string(),
    sha256: v.string(),
    detectedMimeType: v.string(),
    status: v.union(v.literal("ready"), v.literal("stored_only")),
    summary: v.optional(v.string()),
    extractedTextR2Key: v.optional(v.string()),
    previewR2Key: v.optional(v.string()),
    extractedChars: v.number(),
    pageCount: v.optional(v.number()),
    sheetNames: v.optional(v.array(v.string())),
    chunks: v.array(extractedChunk),
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    // A deletion keeps the active claim only while the worker might still
    // write a derived object. Once that exact worker has reached its terminal
    // completion callback, clear the claim immediately so its already-durable
    // cleanup can proceed instead of waiting for the stale-claim window.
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
      return { ok: false, reason: "stale_claim" as const };
    }
    if (!file || file.status !== "processing" || file.ingestVersion !== args.ingestVersion || file.ingestClaimToken !== args.claimToken) {
      return { ok: false, reason: "stale_claim" as const };
    }
    const sha256 = normalizeUploadSha256(args.sha256);
    if (!sha256 || sha256 !== file.expectedSha256) {
      await ctx.db.patch(file._id, {
        status: "quarantined",
        errorCode: "content_digest_mismatch",
        ingestClaimToken: undefined,
        lastProgressAt: Date.now(),
        updatedAt: Date.now(),
      });
      return { ok: false, reason: "digest_mismatch" as const };
    }
    if (args.chunks.length > CHAT_FILE_LIMITS.maxChunks || args.extractedChars > CHAT_FILE_LIMITS.maxExtractedChars) {
      throw new ConvexError({ code: "INGEST_RESULT_LIMIT", message: "Extracted file result exceeded its durable limit" });
    }
    const oldChunks = await ctx.db.query("fileChunks").withIndex("by_file_ordinal", (q) => q.eq("fileId", file._id)).take(CHAT_FILE_LIMITS.maxChunks + 1);
    if (oldChunks.length > CHAT_FILE_LIMITS.maxChunks) throw new Error("file chunk cleanup bound exceeded");
    for (const chunk of oldChunks) await ctx.db.delete(chunk._id);
    const now = Date.now();
    for (let index = 0; index < args.chunks.length; index += 1) {
      const chunk = args.chunks[index];
      if (chunk.ordinal !== index || !chunk.text.trim() || chunk.text.length > 2_200) throw new Error("invalid extracted chunk");
      await ctx.db.insert("fileChunks", {
        fileId: file._id,
        fileKey: String(file._id),
        ordinal: index,
        text: chunk.text,
        page: chunk.page,
        sheet: chunk.sheet?.slice(0, 120),
        cellRange: chunk.cellRange?.slice(0, 80),
        chars: chunk.text.length,
        createdAt: now,
      });
    }
    const summary = args.summary?.trim().slice(0, 1_500) || undefined;
    await ctx.db.patch(file._id, {
      detectedMimeType: normalizeUploadMime(args.detectedMimeType),
      sha256,
      status: args.status,
      summary,
      searchText: `${file.originalName} ${file.relativePath} ${summary ?? ""}`.slice(0, 4_000),
      extractedTextR2Key: args.extractedTextR2Key?.slice(0, 700),
      previewR2Key: args.previewR2Key?.slice(0, 700),
      extractedChars: args.extractedChars,
      chunkCount: args.chunks.length,
      pageCount: args.pageCount,
      sheetNames: args.sheetNames?.slice(0, 50).map((name) => name.slice(0, 120)),
      ingestClaimToken: undefined,
      lastProgressAt: now,
      errorCode: undefined,
      updatedAt: now,
    });
    return { ok: true, status: args.status };
  },
});

