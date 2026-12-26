import type { MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import type { ExactAttemptExecutionAuthority, StoredSupervisorFleetMember } from "./ensure-attempt.impl";

export async function exactManifestDelivery(
  ctx: Pick<MutationCtx, "db">,
  job: Doc<"jobs">,
  execution: ExactAttemptExecutionAuthority,
  member: StoredSupervisorFleetMember,
  state: "pending" | "offered" | "running",
): Promise<boolean> {
  if (member.phase === "specialist") {
    return !job.activeDeliveryAttemptId
      && !job.reviewReceiptId
      && !job.reviewReceiptDigest
      && member.deliveryAttemptId === undefined
      && member.deliverySourceWorkAttempt === undefined
      && member.deliveryGeneration === undefined
      && member.reviewReceiptId === undefined
      && member.reviewReceiptDigest === undefined
      && (
        state === "running"
          ? execution.attempt.status === "running"
            && execution.attempt.dispatchId === job.dispatchId
            && execution.attempt.workerRunId === job.workerRunId
          : !execution.attempt.dispatchId
            && !execution.attempt.workerRunId
            && !execution.attempt.sessionId
            && !execution.attempt.launchedAt
            && !execution.attempt.completedAt
            && ["pending", "queued"].includes(execution.attempt.status)
      );
  }
  if (
    job.verificationVerdict !== "pass"
    || !member.deliveryAttemptId
    || !member.reviewReceiptId
    || typeof member.reviewReceiptDigest !== "string"
    || !Number.isSafeInteger(member.deliverySourceWorkAttempt)
    || !Number.isSafeInteger(member.deliveryGeneration)
  ) {
    return false;
  }
  if (
    execution.attempt.status !== "done"
    || !Number.isSafeInteger(execution.attempt.completedAt)
    || Number(execution.attempt.completedAt) <= 0
    || typeof execution.attempt.workerRunId !== "string"
    || typeof execution.attempt.sessionId !== "string"
    || typeof execution.attempt.launchedAt !== "number"
    || typeof execution.attempt.dispatchId !== "string"
    || execution.attempt.dispatchPhase !== "specialist"
    || !execution.attempt.dispatchReceiptId
    || typeof execution.attempt.dispatchReceiptDigest !== "string"
    || typeof execution.attempt.dispatchPayloadDigest !== "string"
  ) {
    return false;
  }
  const [delivery, review] = await Promise.all([
    ctx.db.get(member.deliveryAttemptId),
    ctx.db.get(member.reviewReceiptId),
  ]);
  return Boolean(
    delivery
    && review
    && job.activeDeliveryAttemptId === delivery._id
    && job.deliveryGeneration === member.deliveryGeneration
    && job.reviewReceiptId === review._id
    && job.reviewReceiptDigest === member.reviewReceiptDigest
    && delivery.jobId === job._id
    && delivery.sourceWorkAttempt === member.deliverySourceWorkAttempt
    && delivery.sourceWorkAttempt === member.attempt
    && delivery.generation === member.deliveryGeneration
    && (
      state === "running"
        ? delivery.status === "running"
          && delivery.dispatchId === job.dispatchId
          && delivery.deliveryRunId === job.deliveryRunId
        : delivery.status === "checkpointed"
          && !delivery.dispatchId
          && !delivery.deliveryRunId
          && !delivery.leaseOwner
          && !delivery.leaseToken
          && !delivery.leaseUntil
    )
    && delivery.authorityDigest === execution.authorityDigest
    && delivery.schedulingBindingDigest
      === execution.schedulingBindingDigest
    && delivery.workOrderRevisionId === execution.workOrderRevisionId
    && delivery.workOrderRevision === execution.workOrderRevision
    && delivery.workOrderRevisionDigest
      === execution.workOrderRevisionDigest
    && delivery.reviewReceiptId === review._id
    && delivery.reviewReceiptDigest === review.receiptDigest
    && review.jobId === job._id
    && review.attempt === member.attempt
    && review.receiptDigest === member.reviewReceiptDigest
    && review.authorityDigest === execution.authorityDigest
    && review.schedulingBindingDigest
      === execution.schedulingBindingDigest
    && review.workOrderRevisionId === execution.workOrderRevisionId
    && review.workOrderRevision === execution.workOrderRevision
    && review.workOrderRevisionDigest
      === execution.workOrderRevisionDigest,
  );
}

