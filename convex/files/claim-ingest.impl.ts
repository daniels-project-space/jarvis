import { v } from "convex/values";
import { mutation } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { INGEST_CLAIM_STALE_MS } from "./ingest-claim-stale-ms.impl";

export const claimIngest = mutation({
  args: { fileId: v.id("files"), ingestVersion: v.number(), claimToken: v.string(), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const file = await ctx.db.get(args.fileId);
    if (!file || file.ingestVersion !== args.ingestVersion) return null;
    const now = Date.now();
    if (file.status === "processing" && Number(file.lastProgressAt ?? 0) > now - INGEST_CLAIM_STALE_MS) return null;
    if (!["uploaded", "error", "processing"].includes(file.status) || file.ingestAttempt >= 3) return null;
    const claimToken = args.claimToken.trim().slice(0, 160);
    if (!claimToken) return null;
    await ctx.db.patch(file._id, {
      status: "processing",
      ingestAttempt: file.ingestAttempt + 1,
      ingestClaimToken: claimToken,
      lastProgressAt: now,
      errorCode: undefined,
      updatedAt: now,
    });
    return { ...file, status: "processing", ingestAttempt: file.ingestAttempt + 1, ingestClaimToken: claimToken };
  },
});

