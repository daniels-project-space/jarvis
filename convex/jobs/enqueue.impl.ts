import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { exactTextWorkOrder } from "../../src/lib/work-order";
import { requireDispatcher } from "../controlAuth";
import { normalizeWorkModelTier } from "../../src/lib/work-models";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import { upsertJobRuntime } from "../controlPlane";

const legacyEnqueueArgs = {
  task: v.string(),
  repo: v.optional(v.string()),
  readonly: v.optional(v.boolean()),
  model: v.optional(v.string()),
  reasoningEffort: v.optional(v.string()),
  mcp: v.optional(v.array(v.string())),
  incidentId: v.optional(v.string()),
  retried: v.optional(v.boolean()),
  missionId: v.optional(v.string()),
  label: v.optional(v.string()),
  originThreadId: v.optional(v.string()),
  originTurnId: v.optional(v.string()),
  visibility: v.optional(v.union(v.literal("conversation"), v.literal("system"))),
  agentId: v.optional(v.string()),
  risk: v.optional(v.string()),
  priority: v.optional(v.number()),
  approvalRequired: v.optional(v.boolean()),
  acceptanceCriteria: v.optional(v.array(v.string())),
  modelReason: v.optional(v.string()),
  parentJobId: v.optional(v.string()),
  dependsOn: v.optional(v.array(v.string())),
  goalStage: v.optional(v.string()),
  goalWorkstreamId: v.optional(v.string()),
  goalWave: v.optional(v.number()),
  maxAttempts: v.optional(v.number()),
  branch: v.optional(v.string()),
  checkpoint: v.optional(v.string()),
  authTokenHash: v.optional(v.string()),
  dispatchToken: v.optional(v.string()),
  workerToken: v.optional(v.string()),
};

export const enqueue = mutation({
  args: legacyEnqueueArgs,
  handler: async (ctx, a) => {
    await requireDispatcher(ctx, a);
    const now = Date.now();
    const repo = a.repo === undefined ? undefined : canonicalizeRepository(a.repo, { allowShortName: true }) ?? undefined;
    if (a.repo !== undefined && !repo) {
      throw new Error("Repository must be an owner/repo slug or credential-free https://github.com/owner/repo(.git) URL");
    }
    const task = exactTextWorkOrder(a.task);
    const id = await ctx.db.insert("jobs", {
      task,
      repo,
      readonly: Boolean(a.readonly || !repo),
      model: a.model ? normalizeWorkModelTier(a.model) : undefined,
      reasoningEffort: a.reasoningEffort,
      mcp: a.mcp,
      incidentId: a.incidentId,
      retried: a.retried,
      missionId: a.missionId,
      label: a.label?.slice(0, 80),
      originThreadId: a.originThreadId,
      originTurnId: a.originTurnId,
      visibility: a.visibility,
      agentId: a.agentId,
      risk: a.risk,
      priority: Math.max(0, Math.min(100, a.priority ?? 50)),
      acceptanceCriteria: a.acceptanceCriteria,
      modelReason: a.modelReason,
      parentJobId: a.parentJobId,
      dependsOn: a.dependsOn,
      goalStage: a.goalStage,
      goalWorkstreamId: a.goalWorkstreamId,
      goalWave: a.goalWave,
      checkpoint: a.checkpoint,
      status: "protocol_held",
      stage: "protocol_hold",
      percent: 0,
      attempt: 1,
      maxAttempts: Math.max(1, Math.min(48, a.maxAttempts ?? 12)),
      schedulingBound: false,
      dispatchReady: false,
      admissionProtocolVersion: 1,
      protocolHoldReason: "protocol_v1_admission_held",
      createdAt: now,
    });
    const held = await ctx.db.get(id);
    if (held) await upsertJobRuntime(ctx, held);
    await ctx.db.insert("workEvents", {
      jobId: String(id), missionId: a.missionId, agentId: a.agentId,
      type: "protocol_hold", message: "Legacy job admission held before execution authority",
      stage: "protocol_hold", percent: 0,
      data: { reason: "protocol_v1_admission_held", requestedBranchIgnored: Boolean(a.branch) }, createdAt: now,
    });
    return id;
  },
});

