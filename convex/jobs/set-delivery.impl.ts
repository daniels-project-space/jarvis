import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime } from "../controlPlane";
import { attemptExecutionAuthorityFor, deliveryAttemptFor, hasLiveControllerFence, hasLiveDeliveryLease } from "./dispatch-lease-ms.impl";
import { matchingAppliedEffect, openStaleReviewAttention, outcomeAllowed } from "./delivery-outcomes.impl";

export const setDelivery = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    authorityDigest: v.optional(v.string()),
    branch: v.optional(v.string()),
    pullRequestUrl: v.optional(v.string()),
    deliveryStatus: v.optional(v.union(
      v.literal("branch"),
      v.literal("pull_request"),
      v.literal("merged"),
      v.literal("blocked"),
    )),
    mergeCommitSha: v.optional(v.string()),
    observedPullRequestHead: v.optional(v.string()),
    observedPullRequestBase: v.optional(v.string()),
    pullRequestNumber: v.optional(v.number()),
    pullRequestNodeId: v.optional(v.string()),
    pullRequestDraft: v.optional(v.boolean()),
    outcome: v.optional(v.union(
      v.literal("protected_draft"), v.literal("read_only_complete"), v.literal("no_change"),
      v.literal("merged"), v.literal("blocked"), v.literal("needs_attention"),
    )),
    providerCall: v.optional(v.boolean()),
    deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    deliveryLeaseOwner: v.optional(v.string()),
    deliveryLeaseToken: v.optional(v.string()),
    deliveryLeaseVersion: v.optional(v.number()),
    sourceWorkAttempt: v.optional(v.number()),
    deliveryGeneration: v.optional(v.number()),
    deliveryRunId: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)) return false;
    if (!hasLiveDeliveryLease(row, a)) return false;
    const delivery = a.deliveryGeneration === undefined ? null : await deliveryAttemptFor(ctx, a.jobId, Number(a.sourceWorkAttempt), Number(a.deliveryGeneration));
    if (!delivery || !hasLiveControllerFence(row, delivery, a)) return false;
    const policy = String(delivery.policy);
    if ((policy === "manual" && a.deliveryStatus === "merged")
      || (policy === "read_only" && (a.providerCall === true || a.deliveryStatus === "merged" || a.pullRequestUrl))
      || (a.deliveryStatus === "merged" && policy !== "auto_merge")) return false;
    if (a.observedPullRequestHead && a.observedPullRequestHead !== delivery.reviewedHeadSha && a.outcome !== "needs_attention") return false;
    if (a.observedPullRequestBase && a.observedPullRequestBase !== delivery.reviewedBaseSha && a.outcome !== "needs_attention") return false;
    if (a.outcome && !outcomeAllowed(policy, a.outcome)) return false;
    if (a.outcome === "protected_draft" && (!a.pullRequestNumber || !a.pullRequestUrl || a.pullRequestDraft !== true
      || !a.pullRequestNodeId || a.observedPullRequestHead !== delivery.reviewedHeadSha
      || a.observedPullRequestBase !== delivery.reviewedBaseSha)) return false;
    if (a.outcome === "read_only_complete" && (a.providerCall || a.pullRequestNumber || a.pullRequestUrl)) return false;
    if (a.outcome === "merged" && (!a.mergeCommitSha || a.deliveryStatus !== "merged" || a.pullRequestDraft !== false)) return false;
    const providerBacked = a.providerCall === true || a.outcome === "protected_draft" || a.outcome === "merged"
      || a.deliveryStatus === "pull_request" || a.deliveryStatus === "merged";
    if (providerBacked) {
      const kinds = a.deliveryStatus === "merged" || a.outcome === "merged"
        ? ["merge_pr"]
        : policy === "manual" ? ["create_draft_pr"] : ["create_pr", "promote_pr"];
      const applied = matchingAppliedEffect(delivery, kinds, a);
      if (!applied) return false;
      if (a.pullRequestNumber !== applied.pullRequestNumber || a.pullRequestUrl !== applied.pullRequestUrl
        || a.pullRequestNodeId !== applied.pullRequestNodeId || a.pullRequestDraft !== applied.pullRequestDraft
        || a.observedPullRequestHead !== applied.observedPullRequestHead
        || a.observedPullRequestBase !== applied.observedPullRequestBase) return false;
      if (a.deliveryStatus === "merged" && a.mergeCommitSha !== applied.mergeCommitSha) return false;
    }
    await patchJobWithRuntime(ctx, row, {
      branch: a.branch,
      pullRequestUrl: a.pullRequestUrl,
      deliveryStatus: a.deliveryStatus,
      mergeCommitSha: a.mergeCommitSha?.slice(0, 80),
      mergedAt: a.deliveryStatus === "merged" ? Date.now() : undefined,
      heartbeatAt: Date.now(),
    });
    await ctx.db.patch(delivery._id, {
      observedPullRequestHead: a.observedPullRequestHead ?? delivery.observedPullRequestHead,
      observedPullRequestBase: a.observedPullRequestBase ?? delivery.observedPullRequestBase,
      pullRequestNumber: a.pullRequestNumber ?? delivery.pullRequestNumber,
      pullRequestUrl: a.pullRequestUrl ?? delivery.pullRequestUrl,
      pullRequestNodeId: a.pullRequestNodeId ?? delivery.pullRequestNodeId,
      pullRequestDraft: a.pullRequestDraft ?? delivery.pullRequestDraft,
      mergeCommitSha: a.mergeCommitSha ?? delivery.mergeCommitSha,
      outcome: a.outcome ?? delivery.outcome,
      currentStep: a.outcome ? "receipt" : a.deliveryStatus === "pull_request" ? "preflight" : "preflight",
      heartbeatAt: Date.now(), updatedAt: Date.now(),
    });
    if (a.outcome === "needs_attention") await openStaleReviewAttention(ctx, row, Date.now());
    return true;
  },
});

