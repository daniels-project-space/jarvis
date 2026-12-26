import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { resolveBackgroundExecutionProfile, resolveBackgroundExecutionProfileForWorkOrder } from "../../src/lib/background-execution-profile";
import { dispatchReceiptMatchesRequest } from "./dispatch-receipt-by-digest.impl";
import { attemptExecutionAuthorityFor } from "./dispatch-lease-ms.impl";

// One point-read fence is reused immediately before every external or
// append-only effect. It returns only immutable authority already present in
// the claimed envelope; it never repairs, infers, or advances a mutable ref.
export const authorizeExecutionBoundary = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    workerRunId: v.string(),
    authorityDigest: v.string(),
    dispatchGeneration: v.optional(v.number()),
    dispatchPhase: v.optional(v.string()),
    dispatchReceiptDigest: v.optional(v.string()),
    dispatchPayloadDigest: v.optional(v.string()),
    phase: v.union(
      v.literal("source_checkout"),
      v.literal("provider_create"),
      v.literal("codex_start"),
      v.literal("codex_resume"),
      v.literal("novita_delegate"),
      v.literal("checkpoint"),
      v.literal("review_receipt"),
      v.literal("integration"),
      v.literal("delivery"),
    ),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row: any = await ctx.db.get(a.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || row.workerRunId !== a.workerRunId
      || row.dispatchGeneration !== a.dispatchGeneration
      || row.dispatchPhase !== a.dispatchPhase
      || row.dispatchReceiptDigest !== a.dispatchReceiptDigest
      || row.dispatchPayloadDigest !== a.dispatchPayloadDigest) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- schema-validated dispatch receipt
    const receipt: any = row.dispatchReceiptId ? await ctx.db.get(row.dispatchReceiptId) : null;
    if (!receipt || receipt.status !== "claimed"
      || receipt.workerRunId !== a.workerRunId
      || !dispatchReceiptMatchesRequest(receipt, row, {
        ...a,
        dispatchId: row.dispatchId,
        expectedAttempt: a.expectedAttempt,
        authorityDigest: a.authorityDigest,
        workOrderRevisionDigest: row.workOrderRevisionDigest,
        triggerMachinePreset: row.triggerMachinePreset,
        triggerMachineReason: row.triggerMachineReason,
      })) return null;
    const authority = await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest);
    if (!authority) return null;
    const executionProfile = authority.workOrder.backgroundExecutionProfile === undefined
      ? resolveBackgroundExecutionProfileForWorkOrder({
        modelTier: authority.workOrder.minimumModel,
        readonly: authority.workOrder.readonly,
        repositoryCapabilities: authority.workOrder.toolScope,
      })
      : resolveBackgroundExecutionProfile(authority.workOrder.backgroundExecutionProfile);
    if (!executionProfile.accepted) return null;
    return {
      phase: a.phase,
      authorityDigest: authority.authorityDigest,
      schedulingBindingDigest: authority.schedulingBindingDigest,
      workOrderRevisionId: authority.workOrderRevisionId,
      workOrderRevision: authority.workOrderRevision,
      workOrderRevisionDigest: authority.workOrderRevisionDigest,
      canonicalProjectId: authority.canonicalProjectId,
      repository: authority.repository ?? null,
      sourceBranch: authority.sourceBranch ?? null,
      sourceHeadSha: authority.sourceHeadSha ?? null,
      workerBranch: row.workerBranch ?? null,
      workerLineage: authority.workerLineage,
      workspaceLineage: authority.workspaceLineage,
      retryLineage: authority.retryLineage,
      integrationLineage: authority.integrationLineage,
      machineClass: authority.workOrder.machineClass,
      triggerMachinePreset: authority.workOrder.triggerMachinePreset,
      triggerMachineReason: authority.workOrder.triggerMachineReason,
      dispatchGeneration: receipt.generation,
      dispatchPhase: receipt.phase,
      dispatchReceiptDigest: receipt.receiptDigest,
      dispatchPayloadDigest: receipt.payloadDigest,
      minimumModel: authority.workOrder.minimumModel,
      minimumReasoningEffort: authority.workOrder.minimumReasoningEffort,
      ...(a.phase === "novita_delegate" ? { policyTask: authority.workOrder.policyTask } : {}),
      backgroundExecutionProfile: executionProfile.profile,
      toolScope: authority.workOrder.toolScope,
      mcpScope: authority.workOrder.mcpScope,
    };
  },
});

