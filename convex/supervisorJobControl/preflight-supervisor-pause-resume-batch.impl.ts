import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { readExactWorkAttempt } from "../controlPlane";
import { FORBIDDEN_GENERIC_BATCH_PATCH_FIELDS } from "./supervisor-job-control-max-jobs.impl";
import type { ResumeControlDisposition, SupervisorPauseResumeMemberPlan, SupervisorPauseResumePreflightResult } from "./supervisor-job-control-max-jobs.impl";
import { exactPendingApproval, pauseResumeFailure, preflightSupervisorJobControlBatch } from "./preflight-supervisor-job-control-batch.impl";
import { exactSupervisorRecoveryLineageIsValid, terminalMemberAuthorityIsValid } from "./exact-supervisor-recovery-lineage-is-valid.impl";
import { dispatchDispositionForPause, exactDeliveryAuthority, exactDispatchReceipt } from "./exact-dispatch-receipt.impl";
import { dispatchIsClosedForResume } from "./dispatch-is-closed-for-resume.impl";

export async function preflightSupervisorPauseResumeBatch(
  ctx: Pick<MutationCtx, "db">,
  args: {
    missionId: Id<"missions">;
    action: "pause" | "resume";
    jobs: readonly Doc<"jobs">[];
    expectedTotalJobs: number;
    targetJobIds?: readonly Id<"jobs">[];
  },
): Promise<SupervisorPauseResumePreflightResult> {
  const preflight = await preflightSupervisorJobControlBatch(ctx, {
    missionId: args.missionId,
    action: args.action,
    jobs: args.jobs,
    expectedTotalJobs: args.expectedTotalJobs,
    ...(args.action === "resume"
      ? { targetJobIds: args.targetJobIds ?? [] }
      : {}),
  });
  if (!preflight.ok) {
    return pauseResumeFailure(preflight.reason, args.jobs.find((job) =>
      String(job._id) === String(preflight.jobId ?? "")
    ));
  }
  if (
    preflight.plan.members.some((member) =>
      member.disposition === "terminal_unchanged"
    )
    && !await exactSupervisorRecoveryLineageIsValid(
      ctx,
      args.missionId,
      preflight.plan.members,
    )
  ) {
    return pauseResumeFailure("invalid_terminal_authority");
  }

  const members: SupervisorPauseResumeMemberPlan[] = [];
  for (const member of preflight.plan.members) {
    if (
      member.disposition === "terminal_unchanged"
      && !await terminalMemberAuthorityIsValid(ctx, member)
    ) {
      return pauseResumeFailure("invalid_terminal_authority", member.job);
    }
    if (member.disposition !== "eligible") {
      members.push({
        member,
        approval: null,
        dispatchReceipt: null,
        dispatchDisposition: "none",
        deliveryAttempt: null,
        reviewReceipt: null,
      });
      continue;
    }
    const approval = await exactPendingApproval(ctx, member.job);
    if (!approval.ok) {
      return pauseResumeFailure(approval.reason, member.job);
    }
    const delivery = await exactDeliveryAuthority(ctx, member);
    if (!delivery.ok) {
      return pauseResumeFailure(delivery.reason, member.job);
    }
    const dispatch = await exactDispatchReceipt(ctx, member);
    if (!dispatch.ok) {
      return pauseResumeFailure(dispatch.reason, member.job);
    }
    if (
      !Number.isSafeInteger(Number(member.job.deliveryLeaseVersion ?? 0))
      || Number(member.job.deliveryLeaseVersion ?? 0) < 0
      || Number(member.job.deliveryLeaseVersion ?? 0)
        >= Number.MAX_SAFE_INTEGER
      || (
        delivery.delivery?.leaseVersion !== undefined
        && (
          !Number.isSafeInteger(delivery.delivery.leaseVersion)
          || delivery.delivery.leaseVersion < 0
          || delivery.delivery.leaseVersion >= Number.MAX_SAFE_INTEGER
        )
      )
    ) {
      return pauseResumeFailure("invalid_delivery_authority", member.job);
    }

    if (args.action === "pause") {
      if (
        delivery.delivery
        && (
          (member.job.status === "running"
            && delivery.delivery.status !== "running")
          || (
            member.job.status !== "running"
            && delivery.delivery.status !== "checkpointed"
          )
        )
      ) {
        return pauseResumeFailure("invalid_delivery_authority", member.job);
      }
      const dispatchDisposition = dispatchDispositionForPause(
        member,
        dispatch.receipt,
        delivery.delivery,
      );
      if (!dispatchDisposition) {
        return pauseResumeFailure("invalid_dispatch_authority", member.job);
      }
      members.push({
        member,
        approval: approval.approval,
        dispatchReceipt: dispatch.receipt,
        dispatchDisposition,
        deliveryAttempt: delivery.delivery,
        reviewReceipt: delivery.review,
      });
      continue;
    }

    if (!member.currentAttempt) {
      return pauseResumeFailure("missing_attempt_authority", member.job);
    }
    if (
      delivery.delivery
      && delivery.delivery.status !== "checkpointed"
    ) {
      return pauseResumeFailure("invalid_delivery_authority", member.job);
    }
    if (!dispatchIsClosedForResume(member, dispatch.receipt)) {
      return pauseResumeFailure("pause_checkpoint_pending", member.job);
    }
    let resumeDisposition: ResumeControlDisposition;
    let resumeAttemptNumber = member.attemptNumber;
    let resumeDeliveryGeneration: number | undefined;
    if (delivery.delivery) {
      resumeDisposition = "delivery";
      resumeDeliveryGeneration = delivery.delivery.generation + 1;
      if (!Number.isSafeInteger(resumeDeliveryGeneration)) {
        return pauseResumeFailure("invalid_delivery_authority", member.job);
      }
      const nextDeliveries = await ctx.db
        .query("deliveryAttempts")
        .withIndex("by_job_source_generation", (q) =>
          q
            .eq("jobId", member.job._id)
            .eq("sourceWorkAttempt", member.attemptNumber)
            .eq("generation", resumeDeliveryGeneration!)
        )
        .take(2);
      if (nextDeliveries.length !== 0) {
        return pauseResumeFailure(
          nextDeliveries.length > 1
            ? "ambiguous_delivery_authority"
            : "invalid_delivery_authority",
          member.job,
        );
      }
    } else if (approval.approval) {
      if (
        member.currentAttempt.workerRunId
        || member.currentAttempt.sessionId
        || member.currentAttempt.launchedAt
      ) {
        return pauseResumeFailure("invalid_approval_authority", member.job);
      }
      resumeDisposition = "approval";
    } else {
      const launched = Boolean(
        member.currentAttempt.workerRunId
        || member.currentAttempt.sessionId
        || member.currentAttempt.launchedAt,
      );
      if (launched) {
        if (
          member.currentAttempt.status !== "paused"
          || !member.currentAttempt.completedAt
        ) {
          return pauseResumeFailure("pause_checkpoint_pending", member.job);
        }
        resumeAttemptNumber = member.attemptNumber + 1;
        if (resumeAttemptNumber > Number(member.job.maxAttempts ?? 12)) {
          return pauseResumeFailure("attempt_budget_exhausted", member.job);
        }
        const nextAttempt = await readExactWorkAttempt(
          ctx,
          member.job._id,
          resumeAttemptNumber,
        );
        if (nextAttempt.kind !== "missing") {
          return pauseResumeFailure(
            nextAttempt.kind === "ambiguous"
              ? "ambiguous_attempt_authority"
              : "next_attempt_authority_conflict",
            member.job,
          );
        }
        resumeDisposition = "fresh_attempt";
      } else {
        if (
          member.currentAttempt.status !== "paused"
          || member.currentAttempt.completedAt
        ) {
          return pauseResumeFailure("invalid_attempt_authority", member.job);
        }
        resumeDisposition = "reuse_attempt";
      }
    }
    members.push({
      member,
      approval: approval.approval,
      dispatchReceipt: dispatch.receipt,
      dispatchDisposition: "none",
      deliveryAttempt: delivery.delivery,
      reviewReceipt: delivery.review,
      resumeDisposition,
      resumeAttemptNumber,
      resumeDeliveryGeneration,
    });
  }
  return {
    ok: true,
    plan: {
      control: preflight.plan,
      members,
    },
  };
}

export function assertGenericPatchIsSafe(patch: Record<string, unknown>): void {
  const fields = Object.keys(patch);
  if (fields.length === 0) {
    throw new Error("Supervisor batch job patch cannot be empty");
  }
  if (fields.some((field) => FORBIDDEN_GENERIC_BATCH_PATCH_FIELDS.has(field))) {
    throw new Error(
      "Supervisor batch authority fields require their dedicated transition",
    );
  }
}

