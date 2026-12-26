import { ConvexError } from "convex/values";
import { query } from "../_generated/server";
import { CHAT_FILE_LIMITS } from "../../src/lib/chat-files";

export const INGEST_CLAIM_STALE_MS = 90_000;

export function ownerThread(value: string | undefined): string {
  const threadId = value?.trim() || "main";
  if (!threadId || threadId.length > 120 || threadId.startsWith("guest:")) {
    throw new ConvexError({ code: "INVALID_FILE_THREAD", message: "Private files require an owner chat" });
  }
  return threadId;
}

export function publicFile(row: any) {
  return {
    fileId: String(row._id),
    name: row.originalName,
    relativePath: row.relativePath,
    mimeType: row.detectedMimeType ?? row.mimeType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    summary: row.summary,
    extractedChars: row.extractedChars,
    chunkCount: row.chunkCount,
    pageCount: row.pageCount,
    sheetNames: row.sheetNames,
    errorCode: row.errorCode,
    reviewState: row.reviewState ?? "unreviewed",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function cleanupKeysForFile(file: any): string[] {
  const prefix = `owners/daniel/files/${String(file._id)}/v${Number(file.ingestVersion)}`;
  return [...new Set([
    String(file.r2Key),
    file.extractedTextR2Key ? String(file.extractedTextR2Key) : `${prefix}/extracted.txt`,
    file.previewR2Key ? String(file.previewR2Key) : `${prefix}/preview.webp`,
  ])];
}

/**
 * A deleting row may still have a live ingestion worker which can be between
 * writing deterministic derived objects and recording them in Convex. Keep
 * the durable deletion outbox open until that claim can no longer write.
 */
export function activeIngestCleanupRetryAfter(file: any, now: number): number | null {
  const isIngesting = file.status === "processing"
    || (file.status === "deleting" && file.deletePreviousStatus === "processing");
  if (!isIngesting || !file.ingestClaimToken) return null;
  const lastProgressAt = Number(file.lastProgressAt ?? 0);
  if (!Number.isFinite(lastProgressAt)) return null;
  const retryAfterMs = lastProgressAt + INGEST_CLAIM_STALE_MS - now;
  return retryAfterMs > 0 ? retryAfterMs : null;
}

export function earliestRetryAfter(...values: Array<number | null>): number | null {
  const candidates = values.filter((value): value is number => value !== null && value > 0);
  return candidates.length ? Math.min(...candidates) : null;
}

/** Expired leases are harmless to deletion, but remove a bounded set on the
 * file's normal lifecycle path so crashed workers cannot accumulate rows. */
export async function activeTurnFileLeaseRetryAfter(ctx: { db: any }, fileId: any, now: number): Promise<number | null> {
  const expired = await ctx.db
    .query("chatTurnFileLeases")
    .withIndex("by_file_expiry", (q: any) => q.eq("fileId", fileId).lte("expiresAt", now))
    .take(CHAT_FILE_LIMITS.maxFilesPerMessage + 1);
  for (const lease of expired) await ctx.db.delete(lease._id);
  const active = await ctx.db
    .query("chatTurnFileLeases")
    .withIndex("by_file_expiry", (q: any) => q.eq("fileId", fileId).gt("expiresAt", now))
    .first();
  if (!active) return null;
  return Math.max(1, Number(active.expiresAt) - now);
}

