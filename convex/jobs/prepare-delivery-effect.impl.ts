import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { attemptExecutionAuthorityFor, hasLiveControllerFence } from "./dispatch-lease-ms.impl";

// A provider write is legal only after this exact effect is durably prepared
// under the live controller fence. Replays return the same preparation; they
// cannot replace it with another PR/head/effect identity.
export const prepareDeliveryEffect = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), authorityDigest: v.optional(v.string()), deliveryAttemptId: v.id("deliveryAttempts"),
    sourceWorkAttempt: v.number(), deliveryGeneration: v.number(), deliveryRunId: v.string(),
    deliveryLeaseOwner: v.string(), deliveryLeaseToken: v.string(), deliveryLeaseVersion: v.number(),
    effectId: v.string(), effectKind: v.union(v.literal("create_draft_pr"), v.literal("create_pr"), v.literal("promote_pr"), v.literal("merge_pr")),
    reviewedHeadSha: v.string(), reviewedBaseSha: v.string(), pullRequestNumber: v.optional(v.number()),
    reconcileOnly: v.optional(v.boolean()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row: any = await ctx.db.get(a.jobId);
    const delivery: any = await ctx.db.get(a.deliveryAttemptId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)
      || !hasLiveControllerFence(row, delivery, a) || delivery.status !== "running") return null;
    if (a.reviewedHeadSha !== delivery.reviewedHeadSha || a.reviewedBaseSha !== delivery.reviewedBaseSha) return null;
    if (delivery.policy === "read_only") return null;
    if (delivery.policy === "manual" && a.effectKind !== "create_draft_pr") return null;
    if (delivery.policy === "auto_merge" && !["create_pr", "promote_pr", "merge_pr"].includes(a.effectKind)) return null;
    if (a.effectKind === "merge_pr" && (!a.pullRequestNumber || delivery.pullRequestNumber !== a.pullRequestNumber)) return null;
    const prior = (delivery.effects ?? []).find((effect: any) => effect.effectId === a.effectId);
    if (prior) {
      if (prior.effectKind !== a.effectKind || prior.reviewedHeadSha !== a.reviewedHeadSha
        || prior.reviewedBaseSha !== a.reviewedBaseSha
        || Number(prior.pullRequestNumber ?? 0) !== Number(a.pullRequestNumber ?? 0)) return null;
      await ctx.db.patch(delivery._id, {
        preparedEffectId: prior.effectId, preparedEffectKind: prior.effectKind,
        preparedEffectAt: prior.preparedAt, providerObservation: prior.observation,
        providerObservedAt: prior.observedAt, currentStep: "prepared",
        heartbeatAt: Date.now(), updatedAt: Date.now(),
      });
      return { effectId: prior.effectId, replay: true, observation: prior.observation ?? null };
    }
    if (a.reconcileOnly || (delivery.preparedEffectId && !delivery.providerObservation)) return null;
    const now = Date.now();
    await ctx.db.patch(delivery._id, {
      preparedEffectId: a.effectId.slice(0, 160), preparedEffectKind: a.effectKind,
      preparedEffectAt: now, providerObservation: undefined, providerObservedAt: undefined,
      currentStep: "prepared", heartbeatAt: now, updatedAt: now,
      effects: [...(delivery.effects ?? []), {
        effectId: a.effectId.slice(0, 160), effectKind: a.effectKind, preparedAt: now,
        reviewedHeadSha: a.reviewedHeadSha, reviewedBaseSha: a.reviewedBaseSha,
        pullRequestNumber: a.pullRequestNumber,
      }],
    });
    return { effectId: a.effectId.slice(0, 160), replay: false };
  },
});

