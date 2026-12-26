import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireDispatcher } from "../controlAuth";
import { goalBranch, GOAL_AUTOMATIC_ATTEMPT_LIMITS, plannerTask, type GoalRoute } from "../../src/lib/goal-mode";
import { insertMissionWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import { projectSourceAdmissionValidator, validProjectAdmissions } from "../sourceAdmission";
import { selectCodexWorkPolicy, type CodexWorkSelection } from "../../src/lib/codex-work-router";
import { insertGoalJob, recordMissionEvent } from "./terminal.impl";

/**
 * Goal planning is substantial architecture work, so Terra/ultra is the
 * normal quality default. The shared router may use Sol/max only for an
 * explicitly requested maximum or a genuinely critical security/privacy
 * production outcome.
 */
function selectGoalPlannerPolicy(goal: string, route: GoalRoute, risk: unknown): CodexWorkSelection {
  return selectCodexWorkPolicy({
    task: goal,
    role: "goal-planner",
    repo: route.primaryRepo,
    readonly: true,
    risk: String(risk ?? "high"),
    workType: "architecture",
    complexity: "intense",
    uncertainty: "high",
    expectedDuration: "long",
    toolBreadth: "broad",
    productionRisk: String(risk ?? "").toLowerCase() === "critical" ? "critical" : undefined,
  });
}

export const createV2 = mutation({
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
    projectAdmission: projectSourceAdmissionValidator,
    authTokenHash: v.optional(v.string()),
    dispatchToken: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireDispatcher(ctx, args);
    const now = Date.now();
    const goal = args.goal.trim().slice(0, 500);
    if (goal.length < 12) throw new Error("Goal Mode needs a concrete outcome");
    const maxBuildSessions = Math.max(2, Math.min(8, Math.floor(args.maxBuildSessions ?? 6)));
    const maxRevisionWaves = Math.max(1, Math.min(4, Math.floor(args.maxRevisionWaves ?? 2)));
    const criteria = (args.acceptanceCriteria ?? []).map((item) => item.trim().slice(0, 500)).filter(Boolean).slice(0, 10);
    const primaryRepo = args.primaryRepo === undefined ? undefined : canonicalizeRepository(args.primaryRepo, { allowShortName: true }) ?? undefined;
    if (args.primaryRepo !== undefined && !primaryRepo) {
      throw new Error("Goal repository must be an owner/repo slug or credential-free https://github.com/owner/repo(.git) URL");
    }
    const route: GoalRoute = {
      kind: args.route as GoalRoute["kind"],
      primaryRepo,
      reason: args.routeReason.slice(0, 1000),
      infrastructureContext: args.infrastructureContext.slice(0, 4000),
    };
    const plannerPolicy = selectGoalPlannerPolicy(goal, route, args.risk ?? "high");
    if (!await validProjectAdmissions([args.projectAdmission], { requireFresh: true })
      || args.projectAdmission.repository !== primaryRepo) {
      throw new Error("Goal Mode requires one fresh canonical project source admission");
    }
    const missionId = await insertMissionWithRuntime(ctx, {
      goal,
      admissionProtocolVersion: 2,
      mode: "goal",
      status: "running",
      agentCount: 1,
      originThreadId: args.originThreadId,
      managerAgentId: "jarvis",
      priority: Math.max(0, Math.min(100, args.priority ?? 95)),
      risk: args.risk ?? "high",
      phase: "planning",
      percent: 3,
      acceptanceCriteria: criteria,
      route: route.kind,
      routeReason: route.reason,
      primaryRepo: route.primaryRepo,
      projectAdmissions: [args.projectAdmission],
      canonicalProjectId: args.projectAdmission.canonicalProjectId,
      sourceProvider: args.projectAdmission.sourceProvider,
      sourceBranch: args.projectAdmission.sourceBranch,
      sourceRef: args.projectAdmission.sourceRef,
      sourceHeadSha: args.projectAdmission.sourceHeadSha,
      sourceObservedAt: args.projectAdmission.sourceObservedAt,
      sourceAdmissionDigest: args.projectAdmission.sourceAdmissionDigest,
      infrastructureContext: route.infrastructureContext,
      revisionWave: 0,
      maxRevisionWaves,
      maxBuildSessions,
      advanceAttempt: 0,
      createdAt: now,
      updatedAt: now,
    });
    const plannerJobId = await insertGoalJob(ctx, {
      task: plannerTask(goal, route, criteria, maxBuildSessions),
      missionId: String(missionId),
      label: "JARVIS · goal architecture",
      repo: route.primaryRepo,
      readonly: true,
      model: plannerPolicy.model,
      reasoningEffort: plannerPolicy.reasoningEffort,
      mcp: ["context7"],
      originThreadId: args.originThreadId,
      agentId: "jarvis",
      risk: "low",
      priority: 100,
      acceptanceCriteria: [
        "Inspect the current ownership boundary and reusable infrastructure",
        `Return a valid 2-${maxBuildSessions} session GOAL_PLAN_JSON contract`,
        "Keep consequential actions explicitly gated",
      ],
      modelReason: `Goal Mode's architecture pass is adaptively quality-routed; ${plannerPolicy.modelReason}`.slice(0, 300),
      maxAttempts: GOAL_AUTOMATIC_ATTEMPT_LIMITS.planning,
      goalStage: "planning",
      goalWorkstreamId: "goal-plan",
      goalWave: 0,
    });
    const mission = await ctx.db.get(missionId);
    if (mission) await patchMissionWithRuntime(ctx, mission, {
      planningJobId: String(plannerJobId),
      integrationBranch: route.primaryRepo ? goalBranch(goal, String(missionId)) : undefined,
      integrationGeneration: 0,
    });
    await recordMissionEvent(ctx, String(missionId), "goal_started", `Goal Mode started with ${plannerPolicy.model}/${plannerPolicy.reasoningEffort} planning`, "planning", 3, {
      route: route.kind,
      primaryRepo: route.primaryRepo,
      maxBuildSessions,
      maxRevisionWaves,
      model: plannerPolicy.model,
      reasoningEffort: plannerPolicy.reasoningEffort,
    });
    return { missionId, plannerJobId, route: route.kind };
  },
});

