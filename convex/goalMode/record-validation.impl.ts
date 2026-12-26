import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { goalWorkApprovalPolicy } from "../workPolicy";
import { goalJobRunnableForMission, summarizeGoalPhase, type GoalValidation } from "../../src/lib/goal-mode";
import { ensureWorkAttempt, patchJobWithRuntime, patchMissionWithRuntime, runtimeJob } from "../controlPlane";
import { exactTextWorkOrder } from "../../src/lib/work-order";
import { TERMINAL, ownsAdvanceLease, recordMissionEvent, resolveGoalAttention, upsertGoalAttention } from "./terminal.impl";
import { activeStageJobs, rollupSplitParent } from "./latest-coordinator-receipt.impl";
import type { GoalJobInput } from "./latest-coordinator-receipt.impl";
import { enqueueRefinements, queueExternalRevision } from "./claim-advance.impl";

export const recordValidation = mutation({
  args: {
    id: v.id("missions"),
    expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.optional(v.string()),
    advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()),
    validation: v.any(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (
      !mission || mission.mode !== "goal" || mission.status !== "running" || mission.phase !== "validating" ||
      Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt || !ownsAdvanceLease(mission, args)
    ) return { advanced: false, stale: true };
    const validation = args.validation as GoalValidation;
    const now = Date.now();
    const history = [...(mission.validationHistory ?? []), validation].slice(-6);
    if (validation.verdict === "pass") {
      await patchMissionWithRuntime(ctx, mission, {
        status: "done",
        phase: "complete",
        percent: 100,
        validation,
        validationHistory: history,
        summary: validation.summary.slice(0, 4000),
        completedAt: now,
        advanceLeaseUntil: undefined,
        failureReason: undefined,
        updatedAt: now,
      });
      await resolveGoalAttention(ctx, args.id);
      await recordMissionEvent(ctx, String(args.id), "goal_complete", "Sol validation passed the complete outcome", "complete", 100, {
        evidence: validation.evidence,
      });
      if (mission.parentMissionId) await rollupSplitParent(ctx, mission.parentMissionId);
      return { advanced: true, status: "done", summary: validation.summary };
    }
    if (Array.isArray(mission.splitChildMissionIds) && mission.splitChildMissionIds.length) {
      const reason = validation.verdict === "blocked"
        ? validation.blocker || validation.summary
        : `Parent Sol validation did not prove the original accepted plan: ${validation.gaps.join("; ") || validation.summary}`;
      await patchMissionWithRuntime(ctx, mission, {
        status: "needs_input", phase: "needs Daniel", pausedPhase: "validating",
        validation, validationHistory: history, failureReason: reason.slice(0, 2_000),
        advanceLeaseUntil: undefined, updatedAt: now,
      });
      await upsertGoalAttention(ctx, mission, reason);
      await recordMissionEvent(ctx, String(args.id), "goal_parent_validation_failed",
        reason, "needs Daniel", mission.percent, { planDigest: mission.planDigest, planGeneration: mission.planGeneration });
      return { advanced: true, status: "needs_input", reason };
    }
    const nextWave = Number(mission.revisionWave ?? 0) + 1;
    if (validation.verdict === "refine" && nextWave <= Number(mission.maxRevisionWaves ?? 2)) {
      if (mission.externalKind === "app-factory" && mission.externalRunId) {
        await queueExternalRevision(ctx, mission, validation, nextWave, {
          validationHistory: history,
          eventType: "goal_factory_refinement_queued",
        });
        return { advanced: true, status: "external_refining", jobs: 0 };
      }
      const ids = await enqueueRefinements(ctx, mission, validation.refinements, nextWave);
      await patchMissionWithRuntime(ctx, mission, {
        phase: "refining",
        percent: Math.min(94, 84 + nextWave * 4),
        validation,
        validationHistory: history,
        revisionWave: nextWave,
        validatorJobId: undefined,
        agentCount: Number(mission.agentCount ?? 0) + ids.length,
        advanceLeaseUntil: undefined,
        updatedAt: now,
      });
      await recordMissionEvent(ctx, String(args.id), "goal_refinement_queued", `${ids.length} Terra/high refinement session${ids.length === 1 ? "" : "s"} queued`, "refining", 88, {
        wave: nextWave,
        gaps: validation.gaps,
      });
      return { advanced: true, status: "refining", jobs: ids.length };
    }
    const reason = validation.verdict === "blocked"
      ? validation.blocker || validation.summary
      : `The bounded ${mission.maxRevisionWaves ?? 2}-wave refinement budget is exhausted. Remaining gaps: ${validation.gaps.join("; ")}`;
    await patchMissionWithRuntime(ctx, mission, {
      status: "needs_input",
      phase: "needs Daniel",
      pausedPhase: "validating",
      validation,
      validationHistory: history,
      pendingRefinements: validation.refinements,
      failureReason: reason.slice(0, 2000),
      advanceLeaseUntil: undefined,
      updatedAt: now,
    });
    await upsertGoalAttention(ctx, mission, reason);
    await recordMissionEvent(ctx, String(args.id), "goal_needs_input", reason, "needs Daniel", mission.percent);
    if (mission.parentMissionId) await rollupSplitParent(ctx, mission.parentMissionId);
    return { advanced: true, status: "needs_input", reason };
  },
});

// Lightweight Trigger supervision uses this read model to wake the expensive
// Trigger fleet only when a durable goal has a transition to process. Immediate
// job completion still advances inline; this is the crash/restart backstop.
export const coordinationDemand = query({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const now = Date.now();
    const missions = await ctx.db
      .query("missionRuntime")
      .withIndex("by_status", (q: any) => q.eq("status", "running"))
      .order("asc")
      .take(100);
    const reasons: string[] = [];
    for (const mission of missions) {
      if (mission.mode !== "goal") continue;
      if (mission.externalRunId && ["building", "factory approval", "factory refinement", "blocked"].includes(mission.phase ?? "")) continue;
      const jobs = (await ctx.db
        .query("jobRuntime")
        .withIndex("by_mission", (q: any) => q.eq("missionId", String(mission.missionId)))
        .take(100)).map(runtimeJob);
      const completed = new Set(jobs.filter((job: any) => job.status === "done").map((job: any) => String(job._id)));
      const runnable = jobs.find((job: any) => goalJobRunnableForMission(job, mission, completed, now));
      if (runnable) reasons.push(`runnable:${mission.missionId}:${runnable._id}`);
      if (mission.phase === "planning") {
        const planner = jobs.find((job: any) => String(job._id) === mission.planningJobId);
        if (planner && TERMINAL.has(planner.status)) reasons.push(`plan:${mission.missionId}`);
      } else if (mission.phase === "validating") {
        const validator = jobs.find((job: any) => String(job._id) === mission.validatorJobId);
        if (validator && TERMINAL.has(validator.status)) reasons.push(`validation:${mission.missionId}`);
      } else if (mission.phase === "building" || mission.phase === "refining") {
        const state = summarizeGoalPhase(activeStageJobs(jobs, mission)).state;
        if (state === "complete" || state === "blocked") reasons.push(`${mission.phase}:${mission.missionId}`);
      }
      if (reasons.length >= 20) break;
    }
    return { needed: reasons.length > 0, reasons };
  },
});

export async function resetGoalJob(ctx: any, job: any, now: number, force = false, extendAttemptBudget = true) {
  if (!force && !["error", "cancelled", "paused"].includes(job.status)) return false;
  if (job.status === "running") return false;
  if (job.verificationVerdict === "pass" && job.reviewReceiptId && job.integrationAttemptId) {
    const integration: any = await ctx.db.get(job.integrationAttemptId);
    if (!integration || ["integrated", "cancelled", "exhausted", "parked"].includes(integration.status)) return false;
    const prior: any = job.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
    if (!prior) return false;
    const generation = Number(job.deliveryGeneration ?? prior.generation ?? 1) + 1;
    const nextId = await ctx.db.insert("deliveryAttempts", {
      jobId: job._id, integrationAttemptId: job.integrationAttemptId,
      sourceWorkAttempt: job.attempt ?? 1, generation, policy: "mission_integration",
      status: "checkpointed", parentDeliveryAttemptId: prior._id,
      authorityDigest: prior.authorityDigest,
      schedulingBindingDigest: prior.schedulingBindingDigest,
      workOrderRevisionId: prior.workOrderRevisionId,
      workOrderRevision: prior.workOrderRevision,
      workOrderRevisionDigest: prior.workOrderRevisionDigest,
      canonicalProjectId: prior.canonicalProjectId,
      repository: prior.repository,
      missionGroupId: prior.missionGroupId,
      reviewReceiptId: prior.reviewReceiptId, reviewReceiptDigest: prior.reviewReceiptDigest,
      reviewKeyId: prior.reviewKeyId, reviewLineage: prior.reviewLineage,
      reviewedHeadSha: prior.reviewedHeadSha, reviewedBaseSha: prior.reviewedBaseSha,
      reviewedHeadTreeSha: prior.reviewedHeadTreeSha, reviewedDiffSha256: prior.reviewedDiffSha256,
      heartbeatAt: now, retries: 0, cumulativeRetries: Number(prior.cumulativeRetries ?? 0),
      currentStep: "queued", retryReason: "mission resumed", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(prior._id, { status: "abandoned", completedAt: now, leaseUntil: undefined, updatedAt: now });
    await patchJobWithRuntime(ctx, job, {
      status: "pending", stage: "delivery", progress: "reviewed integration receipt resumed",
      nextRunAt: now, activeDeliveryAttemptId: nextId, deliveryGeneration: generation,
      dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
      deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
      integrationState: "retry_due", completedAt: undefined, heartbeatAt: now,
    });
    return true;
  }
  const nextAttempt = Number(job.attempt ?? 1) + 1;
  const awaitingApproval = job.approvalRequired === true && job.approvalStatus !== "approved";
  const priorResult = String(job.result ?? "").trim();
  if (awaitingApproval) {
    const approvals = await ctx.db
      .query("approvals")
      .withIndex("by_job", (q: any) => q.eq("jobId", String(job._id)))
      .take(20);
    if (!approvals.some((approval: any) => approval.status === "pending")) {
      await ctx.db.insert("approvals", {
        jobId: String(job._id),
        kind: "goal-mode-work-retry",
        summary: (job.label || job.task).slice(0, 240),
        risk: job.risk ?? "consequential",
        payload: { repo: job.repo, agentId: job.agentId, reason: job.approvalReason },
        status: "pending",
        requestedAt: now,
      });
    }
  }
  await patchJobWithRuntime(ctx, job, {
    status: awaitingApproval ? "awaiting_approval" : "pending",
    stage: awaitingApproval ? "approval" : "queued",
    progress: awaitingApproval ? "Goal Mode retry waiting for approval" : "Goal Mode recovery queued",
    checkpoint: [
      String(job.checkpoint ?? "").trim(),
      priorResult ? `Previous attempt evidence:\n${priorResult.slice(0, 3000)}` : "",
      "Daniel resumed the parent goal. Preserve completed evidence and retry only the unfinished boundary.",
    ].filter(Boolean).join("\n\n").slice(0, 6000),
    result: undefined,
    attempt: nextAttempt,
    maxAttempts: extendAttemptBudget
      ? Math.min(48, Math.max(Number(job.maxAttempts ?? 12), nextAttempt + 4))
      : Number(job.maxAttempts ?? 12),
    approvalStatus: awaitingApproval ? "pending" : job.approvalStatus,
    completedAt: undefined,
    startedAt: undefined,
    heartbeatAt: now,
    nextRunAt: awaitingApproval ? undefined : now,
    verificationVerdict: undefined,
    verificationNote: undefined,
    verifiedAt: undefined,
  });
  await ensureWorkAttempt(ctx, job, nextAttempt, awaitingApproval ? "awaiting_approval" : "pending", now, {
    parentAttempt: Number(job.attempt ?? 1),
  });
  return true;
}

export function goalSteeringRevision(job: any, steer: string) {
  const policyTask = exactTextWorkOrder(`${String(job.policyTask ?? job.task)}\n\nDaniel steering instruction:\n${steer}`);
  const goalStage = ["planning", "building", "validating", "refining"].includes(String(job.goalStage))
    ? job.goalStage as GoalJobInput["goalStage"]
    : "building";
  const approval = goalWorkApprovalPolicy({
    task: policyTask,
    repo: job.repo,
    readonly: job.readonly,
    risk: job.risk,
    approvalRequired: job.approvalRequired,
    goalStage,
  });
  return {
    changes: {
      steer,
      policyTask,
      approvalRequired: approval.required,
      approvalReason: approval.reason,
      deliveryMode: approval.deliveryMode,
      risk: approval.required ? "consequential" : String(job.risk ?? "high"),
    },
    approval,
  };
}

export async function ensureGoalSteeringApproval(ctx: any, job: any, steer: string, now: number) {
  if (!job.approvalRequired) return;
  const approvals = await ctx.db.query("approvals")
    .withIndex("by_job", (q: any) => q.eq("jobId", String(job._id))).take(20);
  if (approvals.some((approval: any) => approval.status === "pending")) return;
  await ctx.db.insert("approvals", {
    jobId: String(job._id), kind: "goal-mode-steering",
    summary: (job.label || job.task).slice(0, 240), risk: job.risk ?? "consequential",
    payload: { repo: job.repo, agentId: job.agentId, reason: job.approvalReason, steer: steer.slice(0, 500) },
    status: "pending", requestedAt: now,
  });
}

