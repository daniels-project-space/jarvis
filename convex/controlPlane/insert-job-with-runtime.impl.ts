import { canonicalSchedulingBinding, integrationLineageForAuthority, schedulingBindingForJob, SCHEDULING_PROTOCOL_VERSION, workGroupAuthority } from "../../src/lib/work-scheduler";
import { isSafeSourceBranch, projectSourceAdmissionIsValid, type ProjectSourceAdmission } from "../../src/lib/source-admission";
import { routeWork } from "../../src/mastra/routing";
import { normalizeWorkModelTier } from "../../src/lib/work-models";
import { exactTextWorkOrder } from "../../src/lib/work-order";
import { canonicalWorkOrderRevision, normalizeMinimumReasoningEffort, normalizeWorkOrderAcceptanceCriteria, normalizeWorkOrderMcpScope, workOrderAgent, workOrderRevisionForJob, workOrderToolScope, WORK_ORDER_MACHINE_CLASS, WORK_ORDER_REVISION_PROTOCOL_VERSION, type WorkOrderRevisionBinding } from "../../src/lib/work-order-revision";
import { admittedTriggerMachine } from "../../src/lib/trigger-machine";
import { identityForJob, projectJobRuntime, refreshWorkGroupQueueProjection } from "./project-job-runtime.impl";
import { patchJobWithRuntimeInternal, sha256Hex } from "./defined.impl";
import { schedulingGroupForBinding } from "./read-job-scheduling-authority.impl";

/* eslint-enable @typescript-eslint/no-explicit-any */

export async function insertJobWithRuntime(ctx: any, value: any) {
  const projectAdmission = value.projectAdmission as ProjectSourceAdmission | undefined;
  const requireFreshSourceAdmission = value.requireFreshSourceAdmission === true;
  const {
    projectAdmission: _projectAdmission,
    requireFreshSourceAdmission: _fresh,
    // Provider authority is derived only after the scheduling binding exists;
    // callers can never smuggle a profile into a job.
    backgroundExecutionProfile: _requestedBackgroundExecutionProfile,
    ...persistedValue
  } = value;
  if (!persistedValue.missionId) throw new Error("Executable work requires an immutable mission group id");
  if (!projectAdmission || !await projectSourceAdmissionIsValid(projectAdmission, {
    expectedRepository: persistedValue.repo,
    requireFresh: requireFreshSourceAdmission,
  })) throw new Error("Job requires one valid canonical project source admission");
  if (persistedValue.integrationBranch !== undefined && !isSafeSourceBranch(persistedValue.integrationBranch)) {
    throw new Error("Job integration branch is invalid");
  }
  const task = exactTextWorkOrder(String(persistedValue.task ?? ""));
  const policyTask = exactTextWorkOrder(String(persistedValue.policyTask ?? task));
  // Route from the canonical policy task, not the enriched execution text.
  // Goal Mode adds outcome/checkpoint scaffolding such as "overhaul" and
  // "Sol validator" to `task`; treating that scaffolding as user work silently
  // escalates every bounded evidence node to the most expensive tier.
  const routed = routeWork(policyTask, {
    repo: persistedValue.repo,
    requestedModel: persistedValue.model,
    readonly: persistedValue.readonly,
  });
  const agent = workOrderAgent(persistedValue.agentId) ?? workOrderAgent(routed.agentId);
  if (!agent) throw new Error("Job requires one canonical permanent-agent role");
  // `routeWork` is the durable routing authority, including hard/consequential
  // quality floors. Do not fall back to a specialist's static default here:
  // that would make every small Paul task run at Sol and would let an explicit
  // cheap model bypass the route's safety escalation.
  const model = normalizeWorkModelTier(routed.model, agent.defaultModel);
  const readonly = Boolean(persistedValue.readonly || !persistedValue.repo);
  const reasoningEffort = normalizeMinimumReasoningEffort(persistedValue.reasoningEffort, model);
  const triggerMachine = admittedTriggerMachine({ readonly, minimumModel: model, minimumReasoningEffort: reasoningEffort });
  const normalized = {
    ...persistedValue,
    task,
    policyTask,
    readonly,
    model,
    reasoningEffort,
    mcp: normalizeWorkOrderMcpScope(persistedValue.mcp),
    toolScope: workOrderToolScope(readonly),
    acceptanceCriteria: normalizeWorkOrderAcceptanceCriteria(persistedValue.acceptanceCriteria),
    agentId: agent.agentId,
    agentRole: agent.agentRole,
    machineClass: WORK_ORDER_MACHINE_CLASS,
    triggerMachinePreset: triggerMachine.preset,
    triggerMachineReason: triggerMachine.reason,
    risk: String(persistedValue.risk ?? "low"),
    approvalRequired: persistedValue.approvalRequired === true,
    deliveryMode: String(persistedValue.deliveryMode ?? (readonly ? "read_only" : "manual")),
    canonicalProjectId: projectAdmission.canonicalProjectId,
    sourceProvider: projectAdmission.sourceProvider,
    sourceBranch: projectAdmission.sourceBranch,
    sourceRef: projectAdmission.sourceRef,
    sourceHeadSha: projectAdmission.sourceHeadSha,
    sourceObservedAt: projectAdmission.sourceObservedAt,
    sourceAdmissionDigest: projectAdmission.sourceAdmissionDigest,
    dispatchReady: persistedValue.dispatchReady ?? (!Array.isArray(persistedValue.dependsOn) || persistedValue.dependsOn.length === 0),
  };
  const jobId = await ctx.db.insert("jobs", normalized);
  const provisional = { ...normalized, _id: jobId };
  const identity = identityForJob(provisional);
  const authority = workGroupAuthority(provisional);
  const isolated = {
    ...provisional,
    ...authority,
    workerBranch: identity.workerBranch,
    workerLineage: identity.workerLineage,
    workspaceLineage: identity.workspaceLineage,
    retryLineage: identity.retryLineage,
    integrationLineage: integrationLineageForAuthority(authority),
    branch: identity.workerBranch,
  };
  const binding = schedulingBindingForJob(isolated);
  if (!binding) throw new Error("Job scheduling authority could not be derived");
  const digest = await sha256Hex(canonicalSchedulingBinding(binding));
  const initialWorkOrderBinding = workOrderRevisionForJob(
    { ...isolated, schedulingBindingDigest: digest },
    { revision: 1 },
  );
  if (!initialWorkOrderBinding) throw new Error("Job work-order authority could not be derived");
  const initialWorkOrderDigest = await sha256Hex(canonicalWorkOrderRevision(initialWorkOrderBinding));
  const initialWorkOrderRevisionId = await ctx.db.insert("workOrderRevisions", {
    ...initialWorkOrderBinding,
    jobId,
    revisionDigest: initialWorkOrderDigest,
    createdAt: Date.now(),
  });
  const admissionValue = {
    protocolVersion: SCHEDULING_PROTOCOL_VERSION,
    jobId,
    missionGroupId: binding.missionGroupId,
    projectGroupId: binding.projectGroupId,
    canonicalProjectId: binding.canonicalProjectId,
    projectRepository: binding.projectRepository,
    schedulingGroupKey: binding.schedulingGroupKey,
    readonly: binding.readonly,
    sourceProvider: binding.sourceProvider,
    sourceBranch: binding.sourceBranch,
    sourceRef: binding.sourceRef,
    sourceHeadSha: binding.sourceHeadSha,
    sourceObservedAt: binding.sourceObservedAt,
    sourceAdmissionDigest: binding.sourceAdmissionDigest,
    workerBranch: binding.workerBranch,
    workerLineage: binding.workerLineage,
    workspaceLineage: binding.workspaceLineage,
    retryLineage: binding.retryLineage,
    integrationBranch: binding.integrationBranch,
    integrationLineage: binding.integrationLineage,
    bindingDigest: digest,
    initialWorkOrderRevisionId,
    initialWorkOrderRevisionDigest: initialWorkOrderDigest,
    createdAt: Date.now(),
  };
  const admissionId = await ctx.db.insert("jobSchedulingAdmissions", admissionValue);
  const scheduling = await schedulingGroupForBinding(ctx, binding);
  if (!scheduling) throw new Error("Job scheduling group conflicts with immutable admission");
  const admitted = {
    ...isolated,
    schedulingProtocolVersion: SCHEDULING_PROTOCOL_VERSION,
    schedulingAdmissionId: admissionId,
    schedulingBindingDigest: digest,
    schedulingBound: true,
    workOrderProtocolVersion: WORK_ORDER_REVISION_PROTOCOL_VERSION,
    workOrderRevision: 1,
    workOrderRevisionId: initialWorkOrderRevisionId,
    workOrderRevisionDigest: initialWorkOrderDigest,
    backgroundExecutionProfile: initialWorkOrderBinding.backgroundExecutionProfile,
  };
  const admittedPatch = { ...admitted };
  delete admittedPatch._id;
  delete admittedPatch._creationTime;
  await ctx.db.patch(jobId, admittedPatch);
  const runtime = projectJobRuntime(admitted);
  await ctx.db.insert("jobRuntime", runtime);
  await refreshWorkGroupQueueProjection(ctx, runtime.schedulingGroupKey);
  return jobId;
}

export type JobRuntimePatchOptions = {
  supervisorSignal?: "emit" | "suppress";
  queueRefresh?: "immediate" | "deferred";
};

export type InternalJobRuntimePatchOptions = JobRuntimePatchOptions & {
  allowWorkOrderTransition?: boolean;
};

export type SupervisorBatchJobPatchResult = {
  job: Record<string, unknown>;
  queueRefreshRequired: boolean;
  schedulingGroupKey?: string;
};

/**
 * Apply one member of a mission-level supervisor control transaction. The
 * outer mutation owns the single supervisor input revision and refreshes each
 * affected queue group once after every member has been patched.
 */
export async function patchJobWithRuntimeForSupervisorBatch(
  ctx: any,
  job: any,
  patch: Record<string, unknown>,
): Promise<SupervisorBatchJobPatchResult> {
  return await patchJobWithRuntimeInternal(ctx, job, patch, {
    supervisorSignal: "suppress",
    queueRefresh: "deferred",
  });
}

export function activeWorkOrderPatch(
  binding: WorkOrderRevisionBinding,
  revisionId: any,
  revisionDigest: string,
) {
  return {
    task: binding.executableTask,
    policyTask: binding.policyTask,
    steer: binding.steeringInstruction,
    acceptanceCriteria: [...binding.acceptanceCriteria],
    readonly: binding.readonly,
    model: binding.minimumModel,
    reasoningEffort: binding.minimumReasoningEffort,
    backgroundExecutionProfile: binding.backgroundExecutionProfile,
    mcp: [...binding.mcpScope],
    toolScope: [...binding.toolScope],
    deliveryMode: binding.deliveryPolicy,
    risk: binding.risk,
    approvalRequired: binding.approvalRequired,
    approvalReason: binding.approvalReason,
    agentId: binding.agentId,
    agentRole: binding.agentRole,
    machineClass: binding.machineClass,
    triggerMachinePreset: binding.triggerMachinePreset,
    triggerMachineReason: binding.triggerMachineReason,
    workOrderProtocolVersion: WORK_ORDER_REVISION_PROTOCOL_VERSION,
    workOrderRevision: binding.revision,
    workOrderRevisionId: revisionId,
    workOrderRevisionDigest: revisionDigest,
    pendingWorkOrderRevisionId: undefined,
    pendingWorkOrderRevisionDigest: undefined,
  };
}

