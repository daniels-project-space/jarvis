import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { attemptFor } from "./dispatch-lease-ms.impl";

export const markCloudWorkspaceTerminated = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), providerWorkspaceId: v.string(),
    providerSessionId: v.string(), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!attempt || attempt.providerWorkspaceId !== a.providerWorkspaceId || attempt.providerSessionId !== a.providerSessionId) return false;
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      providerTerminatedAt: now,
      cloudWorkspaceCleanupEligible: undefined,
      cleanupAttempts: undefined,
      cleanupNextRetryAt: undefined,
      lastEventAt: now,
    });
    const fingerprint = `cloud-cleanup-blocked:${String(a.jobId)}:${a.expectedAttempt}:${a.providerWorkspaceId.slice(0, 80)}`;
    const attention = await ctx.db.query("attentionItems")
      .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint)).first();
    if (attention && attention.status !== "resolved" && attention.status !== "dismissed") {
      await ctx.db.patch(attention._id, { status: "resolved", updatedAt: now });
    }
    return true;
  },
});

