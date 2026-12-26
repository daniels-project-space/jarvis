import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { resolveGoalAttention } from "./terminal.impl";

export const acknowledgeExternalControl = mutation({
  args: {
    id: v.id("missions"),
    action: v.union(v.literal("pause"), v.literal("resume"), v.literal("retry")),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (!mission || mission.externalControlRequested !== args.action) return false;
    const now = Date.now();
    const recoveredResume = (args.action === "resume" || args.action === "retry") && mission.status === "needs_input" && Boolean(mission.externalActionAlertedAt);
    await patchMissionWithRuntime(ctx, mission, {
      externalControlRequested: undefined,
      externalControlUpdatedAt: now,
      externalActionFailures: 0,
      externalActionError: undefined,
      externalActionAlertedAt: undefined,
      status: recoveredResume ? "running" : mission.status,
      phase: recoveredResume ? "building" : mission.phase,
      pausedPhase: recoveredResume ? undefined : mission.pausedPhase,
      failureReason: mission.externalActionAlertedAt ? undefined : mission.failureReason,
      updatedAt: now,
    });
    if (mission.externalActionAlertedAt) await resolveGoalAttention(ctx, args.id);
    return true;
  },
});

