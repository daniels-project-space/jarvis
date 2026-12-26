import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { INGEST_CLAIM_STALE_MS } from "./ingest-claim-stale-ms.impl";

export const retryIngest = mutation({
  args: { fileId: v.id("files"), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    const staleProcessing = file?.status === "processing" && Number(file.lastProgressAt ?? 0) <= Date.now() - INGEST_CLAIM_STALE_MS;
    if (!file || (!staleProcessing && !["uploaded", "error", "stored_only"].includes(file.status))) return null;
    const now = Date.now();
    const ingestVersion = file.ingestVersion + 1;
    await ctx.db.patch(file._id, {
      status: "uploaded",
      ingestVersion,
      ingestAttempt: 0,
      ingestClaimToken: undefined,
      errorCode: undefined,
      lastProgressAt: now,
      updatedAt: now,
    });
    return { fileId: String(file._id), ingestVersion };
  },
});

