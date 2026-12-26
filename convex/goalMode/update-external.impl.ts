import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { enqueueValidator, resolveGoalAttention, upsertGoalAttention } from "./terminal.impl";

export const updateExternal = mutation({
  args: {
    id: v.id("missions"),
    status: v.string(),
    stage: v.string(),
    stageState: v.optional(v.string()),
    detail: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (!mission || mission.mode !== "goal" || !mission.externalRunId || ["done", "cancelled"].includes(mission.status)) return false;
    if (!["building", "factory approval", "blocked"].includes(mission.phase ?? "")) return false;
    const now = Date.now();
    const stageOrder = ["inception", "roadmap", "design", "build", "validate", "review", "approval", "package"];
    const progress = 12 + Math.max(0, stageOrder.indexOf(args.stage)) * 8;
    const waiting = args.status === "waiting_approval" || args.status === "paused" || args.stage === "approval" || args.stageState === "waiting";
    const failed = args.status === "failed" || args.stageState === "failed";
    const pollStateClean = Number(mission.externalPollFailures ?? 0) === 0 &&
      !mission.externalPollError && !mission.externalPollAlertedAt;
    if (waiting) {
      const detail = args.detail || `App Factory reached ${args.stage} and is waiting for Daniel's review.`;
      if (
        mission.status === "needs_input" &&
        mission.phase === "factory approval" &&
        mission.externalStatus === args.status &&
        mission.externalStage === args.stage &&
        mission.failureReason === detail.slice(0, 2000) &&
        pollStateClean
      ) return { updated: false, wake: false };
      await patchMissionWithRuntime(ctx, mission, {
        status: "needs_input",
        phase: "factory approval",
        percent: Math.max(68, progress),
        externalStatus: args.status,
        externalStage: args.stage,
        externalUpdatedAt: now,
        externalPollFailures: 0,
        externalPollError: undefined,
        externalPollAlertedAt: undefined,
        failureReason: detail.slice(0, 2000),
        updatedAt: now,
      });
      await upsertGoalAttention(ctx, mission, `${detail} Open App Factory to review; Jarvis will resume monitoring after the gate is decided.`);
      return { updated: true, wake: false };
    }
    if (failed) {
      const detail = args.detail || `App Factory failed during ${args.stage}.`;
      if (
        mission.status === "needs_input" &&
        mission.phase === "blocked" &&
        mission.externalStatus === args.status &&
        mission.externalStage === args.stage &&
        mission.failureReason === detail.slice(0, 2000) &&
        pollStateClean
      ) return { updated: false, wake: false };
      await patchMissionWithRuntime(ctx, mission, {
        status: "needs_input",
        phase: "blocked",
        externalStatus: args.status,
        externalStage: args.stage,
        externalUpdatedAt: now,
        externalPollFailures: 0,
        externalPollError: undefined,
        externalPollAlertedAt: undefined,
        failureReason: detail.slice(0, 2000),
        pausedPhase: "building",
        updatedAt: now,
      });
      await upsertGoalAttention(ctx, mission, detail);
      return { updated: true, wake: false };
    }
    if (args.status === "shipped") {
      const jobs = await ctx.db
        .query("jobs")
        .withIndex("by_mission", (q: any) => q.eq("missionId", String(args.id)))
        .take(100);
      await patchMissionWithRuntime(ctx, mission, {
        status: "running",
        externalStatus: args.status,
        externalStage: args.stage,
        externalUpdatedAt: now,
        externalPollFailures: 0,
        externalPollError: undefined,
        externalPollAlertedAt: undefined,
        failureReason: undefined,
        updatedAt: now,
      });
      const refreshed = await ctx.db.get(args.id);
      if (refreshed?.phase !== "validating") await enqueueValidator(ctx, refreshed, jobs);
      await resolveGoalAttention(ctx, args.id);
      return { updated: true, wake: true };
    }
    if (
      mission.status === "running" &&
      mission.phase === "building" &&
      mission.externalStatus === args.status &&
      mission.externalStage === args.stage &&
      !mission.failureReason &&
      pollStateClean
    ) return { updated: false, wake: false };
    await patchMissionWithRuntime(ctx, mission, {
      status: "running",
      phase: "building",
      percent: Math.max(Number(mission.percent ?? 0), Math.min(76, progress)),
      externalStatus: args.status,
      externalStage: args.stage,
      externalUpdatedAt: now,
      externalPollFailures: 0,
      externalPollError: undefined,
      externalPollAlertedAt: undefined,
      failureReason: undefined,
      pausedPhase: undefined,
      updatedAt: now,
    });
    await resolveGoalAttention(ctx, args.id);
    return { updated: true, wake: false };
  },
});

