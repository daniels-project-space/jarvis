import type { Doc, Id } from "../_generated/dataModel";
import { validateExactWorkAttemptExecutionAuthority } from "../controlPlane";
import type { ExactSupervisorJobDecisionProvenance } from "../missionSupervisorWake";

export const SUPERVISOR_JOB_CONTROL_MAX_JOBS = 24;

export type SupervisorJobControlAction =
  | "pause"
  | "resume"
  | "cancel"
  | "steer";

export type SupervisorJobControlDisposition =
  | "eligible"
  | "terminal_unchanged"
  | "already_stopped"
  | "approval_wait_unchanged";

type ExactProvenance = Extract<
  ExactSupervisorJobDecisionProvenance,
  { ok: true }
>;

export type ExactExecutionAuthority = NonNullable<
  Awaited<ReturnType<typeof validateExactWorkAttemptExecutionAuthority>>
>;

export type SupervisorJobControlMemberPlan = {
  job: Doc<"jobs">;
  disposition: SupervisorJobControlDisposition;
  provenance: ExactProvenance;
  attemptNumber: number;
  currentAttempt: Doc<"workAttempts"> | null;
  executionAuthority: ExactExecutionAuthority | null;
  schedulingGroupKey?: string;
};

export type SupervisorJobControlPlan = {
  action: SupervisorJobControlAction;
  missionId: Id<"missions">;
  members: SupervisorJobControlMemberPlan[];
  affectedJobIds: Id<"jobs">[];
};

export type SupervisorJobControlPreflightFailureReason =
  | "supervisor_job_limit"
  | "job_ledger_mismatch"
  | "duplicate_job"
  | "mission_mismatch"
  | "legacy_or_invalid_provenance"
  | "missing_or_ambiguous_decision"
  | "provenance_mismatch"
  | "unsupported_job_status"
  | "invalid_action_status"
  | "terminal_recovery_required"
  | "invalid_attempt_bounds"
  | "missing_attempt_authority"
  | "ambiguous_attempt_authority"
  | "invalid_attempt_authority"
  | "supervisor_integration_requires_reconciliation"
  | "invalid_control_cohort";

export type SupervisorJobControlPreflightResult =
  | { ok: true; plan: SupervisorJobControlPlan }
  | {
      ok: false;
      reason: SupervisorJobControlPreflightFailureReason;
      jobId?: Id<"jobs">;
    };

export type SupervisorJobRuntimePatch = {
  jobId: Id<"jobs">;
  patch: Record<string, unknown>;
};

export type SupervisorJobBatchPatchResult = {
  patchedJobIds: Id<"jobs">[];
  touchedSchedulingGroupKeys: string[];
};

export type SupervisorPauseResumeFailureReason =
  | SupervisorJobControlPreflightFailureReason
  | "invalid_approval_authority"
  | "ambiguous_approval_authority"
  | "invalid_dispatch_authority"
  | "ambiguous_dispatch_authority"
  | "pause_checkpoint_pending"
  | "invalid_delivery_authority"
  | "ambiguous_delivery_authority"
  | "unresolved_provider_effect"
  | "attempt_budget_exhausted"
  | "next_attempt_authority_conflict"
  | "invalid_terminal_authority";

export type DispatchControlDisposition =
  | "none"
  | "supersede"
  | "preserve_claimed"
  | "close_checkpointed_delivery";

export type ResumeControlDisposition =
  | "approval"
  | "delivery"
  | "reuse_attempt"
  | "fresh_attempt";

export type SupervisorPauseResumeMemberPlan = {
  member: SupervisorJobControlMemberPlan;
  approval: Doc<"approvals"> | null;
  dispatchReceipt: Doc<"dispatchReceipts"> | null;
  dispatchDisposition: DispatchControlDisposition;
  deliveryAttempt: Doc<"deliveryAttempts"> | null;
  reviewReceipt: Doc<"reviewReceipts"> | null;
  resumeDisposition?: ResumeControlDisposition;
  resumeAttemptNumber?: number;
  resumeDeliveryGeneration?: number;
};

export type SupervisorPauseResumePlan = {
  control: SupervisorJobControlPlan;
  members: SupervisorPauseResumeMemberPlan[];
};

export type SupervisorPauseResumePreflightResult =
  | { ok: true; plan: SupervisorPauseResumePlan }
  | {
      ok: false;
      reason: SupervisorPauseResumeFailureReason;
      jobId?: Id<"jobs">;
    };

export const TERMINAL_JOB_STATUSES = new Set([
  "done",
  "error",
  "cancelled",
  "needs_input",
]);

const ACTIVE_JOB_STATUSES = new Set([
  "pending",
  "dispatching",
  "running",
  "awaiting_approval",
  "paused",
  "stalled",
  "steering",
]);

export const HARMLESS_INTEGRATION_STATES = new Set([
  "not_applicable",
  "integrated",
  "cancelled",
  "parked",
]);

export const RESOLVED_PROVIDER_EFFECT_OBSERVATIONS = new Set([
  "applied",
  "not_applied",
]);

export const ATTEMPT_REQUIRED_STATUSES = new Set([
  "dispatching",
  "running",
  "paused",
  "stalled",
  "steering",
]);

export const QUEUE_AUTHORITY_FIELDS = new Set([
  "status",
  "nextRunAt",
  "dispatchReady",
  "schedulingBound",
  "priority",
]);

export const FORBIDDEN_GENERIC_BATCH_PATCH_FIELDS = new Set([
  "missionId",
  "supervisorEpoch",
  "supervisorDecisionKey",
  "supervisorJobOrdinal",
  "repo",
  "readonly",
  "missionGroupId",
  "projectGroupId",
  "canonicalProjectId",
  "projectRepository",
  "schedulingGroupKey",
  "schedulingProtocolVersion",
  "schedulingAdmissionId",
  "schedulingBindingDigest",
  "schedulingBound",
  "sourceProvider",
  "sourceBranch",
  "sourceRef",
  "sourceHeadSha",
  "sourceObservedAt",
  "sourceAdmissionDigest",
  "workerBranch",
  "workerLineage",
  "workspaceLineage",
  "retryLineage",
  "integrationBranch",
  "integrationLineage",
  "task",
  "policyTask",
  "steer",
  "acceptanceCriteria",
  "model",
  "reasoningEffort",
  "mcp",
  "toolScope",
  "deliveryMode",
  "risk",
  "approvalRequired",
  "approvalReason",
  "agentId",
  "agentRole",
  "machineClass",
  "triggerMachinePreset",
  "triggerMachineReason",
  "workOrderProtocolVersion",
  "workOrderRevision",
  "workOrderRevisionId",
  "workOrderRevisionDigest",
  "pendingWorkOrderRevisionId",
  "pendingWorkOrderRevisionDigest",
]);

export type DispositionResult =
  | { ok: true; disposition: SupervisorJobControlDisposition }
  | {
      ok: false;
      reason:
        | "unsupported_job_status"
        | "invalid_action_status"
        | "terminal_recovery_required";
    };

export function dispositionFor(
  action: SupervisorJobControlAction,
  status: string,
): DispositionResult {
  if (TERMINAL_JOB_STATUSES.has(status)) {
    return { ok: true, disposition: "terminal_unchanged" };
  }
  if (!ACTIVE_JOB_STATUSES.has(status)) {
    return { ok: false, reason: "unsupported_job_status" };
  }
  if (action === "pause") {
    return {
      ok: true,
      disposition: status === "paused" || status === "stalled"
        ? "already_stopped"
        : "eligible",
    };
  }
  if (action === "resume") {
    if (status === "stalled") {
      return { ok: false, reason: "terminal_recovery_required" };
    }
    if (status === "awaiting_approval") {
      return { ok: true, disposition: "approval_wait_unchanged" };
    }
    return status === "paused"
      ? { ok: true, disposition: "eligible" }
      : { ok: false, reason: "invalid_action_status" };
  }
  if (action === "steer" && status === "stalled") {
    return { ok: false, reason: "terminal_recovery_required" };
  }
  return { ok: true, disposition: "eligible" };
}

