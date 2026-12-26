import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { attemptFor } from "./dispatch-lease-ms.impl";

const CLOUD_WORKSPACE_CLEANUP_RETRY_BASE_MS = 60_000;

const CLOUD_WORKSPACE_CLEANUP_RETRY_MAX_MS = 30 * 60_000;

export const noteCloudWorkspaceCleanupBlocked = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), providerWorkspaceId: v.string(),
    providerSessionId: v.string(), code: v.string(), reason: v.string(), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!attempt || attempt.providerWorkspaceId !== a.providerWorkspaceId
      || attempt.providerSessionId !== a.providerSessionId || attempt.providerTerminatedAt) return false;
    const now = Date.now();
    const cleanupAttempts = Math.max(0, Math.floor(attempt.cleanupAttempts ?? 0)) + 1;
    const cleanupRetryDelay = Math.min(
      CLOUD_WORKSPACE_CLEANUP_RETRY_MAX_MS,
      CLOUD_WORKSPACE_CLEANUP_RETRY_BASE_MS * 2 ** Math.min(cleanupAttempts - 1, 5),
    );
    const reason = redactSensitiveText(a.reason).slice(0, 500);
    await ctx.db.patch(attempt._id, {
      cloudWorkspaceCleanupEligible: true,
      cleanupAttempts,
      cleanupNextRetryAt: now + cleanupRetryDelay,
      cleanupBlockedCode: a.code.slice(0, 80),
      cleanupBlockedReason: reason,
      cleanupBlockedAt: now, lastEventAt: now,
    });
    const fingerprint = `cloud-cleanup-blocked:${String(a.jobId)}:${a.expectedAttempt}:${a.providerWorkspaceId.slice(0, 80)}`;
    const existing = await ctx.db.query("attentionItems")
      .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint)).first();
    const item = {
      fingerprint,
      title: `Cloud workspace cleanup blocked · ${String(attempt.providerName ?? "historical provider")}`.slice(0, 140),
      detail: reason,
      evidence: [`Job ${String(a.jobId)}`, `Attempt ${a.expectedAttempt}`, `Code ${a.code.slice(0, 80)}`],
      severity: "warning", impact: 70, urgency: 55, confidence: 1,
      actionClass: "ask", authority: "provider-cleanup", status: "open",
      jobId: String(a.jobId), updatedAt: now,
    };
    if (existing) await ctx.db.patch(existing._id, item);
    else await ctx.db.insert("attentionItems", { ...item, createdAt: now });
    return true;
  },
});

