import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { recordMissionEvent, upsertGoalAttention } from "./terminal.impl";

export const recordExternalActionFailure = mutation({
  args: {
    id: v.id("missions"),
    action: v.union(v.literal("pause"), v.literal("resume"), v.literal("retry"), v.literal("refine")),
    error: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (!mission || mission.mode !== "goal" || !mission.externalRunId) return { recorded: false, blocked: false };
    const pending = args.action === "refine"
      ? mission.externalRevisionRequested === "pending"
      : mission.externalControlRequested === args.action;
    if (!pending) return { recorded: false, blocked: false };
    const failures = Number(mission.externalActionFailures ?? 0) + 1;
    const now = Date.now();
    const detail = `Jarvis could not ${args.action === "refine" ? "apply the App Factory repair" : `${args.action} the App Factory run`} after ${failures} consecutive attempts: ${args.error.slice(0, 800)}`;
    const firstAlert = failures >= 12 && !mission.externalActionAlertedAt;
    const patch: Record<string, unknown> = {
      externalActionFailures: failures,
      externalActionError: args.error.slice(0, 1000),
      updatedAt: now,
    };
    if (firstAlert) {
      patch.externalActionAlertedAt = now;
      patch.failureReason = detail.slice(0, 2000);
      if (args.action === "refine") {
        patch.status = "needs_input";
        patch.phase = "blocked";
        patch.pausedPhase = "factory refinement";
      } else if ((args.action === "resume" || args.action === "retry") && !["done", "cancelled"].includes(mission.status)) {
        patch.status = "needs_input";
        patch.phase = "blocked";
        patch.pausedPhase = "building";
      }
    }
    await patchMissionWithRuntime(ctx, mission, patch);
    if (firstAlert) {
      await upsertGoalAttention(ctx, mission, detail);
      await recordMissionEvent(ctx, String(args.id), "goal_external_action_blocked", detail, "blocked", mission.percent, {
        action: args.action,
        failures,
      });
    }
    return { recorded: true, blocked: failures >= 12, failures };
  },
});

