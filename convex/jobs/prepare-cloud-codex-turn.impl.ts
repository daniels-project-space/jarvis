import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor } from "./dispatch-lease-ms.impl";

export const prepareCloudCodexTurn = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), workerRunId: v.string(),
    authorityDigest: v.optional(v.string()), workOrderRevisionDigest: v.optional(v.string()),
    dispatchReceiptDigest: v.optional(v.string()), dispatchPayloadDigest: v.optional(v.string()),
    providerWorkspaceId: v.string(), providerSessionId: v.string(),
    receiptId: v.string(), sequence: v.number(), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || row.workerRunId !== a.workerRunId || !attempt || attempt.status !== "running") return false;
    const authority = await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest);
    if (!authority || authority.workOrderRevisionDigest !== a.workOrderRevisionDigest
      || row.dispatchReceiptDigest !== a.dispatchReceiptDigest
      || row.dispatchPayloadDigest !== a.dispatchPayloadDigest
      || attempt.dispatchReceiptDigest !== a.dispatchReceiptDigest
      || attempt.dispatchPayloadDigest !== a.dispatchPayloadDigest
      || attempt.providerWorkspaceId !== a.providerWorkspaceId
      || attempt.providerSessionId !== a.providerSessionId
      || !/^[a-f0-9]{64}$/.test(a.receiptId)
      || !Number.isSafeInteger(a.sequence) || a.sequence < 1 || a.sequence > 2) return false;
    if (attempt.codexTurnReceiptId) {
      if (attempt.codexTurnReceiptId === a.receiptId
        && attempt.codexTurnReceiptSequence === a.sequence
        && attempt.codexTurnReceiptPhase === "prepared") return true;
      if (attempt.codexTurnReceiptPhase !== "rejected"
        || a.sequence !== Number(attempt.codexTurnReceiptSequence ?? 0) + 1) return false;
    } else if (a.sequence !== 1) return false;
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      codexTurnReceiptId: a.receiptId,
      codexTurnReceiptSequence: a.sequence,
      codexTurnReceiptPhase: "prepared",
      codexTurnReceiptAt: now,
      lastEventAt: now,
    });
    await appendAttemptEvidence(ctx, row, "cloud_codex_turn_prepared", "Codex turn receipt prepared before protocol execution", {
      stage: "starting", evidenceKind: "checkpoint",
      eventKey: `codex-turn:${a.expectedAttempt}:${a.sequence}:prepared`,
      data: { sequence: a.sequence, phase: "prepared" },
    });
    return true;
  },
});

