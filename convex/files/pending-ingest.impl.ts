import { v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { INGEST_CLAIM_STALE_MS } from "./ingest-claim-stale-ms.impl";

export const pendingIngest = query({
  args: { limit: v.optional(v.number()), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const limit = Math.min(12, Math.max(1, Math.floor(args.limit ?? 8)));
    const [uploaded, failed, processing] = await Promise.all([
      ctx.db.query("files").withIndex("by_status_updated", (q) => q.eq("status", "uploaded")).order("asc").take(limit),
      ctx.db.query("files").withIndex("by_status_updated", (q) => q.eq("status", "error")).order("asc").take(limit),
      ctx.db.query("files").withIndex("by_status_updated", (q) => q.eq("status", "processing")).order("asc").take(limit),
    ]);
    const staleBefore = Date.now() - INGEST_CLAIM_STALE_MS;
    return [...uploaded, ...failed, ...processing]
      .filter((file) => file.ingestAttempt < 3 && (file.status !== "processing" || Number(file.lastProgressAt ?? 0) <= staleBefore))
      .slice(0, limit)
      .map((file) => ({ fileId: String(file._id), ingestVersion: file.ingestVersion }));
  },
});

