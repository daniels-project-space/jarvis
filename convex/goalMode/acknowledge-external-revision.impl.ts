import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { recordMissionEvent, resolveGoalAttention } from "./terminal.impl";

export const acknowledgeExternalRevision = mutation({
  args: {
    id: v.id("missions"),
    wave: v.number(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (
      !mission ||
      mission.externalRevisionRequested !== "pending" ||
      Number(mission.externalRevisionWave ?? 0) !== args.wave ||
      mission.externalKind !== "app-factory" ||
      !mission.externalRunId
    ) return false;
    if (mission.status === "cancelled" || mission.status === "done") {
      await patchMissionWithRuntime(ctx, mission, {
        externalRevisionRequested: undefined,
        externalRevisionWave: undefined,
        externalRevisionUpdatedAt: Date.now(),
        updatedAt: Date.now(),
      });
      return false;
    }
    const now = Date.now();
    const paused = mission.status === "paused";
    await patchMissionWithRuntime(ctx, mission, {
      status: paused ? "paused" : "running",
      phase: paused ? "paused" : "building",
      pausedPhase: paused ? "building" : undefined,
      revisionWave: args.wave,
      maxRevisionWaves: Math.max(args.wave, Number(mission.maxRevisionWaves ?? 2)),
      pendingRefinements: undefined,
      externalRevisionRequested: undefined,
      externalRevisionWave: undefined,
      externalRevisionUpdatedAt: now,
      externalStatus: "active",
      externalStage: "build",
      externalUpdatedAt: now,
      externalControlRequested: paused ? "pause" : mission.externalControlRequested,
      externalControlUpdatedAt: paused ? now : mission.externalControlUpdatedAt,
      externalActionFailures: 0,
      externalActionError: undefined,
      externalActionAlertedAt: undefined,
      failureReason: undefined,
      advanceLeaseUntil: undefined,
      updatedAt: now,
    });
    await resolveGoalAttention(ctx, args.id);
    await recordMissionEvent(ctx, String(args.id), "goal_factory_refinement_applied", `App Factory accepted repair wave ${args.wave} on the same generated app`, paused ? "paused" : "building", mission.percent, {
      wave: args.wave,
      externalRunId: mission.externalRunId,
    });
    return true;
  },
});

