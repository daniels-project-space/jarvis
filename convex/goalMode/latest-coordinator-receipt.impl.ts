import { query } from "../_generated/server";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import type { GoalReasoningEffort } from "../../src/lib/goal-mode";
import { patchMissionWithRuntime } from "../controlPlane";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import { GOAL_DAG_MAX_NODES } from "../../src/lib/goal-dag";
import { ensureGoalNodeHandoff } from "../goalHandoffs";
import { admissionForRepository } from "../sourceAdmission";
import { sealProjectSourceAdmission, type ProjectSourceAdmission } from "../../src/lib/source-admission";
import { selectCodexWorkPolicy, type CodexWorkSelection } from "../../src/lib/codex-work-router";
import type { WorkModelTier } from "../../src/lib/work-models";
import { enqueueValidator, recordMissionEvent } from "./terminal.impl";

export const ADVANCE_LEASE_MS = 10 * 60 * 1000;

export const COORDINATOR_RECEIPT_FRESH_MS = 10 * 60 * 1000;

/** Apply the same intentional Sol/max boundary to Goal Mode's final audit. */
export function selectGoalValidationPolicy(
  mission: any,
  policyTask: string,
  repository: string | undefined,
  mcp: readonly string[],
  crossProject: boolean,
): CodexWorkSelection {
  return selectCodexWorkPolicy({
    // The validator prompt contains fixed safety instructions mentioning
    // credentials and protected state. Route on the actual requested outcome
    // instead, so boilerplate cannot accidentally spend Sol/max on every
    // ordinary final audit.
    task: policyTask,
    role: "goal-validator",
    repo: repository,
    readonly: true,
    risk: String(mission.risk ?? "high"),
    tools: mcp,
    workType: "verification",
    complexity: "intense",
    uncertainty: "high",
    expectedDuration: "long",
    toolBreadth: "broad",
    crossProject,
    productionRisk: String(mission.risk ?? "").toLowerCase() === "critical" ? "critical" : undefined,
  });
}

export type GoalJobInput = {
  task: string;
  /** Internally-owned executable scope, excluding quoted goal/evidence context. */
  policyTask?: string;
  missionId: string;
  label: string;
  repo?: string;
  readonly?: boolean;
  model: WorkModelTier;
  reasoningEffort: GoalReasoningEffort;
  mcp?: string[];
  originThreadId?: string;
  agentId: string;
  risk?: string;
  priority: number;
  acceptanceCriteria: string[];
  modelReason: string;
  dependsOn?: string[];
  planParentMissionId?: any;
  planDigest?: string;
  planGeneration?: number;
  planNodeId?: string;
  maxAttempts?: number;
  branch?: string;
  sourceBranch?: string;
  sourceHeadSha?: string;
  integrationBranch?: string;
  goalStage: "planning" | "building" | "validating" | "refining";
  goalWorkstreamId?: string;
  goalWave: number;
  dispatchReady?: boolean;
};

// Viewer-only audit surface for the last coordinator pass. Freshness is
// computed server-side so a panel cannot mistake an old receipt for a healthy
// five-minute coordinator.
export const latestCoordinatorReceipt = query({
  args: { ...viewerAuthArgs },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const receipt = await ctx.db.query("goalCoordinatorReceipts").withIndex("by_createdAt").order("desc").first();
    if (!receipt) return { receipt: null, fresh: false, ageMs: null };
    const ageMs = Math.max(0, Date.now() - receipt.createdAt);
    return { receipt, fresh: ageMs < COORDINATOR_RECEIPT_FRESH_MS, ageMs };
  },
});

export async function missionProjectAdmission(
  mission: any,
  repository?: string,
  preferIntegration = false,
): Promise<ProjectSourceAdmission> {
  const canonicalRepository = repository
    ? canonicalizeRepository(repository, { allowShortName: true }) ?? undefined
    : undefined;
  const inherited = admissionForRepository(mission.projectAdmissions, canonicalRepository);
  if (!canonicalRepository) {
    if (!inherited) throw new Error("Mission has no immutable evidence-project admission");
    return inherited;
  }
  if (!inherited) throw new Error(`Mission has no immutable source admission for ${canonicalRepository}`);
  if (!preferIntegration || !mission.integrationBranch || !mission.integrationHeadSha || !mission.integrationObservedAt) return inherited;
  return await sealProjectSourceAdmission({
    protocolVersion: 2,
    canonicalProjectId: inherited.canonicalProjectId,
    repository: canonicalRepository,
    sourceProvider: "github",
    sourceBranch: String(mission.integrationBranch),
    sourceRef: `refs/heads/${String(mission.integrationBranch)}`,
    sourceHeadSha: String(mission.integrationHeadSha),
    sourceObservedAt: Number(mission.integrationObservedAt),
  });
}

export async function rollupSplitParent(ctx: any, parentOrId: any) {
  const parent: any = typeof parentOrId === "object" ? parentOrId : await ctx.db.get(parentOrId);
  if (!parent || !Array.isArray(parent.splitChildMissionIds) || !parent.splitChildMissionIds.length
    || ["done", "cancelled"].includes(parent.status)) return false;
  const generation = Number(parent.planGeneration ?? 0);
  const nodes = generation ? await ctx.db.query("goalPlanNodes")
    .withIndex("by_parent_generation", (q: any) => q.eq("parentMissionId", parent._id).eq("planGeneration", generation))
    .take(GOAL_DAG_MAX_NODES + 1) : [];
  if (!parent.planDigest || nodes.length !== Number(parent.planNodeCount ?? 0) || nodes.length > GOAL_DAG_MAX_NODES) return false;
  const [children, jobs] = await Promise.all([
    Promise.all(parent.splitChildMissionIds.slice(0, GOAL_DAG_MAX_NODES).map((id: any) => ctx.db.get(id))),
    Promise.all(nodes.map((node: any) => ctx.db.get(node.jobId))),
  ]);
  const validChildren = children.filter((child: any) => child && child.parentMissionId === parent._id
    && child.planDigest === parent.planDigest && Number(child.planGeneration) === generation);
  if (validChildren.length !== parent.splitChildMissionIds.length || jobs.some((job: any) => !job)) return false;
  const now = Date.now();
  const handoffs = new Map<string, any>();
  for (const job of jobs) {
    if (job.status === "done") {
      const handoff = await ensureGoalNodeHandoff(ctx, job);
      if (handoff) handoffs.set(String(job._id), handoff);
    }
  }
  const weight = nodes.reduce((sum: number, node: any) => sum + Number(node.weight ?? 1), 0) || 1;
  const percent = Math.min(96, Math.round(nodes.reduce((sum: number, node: any, index: number) => {
    const job = jobs[index];
    const nodePercent = handoffs.has(String(job._id)) ? 100 : Number(job.percent ?? 0);
    return sum + Math.max(0, Math.min(100, nodePercent)) * Number(node.weight ?? 1);
  }, 0) / weight));
  const childSummaries: string[] = [];
  for (const child of validChildren) {
    const childIndexes = nodes.map((node: any, index: number) => node.childMissionId === child._id ? index : -1).filter((index: number) => index >= 0);
    const childJobs = childIndexes.map((index: number) => jobs[index]);
    const childDone = childJobs.length > 0 && childJobs.every((job: any) => handoffs.has(String(job._id)));
    const childBlocked = childJobs.find((job: any) => ["needs_input", "error", "cancelled"].includes(job.status));
    const childAttention = childJobs.find((job: any) => job.status === "awaiting_approval" || job.approvalStatus === "pending");
    const childPercent = Math.round(childJobs.reduce((sum: number, job: any) =>
      sum + (handoffs.has(String(job._id)) ? 100 : Number(job.percent ?? 0)), 0) / Math.max(1, childJobs.length));
    const childStatus = childBlocked ? "needs_input" : childDone ? "done" : "running";
    const childPhase = childBlocked ? "blocked" : childDone ? "complete" : "building";
    const failureReason = childBlocked
      ? String(childBlocked.failureReason ?? childBlocked.progress ?? `${childBlocked.label ?? childBlocked.planNodeId} needs attention`).slice(0, 2_000)
      : childAttention ? `${childAttention.label ?? childAttention.planNodeId} is waiting for approval` : undefined;
    if (child.status !== childStatus || child.phase !== childPhase || Number(child.percent ?? 0) !== childPercent
      || child.failureReason !== failureReason) await patchMissionWithRuntime(ctx, child, {
      status: childStatus, phase: childPhase, percent: childPercent,
      summary: `${childJobs.filter((job: any) => handoffs.has(String(job._id))).length}/${childJobs.length} immutable node handoffs complete`,
      failureReason, completedAt: childDone ? (child.completedAt ?? now) : undefined, updatedAt: now,
    });
    childSummaries.push(`${child.primaryRepo ?? "read-only evidence"}: ${childStatus} · ${childJobs.filter((job: any) => handoffs.has(String(job._id))).length}/${childJobs.length} nodes`);
  }
  const summary = childSummaries.join("\n").slice(0, 4_000);
  const requested = parent.controlRequested as "pause" | "cancel" | undefined;
  let patch: Record<string, unknown>;
  if (requested === "cancel" && jobs.every((job: any) => ["done", "cancelled"].includes(job.status))) {
    patch = { status: "cancelled", phase: "cancelled", percent, summary, controlRequested: undefined,
      controlRequestedAt: undefined, completedAt: now, updatedAt: now };
  } else if (requested === "pause" && jobs.every((job: any) => ["paused", "done", "cancelled"].includes(job.status))) {
    patch = { status: "paused", phase: "paused", percent, summary, controlRequested: undefined,
      controlRequestedAt: undefined, pausedPhase: "split", updatedAt: now };
  } else if (jobs.every((job: any) => handoffs.has(String(job._id)))) {
    if (!parent.validatorJobId) {
      await enqueueValidator(ctx, parent, jobs);
      return true;
    }
    patch = { status: "running", phase: "validating", percent: Math.max(96, percent), summary,
      failureReason: undefined, updatedAt: now };
  } else {
    const blocked = jobs.filter((job: any) => ["needs_input", "failed", "error", "cancelled"].includes(job.status));
    if (blocked.length) {
      const reason = blocked.map((job: any) => `${job.label ?? job.planNodeId}: ${job.failureReason ?? job.progress ?? job.status}`).join("; ").slice(0, 2_000);
      patch = { status: "needs_input", phase: "blocked", pausedPhase: "split", percent, summary,
        failureReason: reason, updatedAt: now };
    } else {
      patch = { status: "split", phase: "split", percent, summary, updatedAt: now };
    }
  }
  const changed = Object.entries(patch).some(([key, value]) => key !== "updatedAt" && parent[key] !== value);
  if (!changed) return false;
  await patchMissionWithRuntime(ctx, parent, patch);
  await recordMissionEvent(ctx, String(parent._id), "goal_split_rollup",
    `Repository child missions rolled up as ${String(patch.status)}`, String(patch.phase), Number(patch.percent), {
      children: validChildren.map((child: any) => ({ id: String(child._id), repository: child.primaryRepo, status: child.status })),
    });
  return true;
}

export function activeStageJobs(jobs: any[], mission: any) {
  const stage = mission.phase === "refining" ? "refining" : "building";
  const wave = Number(mission.revisionWave ?? 0);
  return jobs.filter((job) => job.goalStage === stage && Number(job.goalWave ?? 0) === wave);
}

export async function hasTerminalReviewedOutcomes(ctx: any, jobs: any[]) {
  for (const job of jobs) {
    if (job.status !== "done" || job.verificationVerdict !== "pass") return false;
    if (job.readonly || !job.repo) continue;
    if (!job.reviewReceiptId || !job.integrationAttemptId) return false;
    const integration: any = await ctx.db.get(job.integrationAttemptId);
    if (!integration || integration.jobId !== job._id || !integration.terminalReceiptDigest) return false;
    if (integration.status === "integrated") {
      if (integration.providerObservedHeadSha !== integration.preparedIntegrationHeadSha) return false;
    } else if (!["conflict", "stale"].includes(integration.status) || !integration.repairJobId) return false;
  }
  return true;
}

