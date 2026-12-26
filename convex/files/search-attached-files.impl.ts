import { ConvexError, v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { CHAT_FILE_LIMITS, FILE_READY_STATUSES } from "../../src/lib/chat-files";

export const searchAttachedFiles = query({
  args: {
    messageId: v.id("chatMessages"),
    mode: v.union(v.literal("search"), v.literal("read")),
    text: v.optional(v.string()),
    fileId: v.optional(v.id("files")),
    afterOrdinal: v.optional(v.number()),
    limit: v.optional(v.number()),
    ...actorAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.role !== "user") {
      throw new ConvexError({ code: "INVALID_FILE_MESSAGE", message: "File search requires a user message" });
    }
    const text = args.text?.trim().slice(0, 240) ?? "";
    if (args.mode === "search" && !text) {
      throw new ConvexError({ code: "INVALID_FILE_SEARCH", message: "Search terms are required" });
    }
    const limit = Math.min(6, Math.max(1, Math.floor(args.limit ?? 5)));
    const links = await ctx.db
      .query("messageFiles")
      .withIndex("by_message", (q) => q.eq("messageId", message._id))
      .take(CHAT_FILE_LIMITS.maxFilesPerMessage + 1);
    if (links.length > CHAT_FILE_LIMITS.maxFilesPerMessage) {
      throw new ConvexError({ code: "INVALID_FILE_SELECTION", message: "Message file bound exceeded" });
    }
    const selectedLinks = args.fileId
      ? links.filter((link) => String(link.fileId) === String(args.fileId))
      : links;
    if (args.fileId && selectedLinks.length !== 1) {
      throw new ConvexError({ code: "FILE_NOT_ATTACHED", message: "That file is not attached to this message" });
    }
    const results: Array<{
      fileId: string;
      name: string;
      ordinal: number;
      page?: number;
      sheet?: string;
      cellRange?: string;
      text: string;
    }> = [];
    let remainingChars = CHAT_FILE_LIMITS.maxContextChars;
    if (args.mode === "read") {
      if (!args.fileId) {
        throw new ConvexError({ code: "INVALID_FILE_READ", message: "Reading requires an attached file identity" });
      }
      const afterOrdinal = Math.floor(args.afterOrdinal ?? -1);
      if (!Number.isSafeInteger(afterOrdinal) || afterOrdinal < -1 || afterOrdinal >= CHAT_FILE_LIMITS.maxChunks) {
        throw new ConvexError({ code: "INVALID_FILE_READ", message: "Read cursor is invalid" });
      }
      const file = await ctx.db.get(args.fileId);
      if (!file || !FILE_READY_STATUSES.has(String(file.status))) {
        throw new ConvexError({ code: "FILE_NOT_READY", message: "Attached file is not ready" });
      }
      const chunks = await ctx.db
        .query("fileChunks")
        .withIndex("by_file_ordinal", (q) => q.eq("fileId", file._id).gt("ordinal", afterOrdinal))
        .take(limit + 1);
      for (const chunk of chunks.slice(0, limit)) {
        const raw = String(chunk.text).slice(0, 2_200);
        if (results.length && raw.length > remainingChars) break;
        const excerpt = raw.slice(0, remainingChars);
        if (!excerpt) break;
        results.push({
          fileId: String(file._id),
          name: String(file.originalName),
          ordinal: Number(chunk.ordinal),
          page: chunk.page === undefined ? undefined : Number(chunk.page),
          sheet: chunk.sheet === undefined ? undefined : String(chunk.sheet),
          cellRange: chunk.cellRange === undefined ? undefined : String(chunk.cellRange),
          text: excerpt,
        });
        remainingChars -= excerpt.length;
        if (remainingChars <= 0) break;
      }
      const nextOrdinal = results.at(-1)?.ordinal ?? afterOrdinal;
      return {
        mode: "read" as const,
        fileId: String(file._id),
        results,
        nextOrdinal,
        hasMore: chunks.length > results.length,
      };
    }

    for (const link of selectedLinks) {
      if (results.length >= limit || remainingChars <= 0) break;
      const file = await ctx.db.get(link.fileId);
      if (!file || !FILE_READY_STATUSES.has(String(file.status))) continue;
      const matches = await ctx.db
        .query("fileChunks")
        .withSearchIndex("search_text", (q) => q.search("text", text).eq("fileKey", String(file._id)))
        .take(limit - results.length);
      for (const chunk of matches) {
        const excerpt = String(chunk.text).slice(0, Math.min(1_200, remainingChars));
        if (!excerpt) continue;
        results.push({
          fileId: String(file._id),
          name: String(file.originalName),
          ordinal: Number(chunk.ordinal),
          page: chunk.page === undefined ? undefined : Number(chunk.page),
          sheet: chunk.sheet === undefined ? undefined : String(chunk.sheet),
          cellRange: chunk.cellRange === undefined ? undefined : String(chunk.cellRange),
          text: excerpt,
        });
        remainingChars -= excerpt.length;
        if (results.length >= limit || remainingChars <= 0) break;
      }
    }
    return { mode: "search" as const, results, hasMore: false };
  },
});

