import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { GOAL_AUTOMATIC_ATTEMPT_LIMITS, selectGoalWorkstreamPolicy, type GoalPlan } from "../../src/lib/goal-mode";
import { patchMissionWithRuntime } from "../controlPlane";
import { validateWorkDag } from "../../src/lib/workspace-protocol";
import { canonicalGoalPlan, GOAL_DAG_MAX_NODES, goalDagEdgeId, topologicalGoalWorkstreams } from "../../src/lib/goal-dag";
import { admissionForRepository, validProjectAdmissions } from "../sourceAdmission";
import type { ProjectSourceAdmission } from "../../src/lib/source-admission";
import { GOAL_MATERIALIZATION_BATCH, planRepositories } from "./record-plan-v2.impl";
import { insertGoalJob, recordMissionEvent, resolveGoalAttention } from "./terminal.impl";

export const materializePlanBatch = mutation({
  args: { id: v.id("missions"), planDigest: v.string(), workerToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission: any = await ctx.db.get(args.id);
    if (!mission || mission.admissionProtocolVersion !== 2 || mission.mode !== "goal" || mission.planDigest !== args.planDigest
      || Number(mission.planGeneration ?? 0) !== 1 || !mission.plan) {
      return { advanced: false, stale: true };
    }
    if (mission.materializationStatus === "complete") {
      return { advanced: true, complete: true, replay: true, jobs: Number(mission.planNodeCount ?? 0) };
    }
    if (mission.phase !== "materializing" || !["pending", "running"].includes(String(mission.materializationStatus))) {
      return { advanced: false, stale: true };
    }
    const plan = canonicalGoalPlan(mission.plan as GoalPlan, Number(mission.maxBuildSessions ?? GOAL_DAG_MAX_NODES));
    validateWorkDag(plan.workstreams, Math.min(GOAL_DAG_MAX_NODES, Number(mission.maxBuildSessions ?? GOAL_DAG_MAX_NODES)));
    const admissions = mission.projectAdmissions as ProjectSourceAdmission[] | undefined;
    if (!admissions || !await validProjectAdmissions(admissions)) throw new Error("Stored GoalPlan project admission is invalid");
    const { repositoryByNode, writableRepositories } = planRepositories(mission, plan, admissions);
    const ordered = topologicalGoalWorkstreams(plan.workstreams);
    const cursor = Math.max(0, Math.min(ordered.length, Number(mission.materializationCursor ?? 0)));
    const existingNodes = await ctx.db.query("goalPlanNodes")
      .withIndex("by_parent_generation", (q: any) => q.eq("parentMissionId", mission._id).eq("planGeneration", 1))
      .take(GOAL_DAG_MAX_NODES + 1);
    if (existingNodes.length !== cursor) throw new Error("GoalPlan materialization cursor lost its immutable node ledger");
    const jobByNode = new Map(existingNodes.map((node: any) => [String(node.nodeId), String(node.jobId)]));
    const childMissions = await Promise.all((mission.splitChildMissionIds ?? []).map((id: any) => ctx.db.get(id)));
    if (childMissions.some((child) => !child || child.parentMissionId !== mission._id || child.planDigest !== mission.planDigest)) {
      throw new Error("GoalPlan project child ledger is incomplete");
    }
    const now = Date.now();
    let waitingApprovals = Number(mission.materializationWaitingApprovals ?? 0);
    const batch = ordered.slice(cursor, cursor + GOAL_MATERIALIZATION_BATCH);
    for (const stream of batch) {
      const repository = repositoryByNode.get(stream.id);
      const child: any = childMissions.length
        ? childMissions.find((candidate: any) => candidate.primaryRepo === repository
          && (repository !== undefined || candidate.splitChildKind === "evidence"))
        : mission;
      if (!child) throw new Error(`Goal workstream ${stream.id} lost its immutable project child`);
      const projectAdmission = admissionForRepository(child.projectAdmissions ?? admissions, repository);
      if (!projectAdmission) throw new Error(`Goal workstream ${stream.id} lost its stored source admission`);
      const dependencies = stream.dependsOn.map((dependency) => jobByNode.get(dependency)).filter((id): id is string => Boolean(id));
      if (dependencies.length !== stream.dependsOn.length) throw new Error(`Goal plan workstream ${stream.id} lost an executable dependency`);
      const split = child._id !== mission._id;
      const task = split ? [
        stream.task, `Original Goal Mode outcome: ${mission.goal}`,
        `Immutable parent plan: ${mission.planDigest} generation 1; node ${stream.id}.`,
        "Repository inspection may enrich context but cannot change this node id, scope, dependencies, acceptance criteria, or consequence policy.",
      ].join("\n\n") : [
        stream.task, `Goal Mode outcome: ${mission.goal}`,
        `Reuse/ownership boundary: ${mission.infrastructureContext ?? "Inspect the current project boundary before editing."}`,
        `This is adaptive implementation session ${cursor + jobByNode.size + 1} of ${ordered.length}. Preserve completed branch work, stay inside this workstream, and leave a compact evidence-rich checkpoint for the final deep validator.`,
      ].join("\n\n");
      const selectedPolicy = selectGoalWorkstreamPolicy({ ...stream, repo: repository });
      const id = await insertGoalJob(ctx, {
        task, policyTask: stream.task, missionId: String(child._id), label: stream.label,
        repo: repository, readonly: stream.readonly,
        model: selectedPolicy.model, reasoningEffort: selectedPolicy.reasoningEffort, mcp: stream.mcp,
        originThreadId: mission.originThreadId, agentId: stream.agentId,
        risk: stream.readonly ? "low" : "high", priority: 92,
        acceptanceCriteria: stream.acceptanceCriteria,
        modelReason: `${split
          ? "Goal Mode executes the accepted parent DAG node without child replanning"
          : "Goal Mode deterministically routes each accepted DAG node for quality per token"}; ${selectedPolicy.modelReason}`.slice(0, 300),
        dependsOn: dependencies, integrationBranch: repository && !stream.readonly ? child.integrationBranch : undefined,
        maxAttempts: GOAL_AUTOMATIC_ATTEMPT_LIMITS.building,
        goalStage: "building", goalWorkstreamId: stream.id, goalWave: 0,
        planParentMissionId: mission._id, planDigest: mission.planDigest, planGeneration: 1, planNodeId: stream.id,
        dispatchReady: dependencies.length === 0,
      });
      const row: any = await ctx.db.get(id);
      if (row?.status === "awaiting_approval") waitingApprovals += 1;
      jobByNode.set(stream.id, String(id));
      await ctx.db.insert("goalPlanNodes", {
        parentMissionId: mission._id, planDigest: mission.planDigest, planGeneration: 1, nodeId: stream.id,
        childMissionId: child._id, jobId: id, label: stream.label, agentId: stream.agentId,
        repository, readonly: stream.readonly, dependencyCount: stream.dependsOn.length,
        weight: Math.max(1, stream.acceptanceCriteria.length), createdAt: now,
      });
      for (const dependency of stream.dependsOn) {
        await ctx.db.insert("goalPlanEdges", {
          parentMissionId: mission._id, planDigest: mission.planDigest, planGeneration: 1,
          edgeId: goalDagEdgeId(dependency, stream.id), sourceNodeId: dependency, targetNodeId: stream.id,
          sourceJobId: ctx.db.normalizeId("jobs", jobByNode.get(dependency)!)!, targetJobId: id, createdAt: now,
        });
      }
    }
    const nextCursor = cursor + batch.length;
    const complete = nextCursor === ordered.length;
    if (!complete) {
      await patchMissionWithRuntime(ctx, mission, {
        materializationStatus: "running", materializationCursor: nextCursor,
        materializationWaitingApprovals: waitingApprovals, percent: Math.max(8, Math.floor(8 + (nextCursor / ordered.length) * 3)),
        updatedAt: now,
      });
      return { advanced: true, complete: false, jobs: nextCursor, totalJobs: ordered.length, waitingApprovals };
    }
    for (const child of childMissions as any[]) {
      await patchMissionWithRuntime(ctx, child, {
        phase: "building", percent: 12, materializationStatus: "complete",
        materializationCursor: Number(child.planNodeCount ?? 0), materializationCompletedAt: now, updatedAt: now,
      });
    }
    const splitRequired = childMissions.length > 0;
    await patchMissionWithRuntime(ctx, mission, {
      status: splitRequired ? "split" : "running", phase: splitRequired ? "split" : "building", percent: 12,
      materializationStatus: "complete", materializationCursor: nextCursor,
      materializationWaitingApprovals: waitingApprovals, materializationCompletedAt: now,
      summary: splitRequired
        ? `${ordered.length} immutable DAG nodes projected into ${childMissions.length} bounded children`
        : mission.summary,
      agentCount: splitRequired ? mission.agentCount : 1 + ordered.length, updatedAt: now,
    });
    await resolveGoalAttention(ctx, mission._id);
    await recordMissionEvent(ctx, String(mission._id), splitRequired ? "goal_split" : "goal_plan_ready",
      splitRequired
        ? `Accepted plan ${mission.planDigest.slice(0, 12)} projected without replanning`
        : `Sol plan accepted; ${ordered.length} adaptively routed sessions queued`,
      splitRequired ? "split" : "building", 12, {
        planDigest: mission.planDigest, planGeneration: 1, nodeCount: ordered.length,
        edgeCount: plan.workstreams.reduce((sum, stream) => sum + stream.dependsOn.length, 0),
        repositories: [...writableRepositories].sort(), childMissionIds: childMissions.map((child: any) => String(child._id)),
        waitingApprovals, integrationBranch: mission.integrationBranch,
      });
    return {
      advanced: true, complete: true, materializing: false, splitRequired,
      code: splitRequired ? "WRITABLE_REPOSITORY_SPLIT_REQUIRED" : undefined,
      repositories: [...writableRepositories].sort(), parentMissionId: String(mission._id),
      childMissionIds: childMissions.map((child: any) => String(child._id)),
      planDigest: mission.planDigest, planGeneration: 1, jobs: nextCursor, waitingApprovals,
    };
  },
});

