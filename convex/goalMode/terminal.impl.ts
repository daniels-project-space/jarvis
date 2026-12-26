import { query } from "../_generated/server";
import { goalWorkApprovalPolicy } from "../workPolicy";
import { goalBranch, GOAL_AUTOMATIC_ATTEMPT_LIMITS, type GoalPlan } from "../../src/lib/goal-mode";
import { insertJobWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import { exactTextWorkOrder } from "../../src/lib/work-order";
import type { AdvanceLeaseFence } from "./advance-lease-fence.impl";
import { missionProjectAdmission, selectGoalValidationPolicy } from "./latest-coordinator-receipt.impl";
import type { GoalJobInput } from "./latest-coordinator-receipt.impl";
import { validatorTaskForMission } from "./validator-audit-snapshot.impl";

export const TERMINAL = new Set(["done", "error", "cancelled"]);

// Older rows had only an expiry timestamp. Keep those rows recoverable, but
// once a modern owner has claimed an advance every write must carry its exact
// fence. An expired owner cannot turn a late model/external response into a
// second plan or validation transition.
export function ownsAdvanceLease(mission: any, fence: AdvanceLeaseFence, now = Date.now(), requireFresh = true) {
  if (!mission.advanceLeaseToken) return true;
  return Boolean(
    fence.advanceLeaseOwner &&
    fence.advanceLeaseToken &&
    Number.isFinite(fence.advanceLeaseVersion) &&
    mission.advanceLeaseOwner === fence.advanceLeaseOwner &&
    mission.advanceLeaseToken === fence.advanceLeaseToken &&
    Number(mission.advanceLeaseVersion ?? 0) === Number(fence.advanceLeaseVersion) &&
    (!requireFresh || Number(mission.advanceLeaseUntil ?? 0) >= now),
  );
}

export async function insertGoalJob(ctx: any, input: GoalJobInput) {
  const task = exactTextWorkOrder(input.task);
  const now = Date.now();
  const repo = input.repo === undefined ? undefined : canonicalizeRepository(input.repo, { allowShortName: true }) ?? undefined;
  if (input.repo !== undefined && !repo) {
    throw new Error("Goal repository must be an owner/repo slug or credential-free https://github.com/owner/repo(.git) URL");
  }
  input = { ...input, repo, task };
  const missionId = ctx.db.normalizeId("missions", input.missionId);
  const mission: any = missionId ? await ctx.db.get(missionId) : null;
  if (!mission || mission.admissionProtocolVersion !== 2) {
    throw new Error("Goal job requires one admitted v2 mission ledger");
  }
  const projectAdmission = await missionProjectAdmission(
    mission,
    repo,
    input.goalStage === "validating" || input.goalStage === "refining",
  );
  const approval = goalWorkApprovalPolicy({
    ...input,
    task: input.policyTask?.trim() || input.task,
  });
  const approvalRequired = approval.required;
  const status = approvalRequired ? "awaiting_approval" : "pending";
  const jobId = await insertJobWithRuntime(ctx, {
    ...input,
    admissionProtocolVersion: 2,
    projectAdmission,
    label: input.label.slice(0, 80),
    visibility: "conversation",
    status,
    risk: approvalRequired ? (input.risk ?? "consequential") : (input.risk ?? "high"),
    approvalRequired,
    approvalReason: approval.reason,
    approvalStatus: approvalRequired ? "pending" : undefined,
    deliveryMode: approval.deliveryMode,
    stage: approvalRequired ? "approval" : "queued",
    percent: 0,
    attempt: 1,
    maxAttempts: Math.max(1, Math.min(48, input.maxAttempts ?? 24)),
    nextRunAt: approvalRequired ? undefined : now,
    integrationState: !input.readonly && repo ? "awaiting_review" : "not_applicable",
    dispatchReady: input.dispatchReady,
    createdAt: now,
  });
  await ctx.db.insert("workEvents", {
    jobId: String(jobId),
    missionId: input.missionId,
    agentId: input.agentId,
    type: approvalRequired ? "approval_requested" : "queued",
    message: approvalRequired
      ? `Goal session waiting for Daniel's approval${approval.reason ? ` · ${approval.reason}` : ""}`
      : `Goal Mode ${input.goalStage} session queued`,
    stage: approvalRequired ? "approval" : "queued",
    percent: 0,
    data: { goalStage: input.goalStage, goalWave: input.goalWave, reasoningEffort: input.reasoningEffort },
    createdAt: now,
  });
  if (approvalRequired) {
    await ctx.db.insert("approvals", {
      jobId: String(jobId),
      kind: "goal-mode-work",
      summary: input.label.slice(0, 240),
      risk: input.risk ?? "consequential",
      payload: { repo: input.repo, agentId: input.agentId, reason: approval.reason },
      status: "pending",
      requestedAt: now,
    });
  }
  return jobId;
}

export function missionBranch(mission: any, repo?: string) {
  if (!repo) return undefined;
  if (mission.sharedBranch) return String(mission.sharedBranch);
  return goalBranch(mission.goal, String(mission._id));
}

export async function recordMissionEvent(ctx: any, missionId: string, type: string, message: string, stage: string, percent?: number, data?: unknown) {
  await ctx.db.insert("workEvents", {
    missionId,
    agentId: "jarvis",
    type,
    message: message.slice(0, 1000),
    stage,
    percent,
    data,
    createdAt: Date.now(),
  });
}

export async function enqueueValidator(ctx: any, mission: any, jobs: any[]) {
  const plan = mission.plan as GoalPlan;
  // App Factory owns its own repository/build lifecycle. Its final deep session
  // validates the external run and must not be pointed at a made-up Jarvis branch.
  const splitParent = Array.isArray(mission.splitChildMissionIds) && mission.splitChildMissionIds.length > 0;
  const branch = mission.externalRunId || splitParent
    ? undefined
    : mission.integrationBranch || mission.sharedBranch || missionBranch(mission, mission.primaryRepo);
  const task = await validatorTaskForMission(ctx, mission, jobs);
  const repository = splitParent ? undefined : mission.primaryRepo ?? plan.primaryRepo;
  const mcp = mission.externalRunId || plan.validation.liveChecks.length ? ["playwright", "context7"] : ["context7"];
  const validationPolicy = selectGoalValidationPolicy(
    mission,
    [mission.goal, plan.summary, ...(mission.acceptanceCriteria ?? []), ...(plan.validation.criteria ?? [])]
      .map((value) => String(value ?? "").trim())
      .filter(Boolean)
      .join("\n"),
    repository,
    mcp,
    splitParent,
  );
  const validatorJobId = await insertGoalJob(ctx, {
    task,
    missionId: String(mission._id),
    label: `JARVIS · deep validation ${Number(mission.revisionWave ?? 0) + 1}`,
    repo: repository,
    readonly: true,
    model: validationPolicy.model,
    reasoningEffort: validationPolicy.reasoningEffort,
    mcp,
    originThreadId: mission.originThreadId,
    agentId: "jarvis",
    risk: "low",
    priority: 100,
    acceptanceCriteria: [
      "Run the plan's deep tests and inspect their actual evidence",
      "Validate the end-to-end outcome and relevant live/provider surfaces",
      "Return a valid GOAL_VALIDATION_JSON verdict",
    ],
    modelReason: `Goal Mode's final audit is adaptively quality-routed; ${validationPolicy.modelReason}`.slice(0, 300),
    integrationBranch: branch,
    maxAttempts: GOAL_AUTOMATIC_ATTEMPT_LIMITS.validating,
    goalStage: "validating",
    goalWorkstreamId: `validation-${Number(mission.revisionWave ?? 0)}`,
    goalWave: Number(mission.revisionWave ?? 0),
    ...(splitParent ? {
      planParentMissionId: mission._id,
      planDigest: mission.planDigest,
      planGeneration: mission.planGeneration,
      planNodeId: `parent-validation-${Number(mission.revisionWave ?? 0)}`,
    } : {}),
  });
  const now = Date.now();
  await patchMissionWithRuntime(ctx, mission, {
    status: "running",
    phase: "validating",
    percent: Math.min(96, 82 + Number(mission.revisionWave ?? 0) * 5),
    validatorJobId: String(validatorJobId),
    agentCount: Number(mission.agentCount ?? 0) + 1,
    advanceLeaseUntil: undefined,
    updatedAt: now,
  });
  await recordMissionEvent(ctx, String(mission._id), "goal_validation_queued", `${validationPolicy.model}/${validationPolicy.reasoningEffort} deep validation queued`, "validating", 82, {
    revisionWave: Number(mission.revisionWave ?? 0),
    model: validationPolicy.model,
    reasoningEffort: validationPolicy.reasoningEffort,
  });
  return validatorJobId;
}

export async function resolveGoalAttention(ctx: any, missionId: unknown) {
  const attention = await ctx.db
    .query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", `goal-mode:${missionId}`))
    .first();
  if (attention && attention.status !== "resolved") {
    await ctx.db.patch(attention._id, { status: "resolved", updatedAt: Date.now() });
  }
}

export async function upsertGoalAttention(ctx: any, mission: any, detail: string) {
  const now = Date.now();
  const fingerprint = `goal-mode:${mission._id}`;
  const existing = await ctx.db
    .query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint))
    .first();
  const item = {
    fingerprint,
    project: mission.primaryRepo,
    title: `Goal Mode needs your decision`,
    detail: detail.slice(0, 2000),
    evidence: [`Goal ${mission._id}`, mission.goal.slice(0, 300)],
    severity: "decision",
    impact: 90,
    urgency: 72,
    confidence: 1,
    actionClass: "ask",
    status: "open",
    updatedAt: now,
  };
  if (existing) await ctx.db.patch(existing._id, item);
  else await ctx.db.insert("attentionItems", { ...item, createdAt: now });
}

