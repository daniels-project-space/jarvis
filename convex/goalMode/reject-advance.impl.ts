import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { ensureWorkAttempt, patchJobWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { ownsAdvanceLease, recordMissionEvent, upsertGoalAttention } from "./terminal.impl";

export const rejectAdvance = mutation({
  args: {
    id: v.id("missions"),
    jobId: v.id("jobs"),
    expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.optional(v.string()),
    advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()),
    error: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    const job = await ctx.db.get(args.jobId);
    if (
      !mission || mission.mode !== "goal" || mission.status !== "running" ||
      Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt ||
      !ownsAdvanceLease(mission, args) ||
      !job || job.missionId !== String(args.id) || job.status !== "done"
    ) return { requeued: false, stale: true };
    const nextAttempt = Number(job.attempt ?? 1) + 1;
    const now = Date.now();
    if (nextAttempt > Number(job.maxAttempts ?? 16)) {
      const reason = `Goal session repeatedly returned an invalid machine contract: ${args.error.slice(0, 800)}`;
      await patchMissionWithRuntime(ctx, mission, {
        status: "needs_input",
        phase: "blocked",
        pausedPhase: mission.phase,
        failureReason: reason,
        advanceLeaseUntil: undefined,
        updatedAt: now,
      });
      await upsertGoalAttention(ctx, mission, reason);
      return { requeued: false, stale: false };
    }
    await patchJobWithRuntime(ctx, job, {
      status: "pending",
      stage: "checkpointed",
      progress: `Structured contract rejected; correction attempt ${nextAttempt} queued`,
      checkpoint: `JARVIS rejected the previous result because: ${args.error.slice(0, 1_200)}\nReturn the required compact marker and valid JSON contract. Do not redo completed investigation unless needed to repair the contract.`,
      attempt: nextAttempt,
      nextRunAt: now + 5_000,
      completedAt: undefined,
      startedAt: undefined,
      verificationVerdict: undefined,
      verificationNote: undefined,
      verifiedAt: undefined,
    });
    await ensureWorkAttempt(ctx, job, nextAttempt, "pending", now, { parentAttempt: Number(job.attempt ?? 1) });
    await patchMissionWithRuntime(ctx, mission, { advanceLeaseUntil: undefined, updatedAt: now });
    await recordMissionEvent(ctx, String(args.id), "goal_contract_rejected", args.error, mission.phase ?? "goal", mission.percent, {
      attempt: nextAttempt,
    });
    return { requeued: true, stale: false };
  },
});

