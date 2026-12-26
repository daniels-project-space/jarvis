import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { activeIngestCleanupRetryAfter, activeTurnFileLeaseRetryAfter, earliestRetryAfter } from "./ingest-claim-stale-ms.impl";

export const finishDelete = mutation({
  args: { fileId: v.id("files"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.status !== "deleting") return false;
    const now = Date.now();
    if (earliestRetryAfter(
      activeIngestCleanupRetryAfter(file, now),
      await activeTurnFileLeaseRetryAfter(ctx, file._id, now),
    ) !== null) return false;
    const [chunks, threadLinks] = await Promise.all([
      ctx.db.query("fileChunks").withIndex("by_file_ordinal", (q) => q.eq("fileId", file._id)).collect(),
      ctx.db.query("threadFiles").withIndex("by_file", (q) => q.eq("fileId", file._id)).collect(),
    ]);
    // Keep messageFiles as immutable provenance. Their small manifest remains
    // visible after bytes are deleted, while ready-file validation prevents
    // any deleted content from re-entering a model turn.
    for (const row of [...chunks, ...threadLinks]) await ctx.db.delete(row._id);
    await ctx.db.patch(file._id, {
      status: "deleted",
      deletePreviousStatus: undefined,
      uploadClaimToken: undefined,
      uploadClaimExpiresAt: undefined,
      cancelRequestedAt: undefined,
      ingestClaimToken: undefined,
      summary: undefined,
      searchText: file.originalName,
      extractedChars: 0,
      chunkCount: 0,
      libraryVisible: false,
      updatedAt: now,
    });
    return true;
  },
});

