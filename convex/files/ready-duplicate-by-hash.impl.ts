import { v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { CHAT_FILE_LIMITS, FILE_READY_STATUSES, normalizeUploadSha256 } from "../../src/lib/chat-files";

export const readyDuplicateByHash = query({
  args: { fileId: v.id("files"), sha256: v.string(), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const sha256 = normalizeUploadSha256(args.sha256);
    if (!sha256) return null;
    const candidates = await ctx.db.query("files").withIndex("by_sha256", (q) => q.eq("sha256", sha256)).take(5);
    const match = candidates.find((file) => String(file._id) !== String(args.fileId) && FILE_READY_STATUSES.has(file.status));
    if (!match) return null;
    const chunks = await ctx.db.query("fileChunks").withIndex("by_file_ordinal", (q) => q.eq("fileId", match._id)).take(CHAT_FILE_LIMITS.maxChunks);
    return { file: match, chunks: chunks.map((chunk) => ({ ordinal: chunk.ordinal, text: chunk.text, page: chunk.page, sheet: chunk.sheet, cellRange: chunk.cellRange })) };
  },
});

