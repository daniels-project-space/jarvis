import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor } from "./dispatch-lease-ms.impl";

export const recordCloudCodexTurnPhase = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), workerRunId: v.string(),
    authorityDigest: v.optional(v.string()), workOrderRevisionDigest: v.optional(v.string()),
    dispatchReceiptDigest: v.optional(v.string()), dispatchPayloadDigest: v.optional(v.string()),
    receiptId: v.string(), sequence: v.number(),
    phase: v.union(
      v.literal("request_intent"), v.literal("request_written"),
      v.literal("accepted"), v.literal("effect"),
      v.literal("rejected"), v.literal("completed"),
    ),
    workerToken: v.optional(v.string()),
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
      || attempt.codexTurnReceiptId !== a.receiptId
      || attempt.codexTurnReceiptSequence !== a.sequence) return false;
    const prior = String(attempt.codexTurnReceiptPhase ?? "");
    if (prior === a.phase) return true;
    const allowed: Record<string, readonly string[]> = {
      prepared: ["request_intent", "request_written", "accepted", "effect", "rejected"],
      request_intent: ["request_written", "accepted", "effect", "rejected"],
      request_written: ["accepted", "effect", "rejected"],
      accepted: ["effect", "completed"],
      effect: ["completed"],
    };
    if (!allowed[prior]?.includes(a.phase)) return false;
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      codexTurnReceiptPhase: a.phase,
      codexTurnReceiptAt: now,
      lastEventAt: now,
    });
    await appendAttemptEvidence(ctx, row, `cloud_codex_turn_${a.phase}`, `Codex turn receipt advanced to ${a.phase}`, {
      stage: "executing", evidenceKind: "checkpoint",
      eventKey: `codex-turn:${a.expectedAttempt}:${a.sequence}:${a.phase}`,
      data: { sequence: a.sequence, phase: a.phase },
    });
    return true;
  },
});

