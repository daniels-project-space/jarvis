import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { readExactWorkAttempt, validateExactWorkAttemptExecutionAuthority } from "../controlPlane";
import { readExactSupervisorJobDecisionProvenance, type SupervisorDecisionProvenanceCache } from "../missionSupervisorWake";
import { ATTEMPT_REQUIRED_STATUSES, HARMLESS_INTEGRATION_STATES, SUPERVISOR_JOB_CONTROL_MAX_JOBS, TERMINAL_JOB_STATUSES, dispositionFor } from "./supervisor-job-control-max-jobs.impl";
import type { DispositionResult, ExactExecutionAuthority, SupervisorJobControlAction, SupervisorJobControlMemberPlan, SupervisorJobControlPreflightFailureReason, SupervisorJobControlPreflightResult, SupervisorPauseResumeFailureReason, SupervisorPauseResumePreflightResult } from "./supervisor-job-control-max-jobs.impl";

function scopedDispositionFor(
  action: SupervisorJobControlAction,
  status: string,
  targeted: boolean,
  hasTargetScope: boolean,
): DispositionResult {
  if (!hasTargetScope || action !== "resume" || targeted) {
    return dispositionFor(action, status);
  }
  if (TERMINAL_JOB_STATUSES.has(status)) {
    return { ok: true, disposition: "terminal_unchanged" };
  }
  if (status === "paused" || status === "stalled") {
    return { ok: true, disposition: "already_stopped" };
  }
  return { ok: false, reason: "invalid_action_status" };
}

function hasMeaningfulIntegrationControl(job: Doc<"jobs">): boolean {
  if (job.integrationAttemptId) {
    return true;
  }
  if (typeof job.integrationState !== "string") {
    return false;
  }
  const integrationState = job.integrationState.trim();
  return (
    integrationState.length > 0
    && !HARMLESS_INTEGRATION_STATES.has(integrationState)
  );
}

function failure(
  reason: SupervisorJobControlPreflightFailureReason,
  job?: Doc<"jobs">,
): SupervisorJobControlPreflightResult {
  return { ok: false, reason, jobId: job?._id };
}

/**
 * Validate a bounded mission job ledger without performing any writes.
 *
 * This deliberately stops before delivery, approval, terminal-receipt, and
 * pause-cohort semantics. Those need the outer control receipt/state wiring
 * before they can be applied truthfully. The returned documents are intended
 * to be consumed in the same Convex mutation and consistent transaction view.
 */
export async function preflightSupervisorJobControlBatch(
  ctx: Pick<MutationCtx, "db">,
  args: {
    missionId: Id<"missions">;
    action: SupervisorJobControlAction;
    jobs: readonly Doc<"jobs">[];
    expectedTotalJobs?: number;
    targetJobIds?: readonly Id<"jobs">[];
  },
): Promise<SupervisorJobControlPreflightResult> {
  if (args.jobs.length > SUPERVISOR_JOB_CONTROL_MAX_JOBS) {
    return failure("supervisor_job_limit");
  }
  if (
    args.expectedTotalJobs !== undefined
    && (
      !Number.isSafeInteger(args.expectedTotalJobs)
      || args.expectedTotalJobs < 0
      || args.expectedTotalJobs !== args.jobs.length
    )
  ) {
    return failure("job_ledger_mismatch");
  }
  if (
    args.targetJobIds
    && args.targetJobIds.length > SUPERVISOR_JOB_CONTROL_MAX_JOBS
  ) {
    return failure("supervisor_job_limit");
  }
  const targetJobIds = new Set(
    (args.targetJobIds ?? []).map((jobId) => String(jobId)),
  );
  if (
    args.targetJobIds
    && targetJobIds.size !== args.targetJobIds.length
  ) {
    return failure("invalid_control_cohort");
  }

  const seen = new Set<string>();
  const members: SupervisorJobControlMemberPlan[] = [];
  const decisionCache: SupervisorDecisionProvenanceCache = new Map();

  for (const job of args.jobs) {
    const jobKey = String(job._id);
    if (seen.has(jobKey)) return failure("duplicate_job", job);
    seen.add(jobKey);
    if (String(job.missionId ?? "") !== String(args.missionId)) {
      return failure("mission_mismatch", job);
    }

    const provenance = await readExactSupervisorJobDecisionProvenance(
      ctx,
      job,
      decisionCache,
    );
    if (!provenance.ok) return failure(provenance.reason, job);
    if (String(provenance.missionId) !== String(args.missionId)) {
      return failure("provenance_mismatch", job);
    }

    const disposition = scopedDispositionFor(
      args.action,
      String(job.status),
      targetJobIds.has(jobKey),
      args.targetJobIds !== undefined,
    );
    if (!disposition.ok) return failure(disposition.reason, job);

    const attemptNumber = Number(job.attempt ?? 1);
    const maxAttempts = Number(job.maxAttempts ?? 12);
    if (
      !Number.isSafeInteger(attemptNumber)
      || attemptNumber < 1
      || !Number.isSafeInteger(maxAttempts)
      || maxAttempts < attemptNumber
    ) {
      return failure("invalid_attempt_bounds", job);
    }

    let currentAttempt: Doc<"workAttempts"> | null = null;
    let executionAuthority: ExactExecutionAuthority | null = null;
    if (
      disposition.disposition !== "terminal_unchanged"
      && disposition.disposition !== "approval_wait_unchanged"
    ) {
      if (
        disposition.disposition === "eligible"
        && hasMeaningfulIntegrationControl(job)
      ) {
        return failure(
          "supervisor_integration_requires_reconciliation",
          job,
        );
      }
      const attempt = await readExactWorkAttempt(
        ctx,
        job._id,
        attemptNumber,
      );
      if (attempt.kind === "ambiguous") {
        return failure("ambiguous_attempt_authority", job);
      }
      if (attempt.kind === "missing") {
        if (ATTEMPT_REQUIRED_STATUSES.has(String(job.status))) {
          return failure("missing_attempt_authority", job);
        }
      } else {
        currentAttempt = attempt.attempt;
        executionAuthority = await validateExactWorkAttemptExecutionAuthority(
          ctx,
          job,
          currentAttempt,
        );
        if (!executionAuthority) {
          return failure("invalid_attempt_authority", job);
        }
      }
    }

    members.push({
      job,
      disposition: disposition.disposition,
      provenance,
      attemptNumber,
      currentAttempt,
      executionAuthority,
      schedulingGroupKey: typeof job.schedulingGroupKey === "string"
        && job.schedulingGroupKey
        ? job.schedulingGroupKey
      : undefined,
    });
  }
  if (
    args.targetJobIds
    && [...targetJobIds].some((jobId) => !seen.has(jobId))
  ) {
    return failure("invalid_control_cohort");
  }

  return {
    ok: true,
    plan: {
      action: args.action,
      missionId: args.missionId,
      members,
      affectedJobIds: members
        .filter((member) => member.disposition === "eligible")
        .map((member) => member.job._id),
    },
  };
}

export function pauseResumeFailure(
  reason: SupervisorPauseResumeFailureReason,
  job?: Doc<"jobs">,
): SupervisorPauseResumePreflightResult {
  return { ok: false, reason, jobId: job?._id };
}

export async function exactPendingApproval(
  ctx: Pick<MutationCtx, "db">,
  job: Doc<"jobs">,
): Promise<
  | { ok: true; approval: Doc<"approvals"> | null }
  | {
      ok: false;
      reason: "invalid_approval_authority" | "ambiguous_approval_authority";
    }
> {
  const expectsPending =
    job.approvalRequired === true && job.approvalStatus === "pending";
  if (job.status === "awaiting_approval" && !expectsPending) {
    return { ok: false, reason: "invalid_approval_authority" };
  }
  const rows = await ctx.db
    .query("approvals")
    .withIndex("by_job_status", (q) =>
      q
        .eq("jobId", String(job._id))
        .eq("status", "pending")
    )
    .take(2);
  if (rows.length > 1) {
    return { ok: false, reason: "ambiguous_approval_authority" };
  }
  if (!expectsPending) {
    return rows.length === 0
      ? { ok: true, approval: null }
      : { ok: false, reason: "invalid_approval_authority" };
  }
  if (rows.length !== 1) {
    return { ok: false, reason: "invalid_approval_authority" };
  }
  return { ok: true, approval: rows[0] };
}

export function dispatchReceiptMatchesJob(
  receipt: Doc<"dispatchReceipts">,
  job: Doc<"jobs">,
  attemptNumber: number,
): boolean {
  return (
    String(receipt.jobId) === String(job._id)
    && receipt.attempt === attemptNumber
    && receipt.generation === job.dispatchGeneration
    && receipt.phase === job.dispatchPhase
    && receipt.receiptDigest === job.dispatchReceiptDigest
    && receipt.payloadDigest === job.dispatchPayloadDigest
    && (
      job.dispatchId === undefined
      || receipt.dispatchId === job.dispatchId
    )
  );
}

