import type { MutationCtx } from "../_generated/server";
import { ensureWorkAttempt, refreshWorkGroupQueueProjection, transitionJobWorkOrderRevision } from "../controlPlane";
import { QUEUE_AUTHORITY_FIELDS, SUPERVISOR_JOB_CONTROL_MAX_JOBS } from "./supervisor-job-control-max-jobs.impl";
import type { SupervisorJobBatchPatchResult, SupervisorJobControlMemberPlan, SupervisorJobRuntimePatch, SupervisorPauseResumePlan } from "./supervisor-job-control-max-jobs.impl";
import { applySupervisorJobRuntimePatchBatch, carriedDeliveryAuthority, invalidatedDeliveryLease } from "./apply-supervisor-job-runtime-patch-batch.impl";

export async function applySupervisorResumeBatch(
  ctx: Pick<MutationCtx, "db">,
  plan: SupervisorPauseResumePlan,
  now = Date.now(),
): Promise<SupervisorJobBatchPatchResult> {
  if (plan.control.action !== "resume") {
    throw new Error("Supervisor resume apply requires a resume preflight");
  }
  const patches: SupervisorJobRuntimePatch[] = [];
  for (const planned of plan.members) {
    const { member } = planned;
    if (member.disposition !== "eligible") continue;
    const currentAttempt = member.currentAttempt;
    if (!currentAttempt || !planned.resumeDisposition) {
      throw new Error("Supervisor resume plan is incomplete");
    }
    let activeDeliveryAttemptId = member.job.activeDeliveryAttemptId;
    let deliveryGeneration = member.job.deliveryGeneration;
    if (planned.resumeDisposition === "delivery") {
      if (
        !planned.deliveryAttempt
        || planned.resumeDeliveryGeneration === undefined
      ) {
        throw new Error("Supervisor delivery resume plan is incomplete");
      }
      const prior = planned.deliveryAttempt;
      deliveryGeneration = planned.resumeDeliveryGeneration;
      activeDeliveryAttemptId = await ctx.db.insert("deliveryAttempts", {
        jobId: member.job._id,
        sourceWorkAttempt: member.attemptNumber,
        generation: deliveryGeneration,
        policy: prior.policy,
        status: "checkpointed",
        parentDeliveryAttemptId: prior._id,
        ...carriedDeliveryAuthority(prior),
        heartbeatAt: now,
        retries: 0,
        cumulativeRetries: Number(prior.cumulativeRetries ?? 0),
        currentStep: prior.currentStep === "receipt" ? "receipt" : "queued",
        retryReason: "resumed by atomic supervisor control",
        createdAt: now,
        updatedAt: now,
      });
    } else if (planned.resumeDisposition === "fresh_attempt") {
      const nextAttempt = planned.resumeAttemptNumber;
      if (nextAttempt === undefined) {
        throw new Error("Supervisor fresh attempt plan is incomplete");
      }
      await ensureWorkAttempt(
        ctx,
        member.job,
        nextAttempt,
        "pending",
        now,
        {
          parentAttempt: member.attemptNumber,
          sourceHeadSha: member.job.sourceHeadSha,
          parentCheckpointHeadSha: currentAttempt.checkpointHeadSha,
        },
        true,
      );
    } else {
      await ctx.db.patch(currentAttempt._id, {
        status: planned.resumeDisposition === "approval"
          ? "awaiting_approval"
          : "queued",
        dispatchId: undefined,
        lastEventAt: now,
      });
    }

    const awaitingApproval = planned.resumeDisposition === "approval";
    const delivery = planned.resumeDisposition === "delivery";
    const attempt = planned.resumeAttemptNumber ?? member.attemptNumber;
    patches.push({
      jobId: member.job._id,
      patch: {
        ...invalidatedDeliveryLease(member.job),
        status: awaitingApproval ? "awaiting_approval" : "pending",
        stage: awaitingApproval ? "approval" : delivery ? "delivery" : "queued",
        progress: awaitingApproval
          ? "resumed — protected approval still required"
          : delivery
            ? "verified delivery resumed — fresh controller generation queued"
            : "resumed by atomic supervisor control",
        attempt,
        startedAt: undefined,
        completedAt: undefined,
        heartbeatAt: now,
        progressAt: now,
        nextRunAt: awaitingApproval ? undefined : now,
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        workerRunId: undefined,
        deliveryRunId: undefined,
        ...(delivery
          ? {
            activeDeliveryAttemptId,
            deliveryGeneration,
          }
          : {}),
      },
    });
  }
  return await applySupervisorJobRuntimePatchBatch(
    ctx,
    plan.control,
    patches,
  );
}

/**
 * Append and activate one steered work order under batch side-effect rules.
 * Attempt and approval transitions remain the outer mutation's responsibility.
 */
export async function transitionSupervisorJobWorkOrderRevision(
  ctx: Pick<MutationCtx, "db">,
  member: SupervisorJobControlMemberPlan,
  changes: Record<string, unknown>,
  statePatch: Record<string, unknown>,
) {
  if (member.disposition !== "eligible") {
    throw new Error("Only an eligible supervisor job may be revised");
  }
  const revised = await transitionJobWorkOrderRevision(
    ctx,
    member.job,
    changes,
    statePatch,
    {
      supervisorSignal: "suppress",
      queueRefresh: "deferred",
    },
  );
  return {
    job: revised,
    queueRefreshRequired: Object.keys(statePatch).some((field) =>
      QUEUE_AUTHORITY_FIELDS.has(field)
    ),
    schedulingGroupKey: member.schedulingGroupKey,
  };
}

/**
 * Rebuild each touched queue projection once. Empty/evidence-only group keys
 * never enter the list; a missing or ambiguous admitted group fails the outer
 * transaction rather than committing stale scheduling truth.
 */
export async function refreshSupervisorJobControlGroups(
  ctx: Pick<MutationCtx, "db">,
  groupKeys: readonly string[],
  now = Date.now(),
): Promise<string[]> {
  if (groupKeys.length > SUPERVISOR_JOB_CONTROL_MAX_JOBS) {
    throw new Error("Supervisor queue refresh exceeds its bounded limit");
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of groupKeys) {
    const groupKey = raw.trim();
    if (!groupKey || groupKey.length > 1_200) {
      throw new Error("Supervisor queue refresh contains an invalid group");
    }
    if (seen.has(groupKey)) continue;
    seen.add(groupKey);
    unique.push(groupKey);
  }
  for (const groupKey of unique) {
    const refreshed = await refreshWorkGroupQueueProjection(
      ctx,
      groupKey,
      now,
    );
    if (!refreshed) {
      throw new Error(
        "Supervisor queue refresh requires one exact scheduling group",
      );
    }
  }
  return unique;
}

