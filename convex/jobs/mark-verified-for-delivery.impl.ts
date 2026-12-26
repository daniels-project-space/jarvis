import { mutation, query } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { queueReviewedIntegration } from "../goalIntegration";
import { isSha256Digest } from "../../src/lib/durable-attempt-protocol";
import { patchJobWithRuntime } from "../controlPlane";
import { GIT_OID, appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor, deliveryAttemptFor, sha256Hex } from "./dispatch-lease-ms.impl";

const REVIEW_RECEIPT_MAX_CHARS = 300_000;

// Persist supervisor evidence before any GitHub delivery call. If checks take
// longer than one harness lease, the next attempt resumes the controller step
// directly instead of paying for (and risking divergence from) another model
// run over already verified code.
export const markVerifiedForDelivery = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    authorityDigest: v.optional(v.string()),
    result: v.string(),
    verificationNote: v.string(),
    reviewReceiptJson: v.optional(v.string()),
    reviewReceiptSignature: v.optional(v.string()),
    reviewReceiptKeyId: v.optional(v.string()),
    reviewDiffSha256: v.optional(v.string()),
    resultDigest: v.optional(v.string()),
    evidenceDigest: v.optional(v.string()),
    deliveryLeaseOwner: v.optional(v.string()),
    deliveryLeaseToken: v.optional(v.string()),
    deliveryLeaseVersion: v.optional(v.number()),
    sourceWorkAttempt: v.optional(v.number()),
    deliveryGeneration: v.optional(v.number()),
    deliveryRunId: v.optional(v.string()),
    specialistRunId: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || (row.attempt ?? 1) !== a.expectedAttempt) return false;
    const executionAuthority = await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest);
    if (!executionAuthority) return false;
    const sourceAttempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!sourceAttempt || sourceAttempt.workerRunId !== a.specialistRunId || sourceAttempt.workerRunId !== row.workerRunId) {
      // A response-loss replay occurs after the job projection is moved to
      // pending, so the job no longer carries workerRunId. The immutable work
      // attempt remains the specialist authority in that exact case.
      if (!(row.status === "pending" && sourceAttempt?.workerRunId === a.specialistRunId && row.reviewReceiptId)) return false;
    }
    if (!['running', 'pending'].includes(row.status)) return false;
    const sourceDispatchReceipt = sourceAttempt?.dispatchReceiptId
      ? await ctx.db.get(sourceAttempt.dispatchReceiptId as Id<"dispatchReceipts">)
      : null;
    if (!sourceDispatchReceipt
      || sourceDispatchReceipt.status !== "claimed"
      || sourceDispatchReceipt.workerRunId !== a.specialistRunId
      || sourceDispatchReceipt.dispatchId !== sourceAttempt.dispatchId
      || sourceDispatchReceipt.receiptDigest !== sourceAttempt.dispatchReceiptDigest
      || sourceDispatchReceipt.payloadDigest !== sourceAttempt.dispatchPayloadDigest
      || (row.status === "running" && row.dispatchReceiptId !== sourceAttempt.dispatchReceiptId)) return false;
    if (a.deliveryGeneration !== undefined) return false;
    // A controller review receipt is completion evidence for every scoped
    // repository job. Delivery policy separately decides whether a PR/merge
    // may happen; manual and read-only work must still be able to finish.
    if (!row.repo) return false;
    if (!a.reviewReceiptJson || !isSha256Digest(a.reviewReceiptSignature) || !isSha256Digest(a.reviewDiffSha256)
      || !/^[a-zA-Z0-9._-]{1,64}$/.test(String(a.reviewReceiptKeyId ?? ""))) return false;
    if (a.reviewReceiptJson.length > REVIEW_RECEIPT_MAX_CHARS) return false;
    const result = a.result.slice(0, 4_000);
    const verificationNote = a.verificationNote.slice(0, 1_000);
    if (a.resultDigest !== await sha256Hex(result) || a.evidenceDigest !== await sha256Hex(verificationNote)) return false;
    let receipt: any;
    try { receipt = JSON.parse(a.reviewReceiptJson); } catch { return false; }
    if (
      receipt?.jobId !== String(a.jobId)
      || Number(receipt?.attempt) !== a.expectedAttempt
      || receipt?.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
      || receipt?.repository !== row.repo
      || receipt?.branch !== String(row.workerBranch ?? row.branch ?? "")
      || receipt?.diffSha256 !== a.reviewDiffSha256
      || !/^[0-9a-f]{40,64}$/i.test(String(receipt?.baseSha ?? ""))
      || !/^[0-9a-f]{40,64}$/i.test(String(receipt?.baseTreeSha ?? ""))
      || !/^[0-9a-f]{40,64}$/i.test(String(receipt?.headSha ?? ""))
      || !/^[0-9a-f]{40,64}$/i.test(String(receipt?.headTreeSha ?? ""))
      || !isSha256Digest(receipt?.agentEvidenceSha256)
    ) return false;
    const missionWritable = Boolean(row.missionId && !row.readonly && ["building", "refining"].includes(String(row.goalStage)));
    if (missionWritable && (!GIT_OID.test(String(row.sourceHeadSha ?? "")) || receipt.baseSha !== row.sourceHeadSha)) return false;
    const receiptJson = a.reviewReceiptJson;
    const receiptDigest = await sha256Hex(receiptJson);
    if (row.status === "pending") {
      const prior: any = row.reviewReceiptId ? await ctx.db.get(row.reviewReceiptId) : null;
      return Boolean(prior && prior.receiptDigest === receiptDigest && prior.signature === a.reviewReceiptSignature
        && prior.keyId === a.reviewReceiptKeyId && row.reviewReceiptDigest === receiptDigest
        && prior.authorityDigest === executionAuthority.authorityDigest
        && prior.workOrderRevisionDigest === executionAuthority.workOrderRevisionDigest);
    }
    const existing = await ctx.db.query("reviewReceipts")
      .withIndex("by_job_attempt_digest", (q: any) => q.eq("jobId", a.jobId).eq("attempt", a.expectedAttempt).eq("receiptDigest", receiptDigest)).first();
    if (existing && (existing.authorityDigest !== executionAuthority.authorityDigest
      || existing.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest)) return false;
    const reviewReceiptId = existing?._id ?? await ctx.db.insert("reviewReceipts", {
      jobId: a.jobId, attempt: a.expectedAttempt, repository: String(row.repo), receiptJson, receiptDigest,
      authorityDigest: executionAuthority.authorityDigest,
      schedulingBindingDigest: executionAuthority.schedulingBindingDigest,
      workOrderRevisionId: executionAuthority.workOrderRevisionId,
      workOrderRevision: executionAuthority.workOrderRevision,
      workOrderRevisionDigest: executionAuthority.workOrderRevisionDigest,
      canonicalProjectId: executionAuthority.canonicalProjectId,
      signature: a.reviewReceiptSignature, diffSha256: a.reviewDiffSha256,
      keyId: a.reviewReceiptKeyId,
      workerBranch: String(row.workerBranch ?? row.branch),
      sourceBranch: row.sourceBranch,
      workspaceLineage: row.workspaceLineage,
      retryLineage: row.retryLineage,
      baseSha: String(receipt.baseSha), headSha: String(receipt.headSha), baseTreeSha: String(receipt.baseTreeSha), headTreeSha: String(receipt.headTreeSha),
      agentEvidenceSha256: String(receipt.agentEvidenceSha256), createdAt: Date.now(),
    });
    const now = Date.now();
    // Review is the phase boundary.  Persist the immutable cold receipt and
    // allocate exactly one queued controller generation before the specialist
    // exits.  The first GitHub effect can therefore never be untracked.
    const integration = await queueReviewedIntegration(ctx, row, receipt, reviewReceiptId, receiptDigest);
    if (row.missionId && !row.readonly && ["building", "refining"].includes(String(row.goalStage)) && !integration) return false;
    const generation = Math.max(1, Number(row.deliveryGeneration ?? 0) || 1);
    const existingDelivery = await deliveryAttemptFor(ctx, a.jobId, a.expectedAttempt, generation);
    if (existingDelivery && (existingDelivery.reviewReceiptDigest && existingDelivery.reviewReceiptDigest !== receiptDigest
      || existingDelivery.authorityDigest !== executionAuthority.authorityDigest
      || existingDelivery.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest)) return false;
    const deliveryAttemptId = existingDelivery?._id ?? await ctx.db.insert("deliveryAttempts", {
      jobId: a.jobId,
      authorityDigest: executionAuthority.authorityDigest,
      schedulingBindingDigest: executionAuthority.schedulingBindingDigest,
      workOrderRevisionId: executionAuthority.workOrderRevisionId,
      workOrderRevision: executionAuthority.workOrderRevision,
      workOrderRevisionDigest: executionAuthority.workOrderRevisionDigest,
      canonicalProjectId: executionAuthority.canonicalProjectId,
      repository: executionAuthority.repository,
      missionGroupId: executionAuthority.missionGroupId,
      sourceWorkAttempt: a.expectedAttempt,
      generation,
      policy: integration ? "mission_integration" : String(row.deliveryMode ?? (row.readonly ? "read_only" : "manual")),
      status: "checkpointed",
      reviewReceiptId,
      reviewReceiptDigest: receiptDigest,
      integrationAttemptId: integration?._id,
      reviewKeyId: a.reviewReceiptKeyId,
      reviewLineage: [{ sourceWorkAttempt: a.expectedAttempt, reviewReceiptId, reviewReceiptDigest: receiptDigest, keyId: a.reviewReceiptKeyId }],
      reviewedHeadSha: String(receipt.headSha),
      reviewedBaseSha: String(receipt.baseSha),
      reviewedHeadTreeSha: String(receipt.headTreeSha),
      reviewedDiffSha256: a.reviewDiffSha256,
      heartbeatAt: now,
      retries: 0,
      cumulativeRetries: 0,
      currentStep: "queued",
      createdAt: now,
      updatedAt: now,
    });
    if (existingDelivery) await ctx.db.patch(existingDelivery._id, {
      status: "checkpointed", reviewReceiptId, reviewReceiptDigest: receiptDigest,
      integrationAttemptId: integration?._id,
      reviewKeyId: a.reviewReceiptKeyId,
      reviewedHeadSha: String(receipt.headSha), reviewedBaseSha: String(receipt.baseSha),
      reviewedHeadTreeSha: String(receipt.headTreeSha), reviewedDiffSha256: a.reviewDiffSha256,
      currentStep: "queued", heartbeatAt: now, updatedAt: now,
    });
    if (sourceAttempt && !sourceAttempt.completedAt) await ctx.db.patch(sourceAttempt._id, {
      status: "done", completedAt: now, lastEventAt: now,
    });
    await patchJobWithRuntime(ctx, row, {
      result,
      verificationVerdict: "pass",
      verificationNote,
      verifiedAt: now,
      // A controller-only Trigger run will claim this cold receipt.  Do not
      // keep the reviewing specialist alive through provider effects.
      status: "pending",
      stage: "delivery",
      progress: "supervisor passed — controller delivery queued",
      percent: Math.max(96, row.percent ?? 0),
      heartbeatAt: now,
      reviewReceiptJson: undefined,
      reviewReceiptSignature: a.reviewReceiptSignature,
      reviewReceiptId,
      reviewReceiptDigest: receiptDigest,
      integrationAttemptId: integration?._id,
      integrationState: integration ? String(integration.status) : row.integrationState,
      evidenceSummary: `signed review ${receiptDigest.slice(0, 12)} queued`,
      activeDeliveryAttemptId: deliveryAttemptId,
      deliveryGeneration: generation,
      deliveryRunId: undefined,
      dispatchId: undefined,
      dispatchLeaseUntil: undefined,
      workerRunId: undefined,
      deliveryLeaseUntil: undefined,
      deliveryLeaseOwner: undefined,
      deliveryLeaseToken: undefined,
      nextRunAt: integration && integration.status !== "queued" ? undefined : now,
    });
    await appendAttemptEvidence(ctx, row, "delivery_queued", "Supervisor receipt persisted; controller-only delivery queued", {
      stage: "delivery", evidenceKind: "delivery", eventKey: `delivery-queued:${a.expectedAttempt}:${generation}`, attempt: a.expectedAttempt,
    });
    return true;
  },
});

