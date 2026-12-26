import { v } from "convex/values";
import { mutation, query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { activeIngestCleanupRetryAfter, activeTurnFileLeaseRetryAfter, cleanupKeysForFile, earliestRetryAfter } from "./ingest-claim-stale-ms.impl";

export const beginDelete = mutation({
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
      return {
        ok: true as const,
        deferred: retryAfterMs !== null,
        ...(retryAfterMs === null ? {} : { retryAfterMs }),
        r2Keys: cleanupKeysForFile(file),
        idempotent: true as const,
      };
    }
    const reference = await ctx.db.query("creationFileRefs").withIndex("by_file", (q) => q.eq("fileId", file._id)).first();
    if (reference) return { ok: false as const, reason: "creation_reference" as const };
    const turnLeaseRetryAfterMs = await activeTurnFileLeaseRetryAfter(ctx, file._id, now);
    if (turnLeaseRetryAfterMs !== null) {
      await ctx.db.patch(file._id, {
        status: "deleting",
        deletePreviousStatus: file.status,
        libraryVisible: false,
        updatedAt: now,
      });
      return {
        ok: true as const,
        deferred: true as const,
        retryAfterMs: turnLeaseRetryAfterMs,
        r2Keys: cleanupKeysForFile(file),
        idempotent: false as const,
      };
    }
    if (file.status === "uploading" && Number(file.uploadClaimExpiresAt ?? 0) > now) {
      await ctx.db.patch(file._id, {
        cancelRequestedAt: now,
        errorCode: "delete_requested",
        libraryVisible: false,
        updatedAt: now,
      });
      return {
        ok: true as const,
        deferred: true as const,
        retryAfterMs: Number(file.uploadClaimExpiresAt) - now,
        r2Keys: cleanupKeysForFile(file),
        idempotent: false as const,
      };
    }
    const ingestRetryAfterMs = activeIngestCleanupRetryAfter(file, now);
    if (ingestRetryAfterMs !== null) {
      await ctx.db.patch(file._id, {
        status: "deleting",
        deletePreviousStatus: "processing",
        libraryVisible: false,
        updatedAt: now,
      });
      return {
        ok: true as const,
        deferred: true as const,
        retryAfterMs: ingestRetryAfterMs,
        r2Keys: cleanupKeysForFile(file),
        idempotent: false as const,
      };
    }
    await ctx.db.patch(file._id, {
      status: "deleting",
      deletePreviousStatus: file.status,
      libraryVisible: false,
      updatedAt: now,
    });
    return { ok: true as const, deferred: false as const, r2Keys: cleanupKeysForFile(file), idempotent: false as const };
  },
});

