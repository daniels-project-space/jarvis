import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { RESOLVED_PROVIDER_EFFECT_OBSERVATIONS } from "./supervisor-job-control-max-jobs.impl";
import type { DispatchControlDisposition, SupervisorJobControlMemberPlan } from "./supervisor-job-control-max-jobs.impl";
import { dispatchReceiptMatchesJob } from "./preflight-supervisor-job-control-batch.impl";

export async function exactDispatchReceipt(
  ctx: Pick<MutationCtx, "db">,
  member: SupervisorJobControlMemberPlan,
): Promise<
  | { ok: true; receipt: Doc<"dispatchReceipts"> | null }
  | {
      ok: false;
      reason: "invalid_dispatch_authority" | "ambiguous_dispatch_authority";
    }
> {
  const { job, attemptNumber } = member;
  const hasAnyIdentity = Boolean(
    job.dispatchReceiptId
    || job.dispatchReceiptDigest
    || job.dispatchPayloadDigest
    || job.dispatchGeneration !== undefined
    || job.dispatchPhase
    || job.dispatchId,
  );
  if (!hasAnyIdentity) return { ok: true, receipt: null };
  if (
    !job.dispatchReceiptId
    || typeof job.dispatchReceiptDigest !== "string"
    || typeof job.dispatchPayloadDigest !== "string"
    || !Number.isSafeInteger(job.dispatchGeneration)
    || Number(job.dispatchGeneration) < 1
    || typeof job.dispatchPhase !== "string"
  ) {
    return { ok: false, reason: "invalid_dispatch_authority" };
  }
  const rows = await ctx.db
    .query("dispatchReceipts")
    .withIndex("by_job_generation", (q) =>
      q
        .eq("jobId", job._id)
        .eq("generation", Number(job.dispatchGeneration))
    )
    .take(2);
  if (rows.length > 1) {
    return { ok: false, reason: "ambiguous_dispatch_authority" };
  }
  if (
    rows.length !== 1
    || String(rows[0]._id) !== String(job.dispatchReceiptId)
    || !dispatchReceiptMatchesJob(rows[0], job, attemptNumber)
  ) {
    return { ok: false, reason: "invalid_dispatch_authority" };
  }
  return { ok: true, receipt: rows[0] };
}

export function deliveryHasUnresolvedProviderEffect(
  delivery: Doc<"deliveryAttempts">,
): boolean {
  const effects = delivery.effects ?? [];
  const seen = new Set<string>();
  for (const effect of effects) {
    if (
      seen.has(effect.effectId)
      || !RESOLVED_PROVIDER_EFFECT_OBSERVATIONS.has(
        String(effect.observation ?? ""),
      )
      || !Number.isSafeInteger(effect.observedAt)
      || Number(effect.observedAt) < Number(effect.preparedAt)
    ) {
      return true;
    }
    seen.add(effect.effectId);
  }
  if (delivery.preparedEffectId === undefined) {
    return delivery.providerObservation !== undefined
      || delivery.providerObservedAt !== undefined;
  }
  const prepared = effects.filter((effect) =>
    effect.effectId === delivery.preparedEffectId
  );
  return (
    prepared.length !== 1
    || prepared[0].effectKind !== delivery.preparedEffectKind
    || prepared[0].observation !== delivery.providerObservation
    || prepared[0].observedAt !== delivery.providerObservedAt
    || !RESOLVED_PROVIDER_EFFECT_OBSERVATIONS.has(
      String(delivery.providerObservation ?? ""),
    )
  );
}

function deliveryAuthorityMatches(
  delivery: Doc<"deliveryAttempts">,
  review: Doc<"reviewReceipts">,
  member: SupervisorJobControlMemberPlan,
): boolean {
  const { job, attemptNumber, executionAuthority } = member;
  if (!executionAuthority) return false;
  return (
    String(delivery.jobId) === String(job._id)
    && delivery.sourceWorkAttempt === attemptNumber
    && delivery.generation === job.deliveryGeneration
    && String(delivery.reviewReceiptId) === String(job.reviewReceiptId)
    && delivery.reviewReceiptDigest === job.reviewReceiptDigest
    && delivery.integrationAttemptId === undefined
    && review.jobId === job._id
    && review.attempt === attemptNumber
    && review.receiptDigest === job.reviewReceiptDigest
    && review.authorityDigest === executionAuthority.authorityDigest
    && review.schedulingBindingDigest
      === executionAuthority.schedulingBindingDigest
    && String(review.workOrderRevisionId)
      === String(executionAuthority.workOrderRevisionId)
    && review.workOrderRevision === executionAuthority.workOrderRevision
    && review.workOrderRevisionDigest
      === executionAuthority.workOrderRevisionDigest
    && delivery.authorityDigest === review.authorityDigest
    && delivery.schedulingBindingDigest === review.schedulingBindingDigest
    && String(delivery.workOrderRevisionId)
      === String(review.workOrderRevisionId)
    && delivery.workOrderRevision === review.workOrderRevision
    && delivery.workOrderRevisionDigest === review.workOrderRevisionDigest
  );
}

export async function exactDeliveryAuthority(
  ctx: Pick<MutationCtx, "db">,
  member: SupervisorJobControlMemberPlan,
): Promise<
  | {
      ok: true;
      delivery: Doc<"deliveryAttempts"> | null;
      review: Doc<"reviewReceipts"> | null;
    }
  | {
      ok: false;
      reason:
        | "invalid_delivery_authority"
        | "ambiguous_delivery_authority"
        | "unresolved_provider_effect";
    }
> {
  const { job, attemptNumber } = member;
  const hasDeliveryProjection = Boolean(
    job.activeDeliveryAttemptId
    || job.deliveryRunId
    || job.deliveryStatus
    || job.deliveryLeaseOwner
    || job.deliveryLeaseToken
    || job.deliveryLeaseUntil
    || job.dispatchPhase === "delivery"
    || job.reviewReceiptId
    || job.reviewReceiptDigest
    || job.verificationVerdict === "pass"
    || job.deliveryGeneration !== undefined,
  );
  if (!hasDeliveryProjection) {
    return { ok: true, delivery: null, review: null };
  }
  if (
    !job.activeDeliveryAttemptId
    || !job.reviewReceiptId
    || typeof job.reviewReceiptDigest !== "string"
    || job.verificationVerdict !== "pass"
    || !Number.isSafeInteger(job.deliveryGeneration)
    || Number(job.deliveryGeneration) < 1
  ) {
    return { ok: false, reason: "invalid_delivery_authority" };
  }
  const [deliveries, reviews] = await Promise.all([
    ctx.db
      .query("deliveryAttempts")
      .withIndex("by_job_source_generation", (q) =>
        q
          .eq("jobId", job._id)
          .eq("sourceWorkAttempt", attemptNumber)
          .eq("generation", Number(job.deliveryGeneration))
      )
      .take(2),
    ctx.db
      .query("reviewReceipts")
      .withIndex("by_job_attempt_digest", (q) =>
        q
          .eq("jobId", job._id)
          .eq("attempt", attemptNumber)
          .eq("receiptDigest", job.reviewReceiptDigest!)
      )
      .take(2),
  ]);
  if (deliveries.length > 1 || reviews.length > 1) {
    return { ok: false, reason: "ambiguous_delivery_authority" };
  }
  const delivery = deliveries[0];
  const review = reviews[0];
  if (
    !delivery
    || !review
    || String(delivery._id) !== String(job.activeDeliveryAttemptId)
    || String(review._id) !== String(job.reviewReceiptId)
    || !deliveryAuthorityMatches(delivery, review, member)
  ) {
    return { ok: false, reason: "invalid_delivery_authority" };
  }
  const anyJobLease = Boolean(
    job.deliveryLeaseOwner
    || job.deliveryLeaseToken
    || job.deliveryLeaseUntil,
  );
  const anyDeliveryLease = Boolean(
    delivery.leaseOwner
    || delivery.leaseToken
    || delivery.leaseUntil,
  );
  if (
    delivery.dispatchId !== job.dispatchId
    || delivery.deliveryRunId !== job.deliveryRunId
    || (
      anyJobLease !== anyDeliveryLease
    )
    || (
      anyJobLease
      && (
        delivery.leaseOwner !== job.deliveryLeaseOwner
        || delivery.leaseToken !== job.deliveryLeaseToken
        || delivery.leaseVersion !== job.deliveryLeaseVersion
        || delivery.leaseUntil !== job.deliveryLeaseUntil
      )
    )
  ) {
    return { ok: false, reason: "invalid_delivery_authority" };
  }
  if (deliveryHasUnresolvedProviderEffect(delivery)) {
    return { ok: false, reason: "unresolved_provider_effect" };
  }
  return { ok: true, delivery, review };
}

export function dispatchDispositionForPause(
  member: SupervisorJobControlMemberPlan,
  receipt: Doc<"dispatchReceipts"> | null,
  delivery: Doc<"deliveryAttempts"> | null,
): DispatchControlDisposition | null {
  const status = String(member.job.status);
  if (!receipt) {
    return ["dispatching", "running", "steering"].includes(status)
      ? null
      : "none";
  }
  if (["reserved", "reconciling"].includes(receipt.status)) {
    return "supersede";
  }
  if (["running", "steering"].includes(status)) {
    if (
      receipt.status !== "claimed"
      || typeof member.job.workerRunId !== "string"
      || receipt.workerRunId !== member.job.workerRunId
      || receipt.dispatchId !== member.job.dispatchId
    ) {
      return null;
    }
    return delivery
      ? "close_checkpointed_delivery"
      : "preserve_claimed";
  }
  return ["closed", "superseded"].includes(receipt.status) ? "none" : null;
}

