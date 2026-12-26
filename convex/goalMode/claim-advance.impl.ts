import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { GOAL_AUTOMATIC_ATTEMPT_LIMITS, summarizeGoalPhase, type GoalRefinement, type GoalValidation } from "../../src/lib/goal-mode";
import { patchMissionWithRuntime } from "../controlPlane";
import type { ProjectSourceAdmission } from "../../src/lib/source-admission";
import { ADVANCE_LEASE_MS, activeStageJobs, hasTerminalReviewedOutcomes, rollupSplitParent } from "./latest-coordinator-receipt.impl";
import { TERMINAL, enqueueValidator, insertGoalJob, missionBranch, ownsAdvanceLease, recordMissionEvent, resolveGoalAttention } from "./terminal.impl";
import { recoverGoalPhaseLeaves } from "./recover-goal-phase-leaves.impl";
import { blockGoalForPhaseFailure } from "./validator-audit-snapshot.impl";

export const claimAdvance = mutation({
  args: {
    // Trigger supplies a run-scoped owner/token. They are optional only to
    // preserve recovery of pre-fence rows during a rolling deployment.
    advanceLeaseOwner: v.optional(v.string()),
    advanceLeaseToken: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const now = Date.now();
    const splitParents = await ctx.db.query("missions").withIndex("by_status", (q: any) => q.eq("status", "split")).take(100);
    for (const parent of splitParents) {
      if (await rollupSplitParent(ctx, parent)) return { kind: "split_rollup", missionId: parent._id };
    }
    const running = await ctx.db
      .query("missionRuntime")
      .withIndex("by_status", (q: any) => q.eq("status", "running"))
      .order("asc")
      .take(100);
    for (const activity of running) {
      if (activity.mode !== "goal") continue;
      // External factories own their build loop, but their completed Sol
      // validator still returns through this same durable contract parser.
      if (activity.externalRunId && activity.phase !== "validating") continue;
      if (activity.phase === "materializing") {
        const mission: any = await ctx.db.get(activity.missionId);
        if (!mission || mission.parentMissionId || mission.admissionProtocolVersion !== 2
          || mission.status !== "running" || mission.phase !== "materializing" || !mission.planDigest) continue;
        return {
          kind: "materialize",
          missionId: mission._id,
          planDigest: mission.planDigest,
          cursor: Number(mission.materializationCursor ?? 0),
          totalJobs: Number(mission.planNodeCount ?? 0),
        };
      }
      const projectedJobs = await ctx.db
        .query("jobRuntime")
        .withIndex("by_mission", (q: any) => q.eq("missionId", String(activity.missionId)))
        .take(100);
      if (activity.phase === "planning") {
        const plannerActivity = projectedJobs.find((job: any) =>
          String(job.jobId) === activity.planningJobId || job.goalStage === "planning",
        );
        if (!plannerActivity || !TERMINAL.has(plannerActivity.status) || (activity.advanceLeaseUntil ?? 0) > now) continue;
        const [mission, planner] = await Promise.all([
          ctx.db.get(activity.missionId),
          ctx.db.get(plannerActivity.jobId),
        ]);
        if (!mission || mission.status !== "running" || mission.phase !== "planning" || !planner || !TERMINAL.has(planner.status)) continue;
        if (planner.status !== "done") {
          if (await recoverGoalPhaseLeaves(ctx, mission, [planner], "planning")) {
            return { kind: "advanced", missionId: mission._id, phase: "planning_recovered" };
          }
          await blockGoalForPhaseFailure(ctx, mission, [planner], "planning");
          continue;
        }
        if ((mission.advanceLeaseUntil ?? 0) > now) continue;
        const advanceAttempt = Number(mission.advanceAttempt ?? 0) + 1;
        const advanceLeaseVersion = Number(mission.advanceLeaseVersion ?? 0) + 1;
        await patchMissionWithRuntime(ctx, mission, {
          advanceAttempt,
          advanceLeaseOwner: args.advanceLeaseOwner?.slice(0, 160),
          advanceLeaseToken: args.advanceLeaseToken?.slice(0, 240),
          advanceLeaseVersion,
          advanceLeaseHeartbeatAt: now,
          advanceLeaseUntil: now + ADVANCE_LEASE_MS,
          updatedAt: now,
        });
        return {
          kind: "plan",
          missionId: mission._id,
          jobId: planner._id,
          result: String(planner.result ?? ""),
          route: mission.route,
          routeReason: mission.routeReason,
          primaryRepo: mission.primaryRepo,
          infrastructureContext: mission.infrastructureContext,
          expectedAdvanceAttempt: advanceAttempt,
          advanceLeaseOwner: args.advanceLeaseOwner,
          advanceLeaseToken: args.advanceLeaseToken,
          advanceLeaseVersion,
          maxBuildSessions: mission.maxBuildSessions ?? 6,
          admissionProtocolVersion: mission.admissionProtocolVersion,
          admittedProjectScopes: (mission.projectAdmissions ?? []).map((admission: ProjectSourceAdmission) =>
            admission.repository ?? "evidence"),
        };
      }
      if (activity.phase === "building" || activity.phase === "refining") {
        const projectedPhaseJobs = activeStageJobs(projectedJobs, activity);
        const phaseState = summarizeGoalPhase(projectedPhaseJobs);
        if (phaseState.state !== "blocked" && phaseState.state !== "complete") continue;
        const mission = await ctx.db.get(activity.missionId);
        if (!mission || mission.status !== "running" || mission.phase !== activity.phase) continue;
        const jobs = await ctx.db
          .query("jobs")
          .withIndex("by_mission", (q: any) => q.eq("missionId", String(mission._id)))
          .take(100);
        const phaseJobs = activeStageJobs(jobs, mission);
        const authoritativeState = summarizeGoalPhase(phaseJobs);
        if (authoritativeState.state === "blocked") {
          if (await recoverGoalPhaseLeaves(ctx, mission, phaseJobs, mission.phase)) {
            return { kind: "advanced", missionId: mission._id, phase: `${mission.phase}_recovered` };
          }
          await blockGoalForPhaseFailure(ctx, mission, phaseJobs, mission.phase);
          return { kind: "advanced", missionId: mission._id, phase: "blocked" };
        }
        if (authoritativeState.state !== "complete") continue;
        // Completion text is not authority. The validator is pinned only
        // after every leaf has a reviewed terminal result and every writable
        // receipt has an exact terminal integration observation.
        if (!await hasTerminalReviewedOutcomes(ctx, phaseJobs)) continue;
        await enqueueValidator(ctx, mission, jobs);
        return { kind: "advanced", missionId: mission._id, phase: "validating" };
      }
      if (activity.phase === "validating") {
        const validatorActivity = projectedJobs.find((job: any) =>
          String(job.jobId) === activity.validatorJobId ||
          (job.goalStage === "validating" && Number(job.goalWave ?? 0) === Number(activity.revisionWave ?? 0)),
        );
        if (!validatorActivity || !TERMINAL.has(validatorActivity.status) || (activity.advanceLeaseUntil ?? 0) > now) continue;
        const [mission, validator] = await Promise.all([
          ctx.db.get(activity.missionId),
          ctx.db.get(validatorActivity.jobId),
        ]);
        if (!mission || mission.status !== "running" || mission.phase !== "validating" || !validator || !TERMINAL.has(validator.status)) continue;
        if (validator.status !== "done") {
          if (await recoverGoalPhaseLeaves(ctx, mission, [validator], "validating")) {
            return { kind: "advanced", missionId: mission._id, phase: "validation_recovered" };
          }
          await blockGoalForPhaseFailure(ctx, mission, [validator], "validating");
          continue;
        }
        if ((mission.advanceLeaseUntil ?? 0) > now) continue;
        const advanceAttempt = Number(mission.advanceAttempt ?? 0) + 1;
        const advanceLeaseVersion = Number(mission.advanceLeaseVersion ?? 0) + 1;
        await patchMissionWithRuntime(ctx, mission, {
          advanceAttempt,
          advanceLeaseOwner: args.advanceLeaseOwner?.slice(0, 160),
          advanceLeaseToken: args.advanceLeaseToken?.slice(0, 240),
          advanceLeaseVersion,
          advanceLeaseHeartbeatAt: now,
          advanceLeaseUntil: now + ADVANCE_LEASE_MS,
          updatedAt: now,
        });
        return {
          kind: "validation",
          missionId: mission._id,
          jobId: validator._id,
          result: String(validator.result ?? ""),
          expectedAdvanceAttempt: advanceAttempt,
          advanceLeaseOwner: args.advanceLeaseOwner,
          advanceLeaseToken: args.advanceLeaseToken,
          advanceLeaseVersion,
          externalKind: mission.externalKind,
          externalRunId: mission.externalRunId,
          revisionWave: Number(mission.revisionWave ?? 0),
          maxRevisionWaves: Number(mission.maxRevisionWaves ?? 2),
        };
      }
    }
    return null;
  },
});

// Renewal deliberately accepts no model output. A long parse, provider poll,
// or idempotent external create therefore keeps the exact claim alive even
// while it has nothing new to report. Late writers are fenced by the version.
export const renewAdvance = mutation({
  args: {
    id: v.id("missions"),
    expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.string(),
    advanceLeaseToken: v.string(),
    advanceLeaseVersion: v.number(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    const now = Date.now();
    if (!mission || mission.mode !== "goal" || Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt || !ownsAdvanceLease(mission, args, now)) {
      return false;
    }
    await patchMissionWithRuntime(ctx, mission, {
      advanceLeaseUntil: now + ADVANCE_LEASE_MS,
      advanceLeaseHeartbeatAt: now,
      updatedAt: now,
    });
    return true;
  },
});

export async function enqueueRefinements(ctx: any, mission: any, refinements: GoalRefinement[], wave: number) {
  const integrationBranch = mission.integrationBranch || mission.sharedBranch || missionBranch(mission, mission.primaryRepo);
  const ids: string[] = [];
  for (const refinement of refinements.slice(0, 3)) {
    const id = await insertGoalJob(ctx, {
      task: [
        refinement.task,
        `Goal Mode outcome: ${mission.goal}`,
        `Final validator gap from wave ${wave - 1}: close only this gap on your isolated worker branch, run the relevant checks, and report exact evidence for controller integration and the next Sol validation.`,
      ].join("\n\n"),
      policyTask: refinement.task,
      missionId: String(mission._id),
      label: refinement.label,
      repo: mission.primaryRepo,
      readonly: false,
      model: "terra",
      reasoningEffort: "high",
      mcp: ["context7"],
      originThreadId: mission.originThreadId,
      agentId: "paul",
      risk: "high",
      priority: 96,
      acceptanceCriteria: refinement.acceptanceCriteria,
      modelReason: "Goal Mode uses a bounded Terra/high repair wave before another Sol validation",
      sourceBranch: integrationBranch,
      integrationBranch,
      maxAttempts: GOAL_AUTOMATIC_ATTEMPT_LIMITS.refining,
      goalStage: "refining",
      goalWorkstreamId: refinement.id,
      goalWave: wave,
    });
    ids.push(String(id));
  }
  return ids;
}

export async function queueExternalRevision(
  ctx: any,
  mission: any,
  validation: GoalValidation,
  wave: number,
  options: { validationHistory?: GoalValidation[]; extendBudget?: boolean; eventType: string },
) {
  if (mission.externalKind !== "app-factory" || !mission.externalRunId) {
    throw new Error("Only an owned App Factory run can accept an external Goal Mode revision");
  }
  const now = Date.now();
  const patch: Record<string, unknown> = {
    status: "running",
    phase: "factory refinement",
    percent: Math.min(94, 84 + wave * 4),
    validation,
    revisionWave: Number(mission.revisionWave ?? 0),
    maxRevisionWaves: options.extendBudget
      ? Math.max(wave, Number(mission.maxRevisionWaves ?? 2) + 1)
      : mission.maxRevisionWaves,
    validatorJobId: undefined,
    pendingRefinements: validation.refinements,
    externalRevisionRequested: "pending",
    externalRevisionWave: wave,
    externalRevisionUpdatedAt: now,
    externalActionFailures: 0,
    externalActionError: undefined,
    externalActionAlertedAt: undefined,
    advanceLeaseUntil: undefined,
    failureReason: undefined,
    pausedPhase: undefined,
    updatedAt: now,
  };
  if (options.validationHistory) patch.validationHistory = options.validationHistory;
  await patchMissionWithRuntime(ctx, mission, patch);
  await resolveGoalAttention(ctx, mission._id);
  await recordMissionEvent(
    ctx,
    String(mission._id),
    options.eventType,
    options.extendBudget
      ? `Daniel approved App Factory repair wave ${wave}; the durable revision outbox is applying it to the same generated app`
      : `Sol validation queued repair wave ${wave} for the same App Factory run`,
    "factory refinement",
    Math.min(94, 84 + wave * 4),
    { wave, gaps: validation.gaps, externalRunId: mission.externalRunId },
  );
}

