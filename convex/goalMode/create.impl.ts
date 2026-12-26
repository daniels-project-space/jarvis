import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireDispatcher } from "../controlAuth";
import { insertMissionWithRuntime } from "../controlPlane";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import { recordMissionEvent } from "./terminal.impl";

export const create = mutation({
  args: {
    goal: v.string(),
    route: v.string(),
    routeReason: v.string(),
    primaryRepo: v.optional(v.string()),
    infrastructureContext: v.string(),
    originThreadId: v.optional(v.string()),
    priority: v.optional(v.number()),
    risk: v.optional(v.string()),
    acceptanceCriteria: v.optional(v.array(v.string())),
    maxBuildSessions: v.optional(v.number()),
    maxRevisionWaves: v.optional(v.number()),
    authTokenHash: v.optional(v.string()),
    dispatchToken: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireDispatcher(ctx, args);
    const now = Date.now();
    const goal = args.goal.trim().slice(0, 500);
    if (goal.length < 12) throw new Error("Goal Mode needs a concrete outcome");
    const primaryRepo = args.primaryRepo === undefined
      ? undefined
      : canonicalizeRepository(args.primaryRepo, { allowShortName: true }) ?? undefined;
    if (args.primaryRepo !== undefined && !primaryRepo) {
      throw new Error("Goal repository must be an owner/repo slug or credential-free https://github.com/owner/repo(.git) URL");
    }
    const missionId = await insertMissionWithRuntime(ctx, {
      goal,
      mode: "goal",
      status: "needs_input",
      agentCount: 0,
      originThreadId: args.originThreadId,
      managerAgentId: "jarvis",
      priority: Math.max(0, Math.min(100, args.priority ?? 95)),
      risk: args.risk ?? "high",
      phase: "protocol_hold",
      percent: 0,
      acceptanceCriteria: (args.acceptanceCriteria ?? []).map((item) => item.trim().slice(0, 500)).filter(Boolean).slice(0, 10),
      route: args.route.slice(0, 80),
      routeReason: args.routeReason.slice(0, 1000),
      primaryRepo,
      infrastructureContext: args.infrastructureContext.slice(0, 4000),
      revisionWave: 0,
      maxRevisionWaves: Math.max(1, Math.min(4, Math.floor(args.maxRevisionWaves ?? 2))),
      maxBuildSessions: Math.max(2, Math.min(8, Math.floor(args.maxBuildSessions ?? 6))),
      admissionProtocolVersion: 1,
      protocolHoldReason: "protocol_v1_admission_held",
      failureReason: "Legacy Goal Mode admission is durably held until the v2 source-authority rollout is active",
      advanceAttempt: 0,
      createdAt: now,
      updatedAt: now,
    });
    await recordMissionEvent(ctx, String(missionId), "protocol_hold",
      "Legacy Goal Mode request held before planner dispatch", "protocol_hold", 0,
      { reason: "protocol_v1_admission_held", primaryRepo });
    return {
      missionId,
      plannerJobId: null,
      route: args.route,
      held: true,
      reason: "protocol_v1_admission_held",
    };
  },
});

