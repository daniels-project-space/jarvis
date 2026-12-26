import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { ensureWorkAttempt, patchJobWithRuntimeForSupervisorBatch } from "../controlPlane";
import { SUPERVISOR_JOB_CONTROL_MAX_JOBS } from "./supervisor-job-control-max-jobs.impl";
import type { SupervisorJobBatchPatchResult, SupervisorJobControlPlan, SupervisorJobRuntimePatch, SupervisorPauseResumePlan } from "./supervisor-job-control-max-jobs.impl";
import { assertGenericPatchIsSafe } from "./preflight-supervisor-pause-resume-batch.impl";

/**
 * Patch every eligible preflight member exactly once, suppressing per-job
 * supervisor wakes and queue rebuilds. The outer mutation must first commit
 * attempt/delivery/approval/receipt changes required by its action, then call
 * `refreshSupervisorJobControlGroups` once with the returned group keys.
 */
export async function applySupervisorJobRuntimePatchBatch(
  ctx: Pick<MutationCtx, "db">,
  plan: SupervisorJobControlPlan,
  patches: readonly SupervisorJobRuntimePatch[],
): Promise<SupervisorJobBatchPatchResult> {
  if (
    plan.members.length > SUPERVISOR_JOB_CONTROL_MAX_JOBS
    || patches.length > SUPERVISOR_JOB_CONTROL_MAX_JOBS
  ) {
    throw new Error("Supervisor job control batch exceeds its bounded limit");
  }
  const eligible = new Map(
    plan.members
      .filter((member) => member.disposition === "eligible")
      .map((member) => [String(member.job._id), member]),
  );
  if (patches.length !== eligible.size) {
    throw new Error(
      "Supervisor batch must patch every eligible job exactly once",
    );
  }

  const patched = new Set<string>();
  const patchedJobIds: Id<"jobs">[] = [];
  const touchedGroups = new Set<string>();
  for (const operation of patches) {
    const key = String(operation.jobId);
    const member = eligible.get(key);
    if (!member || patched.has(key)) {
      throw new Error("Supervisor batch patch membership is invalid");
    }
    assertGenericPatchIsSafe(operation.patch);
    const result = await patchJobWithRuntimeForSupervisorBatch(
      ctx,
      member.job,
      operation.patch,
    );
    patched.add(key);
    patchedJobIds.push(member.job._id);
    if (
      result.queueRefreshRequired
      && result.schedulingGroupKey
    ) {
      touchedGroups.add(result.schedulingGroupKey);
    }
  }
  return {
    patchedJobIds,
    touchedSchedulingGroupKeys: [...touchedGroups],
  };
}

export function invalidatedDeliveryLease(job: Doc<"jobs">) {
  return {
    deliveryLeaseVersion: Number(job.deliveryLeaseVersion ?? 0) + 1,
    deliveryLeaseOwner: undefined,
    deliveryLeaseToken: undefined,
    deliveryLeaseUntil: undefined,
  };
}

export function carriedDeliveryAuthority(delivery: Doc<"deliveryAttempts">) {
  return {
    authorityDigest: delivery.authorityDigest,
    schedulingBindingDigest: delivery.schedulingBindingDigest,
    workOrderRevisionId: delivery.workOrderRevisionId,
    workOrderRevision: delivery.workOrderRevision,
    workOrderRevisionDigest: delivery.workOrderRevisionDigest,
    canonicalProjectId: delivery.canonicalProjectId,
    repository: delivery.repository,
    missionGroupId: delivery.missionGroupId,
    integrationAttemptId: delivery.integrationAttemptId,
    reviewReceiptId: delivery.reviewReceiptId,
    reviewReceiptDigest: delivery.reviewReceiptDigest,
    reviewKeyId: delivery.reviewKeyId,
    reviewLineage: delivery.reviewLineage,
    reviewedHeadSha: delivery.reviewedHeadSha,
    reviewedBaseSha: delivery.reviewedBaseSha,
    reviewedHeadTreeSha: delivery.reviewedHeadTreeSha,
    reviewedDiffSha256: delivery.reviewedDiffSha256,
    observedPullRequestHead: delivery.observedPullRequestHead,
    observedPullRequestBase: delivery.observedPullRequestBase,
    pullRequestNumber: delivery.pullRequestNumber,
    pullRequestUrl: delivery.pullRequestUrl,
    pullRequestNodeId: delivery.pullRequestNodeId,
    pullRequestDraft: delivery.pullRequestDraft,
    preparedEffectId: delivery.preparedEffectId,
    preparedEffectKind: delivery.preparedEffectKind,
    preparedEffectAt: delivery.preparedEffectAt,
    providerObservation: delivery.providerObservation,
    providerObservedAt: delivery.providerObservedAt,
    effects: delivery.effects,
    mergeCommitSha: delivery.mergeCommitSha,
    outcome: delivery.outcome,
  };
}

export async function applySupervisorPauseBatch(
  ctx: Pick<MutationCtx, "db">,
  plan: SupervisorPauseResumePlan,
  now = Date.now(),
): Promise<SupervisorJobBatchPatchResult> {
  if (plan.control.action !== "pause") {
    throw new Error("Supervisor pause apply requires a pause preflight");
  }
  const patches: SupervisorJobRuntimePatch[] = [];
  for (const planned of plan.members) {
    const { member } = planned;
    if (member.disposition !== "eligible") continue;
    const attempt = member.currentAttempt ?? await ensureWorkAttempt(
      ctx,
      member.job,
      member.attemptNumber,
      String(member.job.status),
      now,
      {},
      true,
    );
    if (!planned.deliveryAttempt) {
      await ctx.db.patch(attempt._id, {
        status: "paused",
        ...(planned.dispatchDisposition === "preserve_claimed"
          ? {}
          : { dispatchId: undefined }),
        lastEventAt: now,
      });
    }
    if (
      planned.dispatchReceipt
      && planned.dispatchDisposition === "supersede"
    ) {
      await ctx.db.patch(planned.dispatchReceipt._id, {
        status: "superseded",
        closeReason: "supervisor pause superseded unclaimed dispatch",
        leaseUntil: undefined,
        closedAt: now,
        updatedAt: now,
      });
    }
    if (
      planned.dispatchReceipt
      && planned.dispatchDisposition === "close_checkpointed_delivery"
    ) {
      await ctx.db.patch(planned.dispatchReceipt._id, {
        status: "closed",
        closeReason: "supervisor pause checkpointed verified delivery",
        leaseUntil: undefined,
        closedAt: now,
        updatedAt: now,
      });
    }
    if (planned.deliveryAttempt) {
      await ctx.db.patch(planned.deliveryAttempt._id, {
        status: "checkpointed",
        retryReason: "paused by atomic supervisor control",
        dispatchId: undefined,
        deliveryRunId: undefined,
        leaseOwner: undefined,
        leaseToken: undefined,
        leaseUntil: undefined,
        heartbeatAt: now,
        updatedAt: now,
      });
    }
    const preserveClaimed =
      planned.dispatchDisposition === "preserve_claimed";
    patches.push({
      jobId: member.job._id,
      patch: {
        ...invalidatedDeliveryLease(member.job),
        status: "paused",
        stage: "paused",
        progress: "paused by atomic supervisor control",
        nextRunAt: undefined,
        heartbeatAt: now,
        ...(preserveClaimed
          ? {}
          : {
            dispatchId: undefined,
            dispatchLeaseUntil: undefined,
            workerRunId: undefined,
            deliveryRunId: undefined,
          }),
      },
    });
  }
  return await applySupervisorJobRuntimePatchBatch(
    ctx,
    plan.control,
    patches,
  );
}

