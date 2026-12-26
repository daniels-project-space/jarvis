import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { resolveBackgroundExecutionProfile, resolveBackgroundExecutionProfileForWorkOrder } from "../../src/lib/background-execution-profile";
import { canonicalNovitaPatchProposalReservation } from "../../src/lib/novita-patch-proposal-receipt";
import { attemptExecutionAuthorityFor, attemptFor, claimedDispatchReceiptForRow, sha256Hex } from "./dispatch-lease-ms.impl";

// The Qwen draft is optional, but its paid egress is not retryable. This
// creates one irrevocable reservation per immutable work-order revision before
// a worker may read the vault or make a network request. A stranded reservation
// intentionally remains held: a missed draft is safer than double billing.
export const reserveNovitaPatchProposal = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    workerRunId: v.string(),
    authorityDigest: v.string(),
    workOrderRevisionDigest: v.string(),
    dispatchGeneration: v.number(),
    dispatchPhase: v.string(),
    dispatchReceiptDigest: v.string(),
    dispatchPayloadDigest: v.string(),
    receiptId: v.string(),
    policyTaskDigest: v.string(),
    requestDigest: v.string(),
    sourceFileCount: v.number(),
    inputBytes: v.number(),
    reservationDigest: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row: any = await ctx.db.get(a.jobId);
    const attempt = row ? await attemptFor(ctx, a.jobId, a.expectedAttempt) : null;
    if (!row || !attempt || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || row.workerRunId !== a.workerRunId
      || row.dispatchGeneration !== a.dispatchGeneration
      || row.dispatchPhase !== a.dispatchPhase
      || row.dispatchReceiptDigest !== a.dispatchReceiptDigest
      || row.dispatchPayloadDigest !== a.dispatchPayloadDigest
      || !/^[a-f0-9]{64}$/.test(a.receiptId)
      || !/^[a-f0-9]{64}$/.test(a.policyTaskDigest)
      || !/^[a-f0-9]{64}$/.test(a.requestDigest)
      || !/^[a-f0-9]{64}$/.test(a.reservationDigest)
      || !Number.isSafeInteger(a.sourceFileCount) || a.sourceFileCount < 1 || a.sourceFileCount > 3
      || !Number.isSafeInteger(a.inputBytes) || a.inputBytes < 1) return null;
    const dispatch = await claimedDispatchReceiptForRow(ctx, row, a.workerRunId);
    if (!dispatch || dispatch.receiptDigest !== a.dispatchReceiptDigest || dispatch.payloadDigest !== a.dispatchPayloadDigest
      || dispatch.authorityDigest !== a.authorityDigest || dispatch.workOrderRevisionDigest !== a.workOrderRevisionDigest) return null;
    const authority = await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest);
    if (!authority || authority.workOrderRevisionDigest !== a.workOrderRevisionDigest) return null;
    const executionProfile = authority.workOrder.backgroundExecutionProfile === undefined
      ? resolveBackgroundExecutionProfileForWorkOrder({
        modelTier: authority.workOrder.minimumModel,
        readonly: authority.workOrder.readonly,
        repositoryCapabilities: authority.workOrder.toolScope,
      })
      : resolveBackgroundExecutionProfile(authority.workOrder.backgroundExecutionProfile);
    if (!executionProfile.accepted || executionProfile.profile.version !== 2) return null;
    const attestation = executionProfile.profile.novitaPatchProposer;
    if (a.inputBytes > attestation.requestLimits.maxInputBytes) return null;
    // A valid worker claim alone is not enough: paid egress stays bound to
    // the policy task sealed into this exact immutable work-order revision.
    const expectedPolicyTaskDigest = await sha256Hex(authority.workOrder.policyTask);
    if (a.policyTaskDigest !== expectedPolicyTaskDigest) return null;
    const expectedReservationDigest = await sha256Hex(canonicalNovitaPatchProposalReservation({
      workOrderRevisionDigest: authority.workOrderRevisionDigest,
      attestation,
      policyTaskDigest: expectedPolicyTaskDigest,
      requestDigest: a.requestDigest,
      sourceFileCount: a.sourceFileCount,
      inputBytes: a.inputBytes,
    }));
    const expectedReceiptId = await sha256Hex([
      "jarvis-novita-patch-proposal-receipt-v1",
      String(authority.workOrderRevisionId),
      expectedReservationDigest,
    ].join(":"));
    if (a.reservationDigest !== expectedReservationDigest || a.receiptId !== expectedReceiptId) return null;
    const existing = await ctx.db
      .query("novitaPatchProposalReceipts")
      .withIndex("by_work_order_revision", (q) => q.eq("workOrderRevisionId", authority.workOrderRevisionId))
      .take(2);
    if (existing.length > 0) return { disposition: "held" as const };
    const now = Date.now();
    await ctx.db.insert("novitaPatchProposalReceipts", {
      protocolVersion: 1,
      workOrderRevisionId: authority.workOrderRevisionId,
      workOrderRevision: authority.workOrderRevision,
      workOrderRevisionDigest: authority.workOrderRevisionDigest,
      jobId: row._id,
      canonicalProjectId: authority.canonicalProjectId,
      repository: authority.repository ?? undefined,
      schedulingBindingDigest: authority.schedulingBindingDigest,
      authorityDigest: authority.authorityDigest,
      workAttemptId: attempt._id,
      ownerAttempt: a.expectedAttempt,
      ownerWorkerRunId: a.workerRunId,
      ownerDispatchReceiptDigest: a.dispatchReceiptDigest,
      ownerDispatchPayloadDigest: a.dispatchPayloadDigest,
      adapterId: attestation.adapterId,
      configDigest: attestation.configDigest,
      endpointId: attestation.endpointId,
      policyTaskDigest: expectedPolicyTaskDigest,
      requestDigest: a.requestDigest,
      sourceFileCount: a.sourceFileCount,
      inputBytes: a.inputBytes,
      reservationDigest: expectedReservationDigest,
      status: "reserved",
      reservedAt: now,
    });
    return { disposition: "execute" as const, receiptId: expectedReceiptId, reservationDigest: expectedReservationDigest };
  },
});

