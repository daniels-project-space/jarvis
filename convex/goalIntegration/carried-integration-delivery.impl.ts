import { query } from "../_generated/server";
import { v } from "convex/values";
import { readAttemptExecutionAuthority } from "../controlPlane";

export function carriedIntegrationDelivery(delivery: any) {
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
  };
}

export async function exactFence(ctx: any, mission: any, attempt: any, args: any, suppliedJob?: any) {
  const job = suppliedJob ?? (attempt?.jobId ? await ctx.db.get(attempt.jobId) : null);
  const executionAuthority = job
    ? await readAttemptExecutionAuthority(ctx, job, Number(attempt?.workAttempt))
    : null;
  return mission?.status === "running"
    && job?.status === "running"
    && executionAuthority
    && mission?.activeIntegrationAttemptId === attempt?._id
    && attempt.controllerRunId === args.controllerRunId
    && attempt.leaseOwner === args.leaseOwner
    && attempt.leaseToken === args.leaseToken
    && attempt.leaseVersion === args.leaseVersion
    && attempt.authorityDigest === args.authorityDigest
    && attempt.authorityDigest === executionAuthority.authorityDigest
    && attempt.schedulingBindingDigest === executionAuthority.schedulingBindingDigest
    && attempt.workOrderRevisionId === executionAuthority.workOrderRevisionId
    && attempt.workOrderRevision === executionAuthority.workOrderRevision
    && attempt.workOrderRevisionDigest === executionAuthority.workOrderRevisionDigest
    && attempt.repository === executionAuthority.repository
    && attempt.integrationLineage === executionAuthority.integrationLineage
    && Number(attempt.leaseUntil ?? 0) >= Date.now()
    && mission.integrationLeaseVersion === args.leaseVersion
    && mission.integrationLeaseOwner === args.leaseOwner
    && mission.integrationLeaseToken === args.leaseToken;
}

export async function appendEvent(ctx: any, job: any, type: string, message: string, data?: unknown) {
  const ordinal = data && typeof data === "object" && "retries" in data ? String((data as any).retries) : "terminal";
  const eventKey = `integration:${String(job.integrationAttemptId)}:${type}:${ordinal}`;
  const prior = await ctx.db.query("workEvents")
    .withIndex("by_job_event", (q: any) => q.eq("jobId", String(job._id)).eq("eventKey", eventKey)).first();
  if (prior) return;
  const durable: any = await ctx.db.get(job._id) ?? job;
  const sequence = Number(durable.lifecycleSequence ?? 0) + 1;
  await ctx.db.insert("workEvents", {
    jobId: String(job._id), missionId: job.missionId, agentId: "jarvis", type,
    message: message.slice(0, 1_200), stage: "integration", attempt: job.attempt ?? 1,
    causationId: `integration:${String(job.integrationAttemptId)}`, evidenceKind: "integration",
    eventKey, sequence, predecessorKey: durable.lifecycleEventKey, data, createdAt: Date.now(),
  });
  await ctx.db.patch(job._id, { lifecycleSequence: sequence, lifecycleEventKey: eventKey });
}

export const fenceArgs = {
  id: v.id("integrationAttempts"),
  controllerRunId: v.string(), leaseOwner: v.string(), leaseToken: v.string(), leaseVersion: v.number(),
  authorityDigest: v.optional(v.string()),
  workerToken: v.optional(v.string()),
};

