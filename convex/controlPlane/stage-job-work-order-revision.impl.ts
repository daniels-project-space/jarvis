import { normalizeWorkModelTier } from "../../src/lib/work-models";
import { exactTextWorkOrder } from "../../src/lib/work-order";
import { canonicalWorkOrderRevision, normalizeMinimumReasoningEffort, normalizeWorkOrderAcceptanceCriteria, normalizeWorkOrderMcpScope, workOrderAgent, workOrderRevisionForJob, workOrderRevisionRowBinding, workOrderToolScope, WORK_ORDER_MACHINE_CLASS } from "../../src/lib/work-order-revision";
import { admittedTriggerMachine } from "../../src/lib/trigger-machine";
import { activeWorkOrderPatch } from "./insert-job-with-runtime.impl";
import type { JobRuntimePatchOptions } from "./insert-job-with-runtime.impl";
import { readJobWorkOrderAuthority } from "./read-job-scheduling-authority.impl";
import { defined, patchJobWithRuntimeInternal, sha256Hex } from "./defined.impl";
import { jobRuntimeFor, projectJobRuntime, refreshWorkGroupQueueProjection } from "./project-job-runtime.impl";

/**
 * Append a child revision without activating it. Integration steering uses
 * this while an earlier provider effect is reconciled under its old order.
 */
export async function stageJobWorkOrderRevision(
  ctx: any,
  job: any,
  changes: Record<string, unknown>,
  options: JobRuntimePatchOptions = {},
) {
  const current = await readJobWorkOrderAuthority(ctx, job);
  if (!current) throw new Error("Cannot append a revision to an invalid work order");
  const agent = workOrderAgent(changes.agentId ?? job.agentId);
  if (!agent) throw new Error("Work-order revision requires one canonical permanent-agent role");
  const model = normalizeWorkModelTier(changes.model ?? job.model, agent.defaultModel);
  const reasoningEffort = normalizeMinimumReasoningEffort(changes.reasoningEffort ?? job.reasoningEffort, model);
  const triggerMachine = admittedTriggerMachine({
    readonly: Boolean(job.readonly || !job.repo),
    minimumModel: model,
    minimumReasoningEffort: reasoningEffort,
  });
  const prospective = {
    ...job,
    ...changes,
    task: exactTextWorkOrder(String(changes.task ?? job.task)),
    policyTask: exactTextWorkOrder(String(changes.policyTask ?? job.policyTask ?? changes.task ?? job.task)),
    steer: typeof changes.steer === "string" && changes.steer.trim()
      ? changes.steer.trim().slice(0, 2_000)
      : changes.steer === undefined ? job.steer : undefined,
    acceptanceCriteria: normalizeWorkOrderAcceptanceCriteria(changes.acceptanceCriteria ?? job.acceptanceCriteria),
    model,
    reasoningEffort,
    mcp: normalizeWorkOrderMcpScope(changes.mcp ?? job.mcp),
    toolScope: workOrderToolScope(Boolean(job.readonly || !job.repo)),
    agentId: agent.agentId,
    agentRole: agent.agentRole,
    machineClass: WORK_ORDER_MACHINE_CLASS,
    triggerMachinePreset: triggerMachine.preset,
    triggerMachineReason: triggerMachine.reason,
  };
  const binding = workOrderRevisionForJob(prospective, {
    revision: current.binding.revision + 1,
    parentRevisionId: current.row._id,
    parentRevisionDigest: current.digest,
  });
  if (!binding || binding.schedulingBindingDigest !== current.binding.schedulingBindingDigest
    || binding.repository !== current.binding.repository || binding.sourceAdmissionDigest !== current.binding.sourceAdmissionDigest) {
    throw new Error("Work-order revision attempted to cross its immutable scheduling/source admission");
  }
  const digest = await sha256Hex(canonicalWorkOrderRevision(binding));
  if (job.pendingWorkOrderRevisionId && job.pendingWorkOrderRevisionDigest) {
    const pending: any = await ctx.db.get(job.pendingWorkOrderRevisionId);
    const pendingBinding = pending ? workOrderRevisionRowBinding(pending) : null;
    if (pendingBinding && pending.revisionDigest === digest
      && await sha256Hex(canonicalWorkOrderRevision(pendingBinding)) === digest) return { job, row: pending, binding: pendingBinding, digest };
  }
  const revisionId = await ctx.db.insert("workOrderRevisions", {
    ...binding,
    jobId: job._id,
    parentRevisionId: current.row._id,
    revisionDigest: digest,
    createdAt: Date.now(),
  });
  const pendingPatch = { pendingWorkOrderRevisionId: revisionId, pendingWorkOrderRevisionDigest: digest };
  await patchJobWithRuntimeInternal(ctx, job, pendingPatch, options);
  return { job: { ...job, ...pendingPatch }, row: { ...binding, _id: revisionId, revisionDigest: digest }, binding, digest };
}

/** Activate exactly the staged child revision together with a fresh state/attempt transition. */
export async function activateStagedJobWorkOrderRevision(
  ctx: any,
  job: any,
  statePatch: Record<string, unknown> = {},
  options: JobRuntimePatchOptions = {},
) {
  const current = await readJobWorkOrderAuthority(ctx, job);
  const revision: any = job.pendingWorkOrderRevisionId ? await ctx.db.get(job.pendingWorkOrderRevisionId) : null;
  const binding = revision ? workOrderRevisionRowBinding(revision) : null;
  if (!current || !binding || revision.revisionDigest !== job.pendingWorkOrderRevisionDigest
    || binding.jobId !== String(job._id) || binding.revision !== current.binding.revision + 1
    || binding.parentRevisionId !== String(current.row._id) || binding.parentRevisionDigest !== current.digest
    || await sha256Hex(canonicalWorkOrderRevision(binding)) !== revision.revisionDigest) {
    throw new Error("Staged work-order revision failed its immutable parent fence");
  }
  const patch = { ...statePatch, ...activeWorkOrderPatch(binding, revision._id, revision.revisionDigest) };
  await patchJobWithRuntimeInternal(ctx, job, patch, {
    ...options,
    allowWorkOrderTransition: true,
  });
  return { ...job, ...patch };
}

export async function transitionJobWorkOrderRevision(
  ctx: any,
  job: any,
  changes: Record<string, unknown>,
  statePatch: Record<string, unknown> = {},
  options: JobRuntimePatchOptions = {},
) {
  const staged = await stageJobWorkOrderRevision(ctx, job, changes, options);
  return await activateStagedJobWorkOrderRevision(
    ctx,
    staged.job,
    statePatch,
    options,
  );
}

export async function quarantineJobRuntime(ctx: any, job: any, runtime?: any) {
  const existing = runtime ?? await jobRuntimeFor(ctx, job._id);
  if (!existing) return;
  const quarantined = defined({
    ...projectJobRuntime(job),
    schedulingBound: false,
    dispatchReady: false,
    nextRunAt: undefined,
  });
  await ctx.db.replace(existing._id, quarantined);
  await refreshWorkGroupQueueProjection(ctx, quarantined.schedulingGroupKey);
}

