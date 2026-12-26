import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { exactFence, fenceArgs } from "./carried-integration-delivery.impl";
import { sha256Hex } from "./controller-state-ms.impl";

export const observe = mutation({
  args: { ...fenceArgs, effectId: v.string(), observation: v.union(v.literal("applied"), v.literal("not_applied"), v.literal("unknown")), providerHeadSha: v.optional(v.string()), providerResponse: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    if (!await exactFence(ctx, mission, attempt, args, job) || args.effectId.length < 1 || args.effectId.length > 300) return false;
    const effect: any = await ctx.db.query("integrationProviderEffects")
      .withIndex("by_attempt_effect", (q: any) => q.eq("integrationAttemptId", attempt._id).eq("effectId", args.effectId)).first();
    if (!effect) return false;
    if (args.observation === "applied" && args.providerHeadSha !== effect.headSha) return false;
    if (effect.observation && (effect.observation !== args.observation
      || (effect.providerHeadSha ?? undefined) !== args.providerHeadSha)
      && effect.observation !== "unknown") return false;
    const now = Date.now();
    const providerResponse = args.providerResponse?.slice(0, 8_000);
    const providerResponseDigest = args.providerResponse ? await sha256Hex(args.providerResponse) : undefined;
    await ctx.db.patch(effect._id, {
      observation: args.observation, providerHeadSha: args.providerHeadSha,
      providerResponse, providerResponseDigest, observedAt: now,
    });
    const finalEffect = effect.effectKind === "update_ref";
    await ctx.db.patch(attempt._id, {
      status: finalEffect && args.observation === "applied" ? "provider_waiting" : "prepared",
      ...(finalEffect ? { providerObservation: args.observation, providerObservedHeadSha: args.providerHeadSha } : {}),
      updatedAt: now,
    });
    return true;
  },
});

