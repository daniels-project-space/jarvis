import { query } from "../_generated/server";
import { patchMissionWithRuntime, readAttemptExecutionAuthority } from "../controlPlane";
import { fifoHead } from "./controller-state-ms.impl";

/** Called inside the specialist review transaction; idempotent by job/attempt. */
export async function queueReviewedIntegration(ctx: any, job: any, review: any, reviewReceiptId: any, reviewReceiptDigest: string) {
  if (!job.missionId || job.readonly || !job.repo || !job.workerBranch || !job.integrationBranch
    || !["building", "refining"].includes(String(job.goalStage))) return null;
  const missionId = ctx.db.normalizeId("missions", job.missionId);
  const mission: any = missionId ? await ctx.db.get(missionId) : null;
  if (!mission || mission.mode !== "goal") return null;
  const executionAuthority = await readAttemptExecutionAuthority(ctx, job, Number(job.attempt ?? 1));
  if (!executionAuthority || executionAuthority.repository !== job.repo
    || executionAuthority.integrationLineage !== job.integrationLineage) return null;
  const existing = await ctx.db.query("integrationAttempts")
    .withIndex("by_job_attempt", (q: any) => q.eq("jobId", job._id).eq("workAttempt", job.attempt ?? 1)).first();
  if (existing) return existing.reviewReceiptDigest === reviewReceiptDigest
    && existing.authorityDigest === executionAuthority.authorityDigest
    && existing.workOrderRevisionDigest === executionAuthority.workOrderRevisionDigest ? existing : null;
  const generation = Number(mission.integrationGeneration ?? 0) + 1;
  const now = Date.now();
  const waiting = Boolean(await fifoHead(ctx, missionId, job.repo));
  const id = await ctx.db.insert("integrationAttempts", {
    missionId, jobId: job._id, workAttempt: job.attempt ?? 1, generation,
    revisionWave: Number(job.goalWave ?? 0), workstreamId: String(job.goalWorkstreamId ?? job._id),
    repository: job.repo, sourceBranch: String(job.sourceBranch ?? mission.sourceBranch ?? "main"),
    workerBranch: job.workerBranch, integrationBranch: job.integrationBranch,
    authorityDigest: executionAuthority.authorityDigest,
    schedulingBindingDigest: executionAuthority.schedulingBindingDigest,
    workOrderRevisionId: executionAuthority.workOrderRevisionId,
    workOrderRevision: executionAuthority.workOrderRevision,
    workOrderRevisionDigest: executionAuthority.workOrderRevisionDigest,
    canonicalProjectId: executionAuthority.canonicalProjectId,
    missionGroupId: executionAuthority.missionGroupId,
    projectGroupId: executionAuthority.projectGroupId,
    integrationLineage: executionAuthority.integrationLineage,
    reviewReceiptId, reviewReceiptDigest, reviewedBaseSha: String(review.baseSha),
    reviewedHeadSha: String(review.headSha), reviewedHeadTreeSha: String(review.headTreeSha),
    reviewedDiffSha256: String(review.diffSha256), status: waiting ? "provider_waiting" : "queued", leaseVersion: 0,
    cumulativeRetries: 0, createdAt: now, updatedAt: now,
  });
  await patchMissionWithRuntime(ctx, mission, { integrationGeneration: generation, updatedAt: now });
  return { _id: id, generation, status: waiting ? "provider_waiting" : "queued" };
}

