import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { goalBranch, type GoalPlan } from "../../src/lib/goal-mode";
import { insertMissionWithRuntime, patchJobWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import { validateWorkDag } from "../../src/lib/workspace-protocol";
import { canonicalGoalPlan, canonicalGoalPlanJson, GOAL_DAG_MAX_NODES } from "../../src/lib/goal-dag";
import { admissionForRepository, validProjectAdmissions } from "../sourceAdmission";
import type { ProjectSourceAdmission } from "../../src/lib/source-admission";
import { missionBranch, ownsAdvanceLease, recordMissionEvent, resolveGoalAttention } from "./terminal.impl";

export const GOAL_MATERIALIZATION_BATCH = 3;

async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function acceptedPlan(value: GoalPlan, maxNodes: number) {
  const canonical = canonicalGoalPlan(value, maxNodes);
  return { plan: canonical, digest: await sha256Hex(canonicalGoalPlanJson(canonical, maxNodes)) };
}

export function planRepositories(mission: any, plan: GoalPlan, admissions: readonly ProjectSourceAdmission[]) {
  const repositoryByNode = new Map<string, string | undefined>();
  const writableRepositories = new Set<string>();
  for (const stream of plan.workstreams) {
    const requested = stream.repo || (!stream.readonly ? mission.primaryRepo || plan.primaryRepo : undefined);
    const repository = requested ? canonicalizeRepository(requested, { allowShortName: true }) ?? undefined : undefined;
    if (!stream.readonly && !repository) throw new Error(`Writable goal workstream ${stream.id} requires one canonical repository`);
    if (!admissionForRepository(admissions, repository)) {
      throw new Error(`Goal plan workstream ${stream.id} has no admitted canonical project source`);
    }
    repositoryByNode.set(stream.id, repository);
    if (!stream.readonly && repository) writableRepositories.add(repository);
  }
  return { repositoryByNode, writableRepositories };
}

export const recordPlanV2 = mutation({
  args: {
    id: v.id("missions"), expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.optional(v.string()), advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()), plan: v.any(),
    externalRun: v.optional(v.object({ kind: v.string(), id: v.string(), slug: v.optional(v.string()) })),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission: any = await ctx.db.get(args.id);
    const maxNodes = Math.min(GOAL_DAG_MAX_NODES, Number(mission?.maxBuildSessions ?? 6));
    const accepted = mission ? await acceptedPlan(args.plan as GoalPlan, maxNodes) : null;
    if (mission && mission.admissionProtocolVersion !== 2) return { advanced: false, stale: true };
    if (mission?.planDigest) {
      if (!ownsAdvanceLease(mission, args, Date.now(), false)) return { advanced: false, stale: true };
      if (!accepted || mission.planDigest !== accepted.digest) return { advanced: false, stale: true, conflict: true };
      const materializing = mission.materializationStatus !== "complete" && mission.route !== "app_factory";
      return {
        advanced: true, stale: false, replay: true, materializing,
        splitRequired: Array.isArray(mission.splitChildMissionIds) && mission.splitChildMissionIds.length > 0,
        parentMissionId: String(mission._id), planDigest: mission.planDigest,
        planGeneration: mission.planGeneration, jobs: Number(mission.materializationCursor ?? 0),
        totalJobs: Number(mission.planNodeCount ?? 0), childMissionIds: (mission.splitChildMissionIds ?? []).map(String),
      };
    }
    if (!mission || mission.admissionProtocolVersion !== 2 || mission.mode !== "goal" || mission.status !== "running" || mission.phase !== "planning"
      || Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt || !ownsAdvanceLease(mission, args)) {
      return { advanced: false, stale: true };
    }
    const { plan, digest: planDigest } = accepted!;
    const projectAdmissions = (mission.projectAdmissions ?? []) as ProjectSourceAdmission[];
    if (!await validProjectAdmissions(projectAdmissions, { requireFresh: true })) {
      throw new Error("Accepted GoalPlan requires a fresh stored canonical project admission ledger");
    }
    const planGeneration = 1;
    if (!Array.isArray(plan.workstreams) || plan.workstreams.length < 2
      || plan.workstreams.length > Number(mission.maxBuildSessions ?? 6)) {
      throw new Error("Goal plan workstream budget is invalid");
    }
    validateWorkDag(plan.workstreams, maxNodes);
    const { repositoryByNode, writableRepositories } = planRepositories(mission, plan, projectAdmissions);
    const now = Date.now();
    if (mission.planningJobId) {
      const plannerId = ctx.db.normalizeId("jobs", mission.planningJobId);
      const planner: any = plannerId ? await ctx.db.get(plannerId) : null;
      if (planner?.status === "pending" && planner.dispatchReady === true) {
        await patchJobWithRuntime(ctx, planner, { dispatchReady: false, nextRunAt: undefined });
      }
    }
    if (mission.route === "app_factory") {
      if (!args.externalRun?.id) throw new Error("App Factory route requires a live factory run");
      await patchMissionWithRuntime(ctx, mission, {
        plan, planDigest, planGeneration, planNodeCount: 0,
        materializationStatus: "complete", materializationCursor: 0, materializationCompletedAt: now,
        phase: "building", percent: 12, externalKind: args.externalRun.kind,
        externalRunId: args.externalRun.id, externalSlug: args.externalRun.slug,
        externalStatus: "queued", externalStage: "inception", externalUpdatedAt: now,
        advanceLeaseUntil: undefined, updatedAt: now,
      });
      await resolveGoalAttention(ctx, args.id);
      await recordMissionEvent(ctx, String(args.id), "goal_plan_ready", "Sol plan accepted; App Factory now owns the build lifecycle", "building", 12, {
        externalRunId: args.externalRun.id, externalSlug: args.externalRun.slug,
      });
      return { advanced: true, external: true, jobs: 0 };
    }

    const childMissionIds: any[] = [];
    if (writableRepositories.size > 1) {
      const groups = new Map<string, typeof plan.workstreams>();
      for (const stream of plan.workstreams) {
        const repository = repositoryByNode.get(stream.id);
        const key = repository ? `repo:${repository}` : "evidence:read-only";
        groups.set(key, [...(groups.get(key) ?? []), stream]);
      }
      for (const [key, streams] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
        const repository = key.startsWith("repo:") ? key.slice(5) : undefined;
        const writable = streams.some((stream) => !stream.readonly);
        const projectAdmission = admissionForRepository(projectAdmissions, repository);
        if (!projectAdmission) throw new Error(`Goal project ${repository ?? "evidence"} lost its source admission`);
        const childGoal = `${mission.goal} [${repository ? `project scope: ${repository}` : "read-only evidence"}]`;
        const childId = await insertMissionWithRuntime(ctx, {
          goal: childGoal.slice(0, 500), mode: "goal", status: "running", agentCount: streams.length,
          admissionProtocolVersion: 2,
          parentMissionId: mission._id, originThreadId: mission.originThreadId, managerAgentId: "jarvis",
          splitChildKind: writable ? "repository" : "evidence", plan, planDigest, planGeneration,
          planNodeCount: streams.length, materializationStatus: "pending", materializationCursor: 0,
          priority: mission.priority ?? 95, risk: mission.risk ?? "high", phase: "materializing", percent: 8,
          acceptanceCriteria: streams.flatMap((stream) => stream.acceptanceCriteria).slice(0, 10), route: "existing_project",
          routeReason: `Immutable executable projection of parent ${String(mission._id)}`, primaryRepo: repository,
          projectAdmissions: [projectAdmission], canonicalProjectId: projectAdmission.canonicalProjectId,
          sourceProvider: projectAdmission.sourceProvider, sourceBranch: projectAdmission.sourceBranch,
          sourceRef: projectAdmission.sourceRef, sourceHeadSha: projectAdmission.sourceHeadSha,
          sourceObservedAt: projectAdmission.sourceObservedAt, sourceAdmissionDigest: projectAdmission.sourceAdmissionDigest,
          infrastructureContext: `${mission.infrastructureContext ?? ""}\nExecute only parent plan ${planDigest} generation ${planGeneration}; ids, dependencies, scope, acceptance and consequence policy are immutable.`.trim().slice(0, 4_000),
          revisionWave: 0, maxRevisionWaves: mission.maxRevisionWaves ?? 2,
          maxBuildSessions: mission.maxBuildSessions ?? 6, advanceAttempt: 0, createdAt: now, updatedAt: now,
        });
        const integrationBranch = writable && repository ? goalBranch(childGoal, String(childId)) : undefined;
        if (integrationBranch) {
          const child: any = await ctx.db.get(childId);
          if (child) await patchMissionWithRuntime(ctx, child, { integrationBranch, integrationGeneration: 0 });
        }
        childMissionIds.push(childId);
      }
    }
    const integrationBranch = childMissionIds.length
      ? undefined
      : mission.integrationBranch || missionBranch(mission, mission.primaryRepo ?? plan.primaryRepo);
    await patchMissionWithRuntime(ctx, mission, {
      plan, planDigest, planGeneration, planNodeCount: plan.workstreams.length,
      splitChildMissionIds: childMissionIds.length ? childMissionIds : undefined,
      materializationStatus: "pending", materializationCursor: 0, materializationWaitingApprovals: 0,
      phase: "materializing", percent: 8, primaryRepo: mission.primaryRepo ?? plan.primaryRepo,
      sharedBranch: undefined, integrationBranch, integrationGeneration: 0,
      advanceLeaseUntil: undefined, updatedAt: now,
    });
    await recordMissionEvent(ctx, String(args.id), "goal_plan_materializing",
      `Accepted plan ${planDigest.slice(0, 12)}; durable DAG materialization started`, "materializing", 8, {
        planDigest, planGeneration, nodeCount: plan.workstreams.length,
        repositories: [...writableRepositories].sort(), childMissionIds: childMissionIds.map(String),
      });
    return {
      advanced: true, stale: false, materializing: true,
      splitRequired: childMissionIds.length > 0, repositories: [...writableRepositories].sort(),
      parentMissionId: String(args.id), childMissionIds: childMissionIds.map(String),
      planDigest, planGeneration, jobs: 0, totalJobs: plan.workstreams.length, waitingApprovals: 0,
    };
  },
});

