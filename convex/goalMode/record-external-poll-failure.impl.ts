import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { recordMissionEvent, upsertGoalAttention } from "./terminal.impl";

export const recordExternalPollFailure = mutation({
  args: {
    id: v.id("missions"),
    error: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (!mission || mission.mode !== "goal" || !mission.externalRunId || !["building", "factory approval", "blocked"].includes(mission.phase ?? "")) {
      return { recorded: false, blocked: false };
    }
    const failures = Number(mission.externalPollFailures ?? 0) + 1;
    const now = Date.now();
    const detail = `App Factory run ${mission.externalRunId} could not be read after ${failures} consecutive checks: ${args.error.slice(0, 800)}`;
    if (failures < 12) {
      await patchMissionWithRuntime(ctx, mission, {
        externalPollFailures: failures,
        externalPollError: args.error.slice(0, 1000),
        updatedAt: now,
      });
      return { recorded: true, blocked: false, failures };
    }
    const firstAlert = !mission.externalPollAlertedAt;
    await patchMissionWithRuntime(ctx, mission, {
      status: "needs_input",
      phase: "blocked",
      pausedPhase: "building",
      externalPollFailures: failures,
      externalPollError: args.error.slice(0, 1000),
      externalPollAlertedAt: mission.externalPollAlertedAt ?? now,
      failureReason: detail.slice(0, 2000),
      updatedAt: now,
    });
    if (firstAlert) {
      await upsertGoalAttention(ctx, mission, detail);
      await recordMissionEvent(ctx, String(args.id), "goal_external_blocked", detail, "blocked", mission.percent, { failures });
    }
    return { recorded: true, blocked: true, failures };
  },
});

