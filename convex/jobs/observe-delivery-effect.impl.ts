import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { attemptExecutionAuthorityFor, hasLiveControllerFence } from "./dispatch-lease-ms.impl";

export const observeDeliveryEffect = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), authorityDigest: v.optional(v.string()), deliveryAttemptId: v.id("deliveryAttempts"),
    sourceWorkAttempt: v.number(), deliveryGeneration: v.number(), deliveryRunId: v.string(),
    deliveryLeaseOwner: v.string(), deliveryLeaseToken: v.string(), deliveryLeaseVersion: v.number(),
    effectId: v.string(), observation: v.union(v.literal("applied"), v.literal("not_applied"), v.literal("unknown")),
    pullRequestNumber: v.optional(v.number()), pullRequestUrl: v.optional(v.string()),
    pullRequestNodeId: v.optional(v.string()), pullRequestDraft: v.optional(v.boolean()),
    observedPullRequestHead: v.optional(v.string()), observedPullRequestBase: v.optional(v.string()),
    mergeCommitSha: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row: any = await ctx.db.get(a.jobId);
    const delivery: any = await ctx.db.get(a.deliveryAttemptId);
    if (!row || !delivery || row.status !== "running" || delivery.status !== "running"
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)
      || !hasLiveControllerFence(row, delivery, a) || delivery.preparedEffectId !== a.effectId) return false;
    if (a.observedPullRequestHead && a.observedPullRequestHead !== delivery.reviewedHeadSha) return false;
    if (a.observedPullRequestBase && a.observedPullRequestBase !== delivery.reviewedBaseSha) return false;
    const now = Date.now();
    const effects = [...(delivery.effects ?? [])];
    const effectIndex = effects.findIndex((effect: any) => effect.effectId === a.effectId);
    if (effectIndex < 0) return false;
    const prepared = effects[effectIndex];
    if (a.observation === "applied") {
      if (!a.pullRequestNumber || !a.pullRequestUrl || !a.pullRequestNodeId
        || typeof a.pullRequestDraft !== "boolean"
        || a.observedPullRequestHead !== delivery.reviewedHeadSha
        || a.observedPullRequestBase !== delivery.reviewedBaseSha) return false;
      if (prepared.pullRequestNumber && prepared.pullRequestNumber !== a.pullRequestNumber) return false;
      if (prepared.effectKind === "create_draft_pr" && a.pullRequestDraft !== true) return false;
      if (["create_pr", "promote_pr", "merge_pr"].includes(prepared.effectKind) && a.pullRequestDraft !== false) return false;
      if (prepared.effectKind === "merge_pr" && !a.mergeCommitSha) return false;
    }
    effects[effectIndex] = {
      ...prepared, observation: a.observation, observedAt: now,
      pullRequestNumber: a.pullRequestNumber ?? prepared.pullRequestNumber,
      pullRequestUrl: a.pullRequestUrl, pullRequestNodeId: a.pullRequestNodeId,
      pullRequestDraft: a.pullRequestDraft, observedPullRequestHead: a.observedPullRequestHead,
      observedPullRequestBase: a.observedPullRequestBase, mergeCommitSha: a.mergeCommitSha,
    };
    await ctx.db.patch(delivery._id, {
      providerObservation: a.observation, providerObservedAt: now,
      pullRequestNumber: a.pullRequestNumber ?? delivery.pullRequestNumber,
      pullRequestUrl: a.pullRequestUrl ?? delivery.pullRequestUrl,
      pullRequestNodeId: a.pullRequestNodeId ?? delivery.pullRequestNodeId,
      pullRequestDraft: a.pullRequestDraft ?? delivery.pullRequestDraft,
      observedPullRequestHead: a.observedPullRequestHead ?? delivery.observedPullRequestHead,
      observedPullRequestBase: a.observedPullRequestBase ?? delivery.observedPullRequestBase,
      mergeCommitSha: a.mergeCommitSha ?? delivery.mergeCommitSha,
      currentStep: "observing", heartbeatAt: now, updatedAt: now,
      effects,
    });
    return true;
  },
});

