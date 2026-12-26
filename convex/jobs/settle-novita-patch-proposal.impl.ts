import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { canonicalNovitaPatchProposalOutcome } from "../../src/lib/novita-patch-proposal-receipt";
import { sha256Hex } from "./dispatch-lease-ms.impl";

// The original owner can settle its reservation even if the mutable job has
// since checkpointed. Replays are accepted only when byte-for-byte identical;
// no reservation is ever reclaimed or re-opened.
export const settleNovitaPatchProposal = mutation({
  args: {
    workOrderRevisionId: v.id("workOrderRevisions"),
    jobId: v.id("jobs"),
    ownerAttempt: v.number(),
    ownerWorkerRunId: v.string(),
    authorityDigest: v.string(),
    ownerDispatchReceiptDigest: v.string(),
    ownerDispatchPayloadDigest: v.string(),
    receiptId: v.string(),
    reservationDigest: v.string(),
    outcome: v.union(
      v.literal("proposed"), v.literal("no_change"), v.literal("skipped"),
      v.literal("unavailable"), v.literal("rejected"),
    ),
    outcomeDigest: v.string(),
    outputBytes: v.number(),
    failureClass: v.optional(v.union(
      v.literal("configuration"), v.literal("input"), v.literal("transport"),
      v.literal("timeout"), v.literal("http"), v.literal("response"),
    )),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    if (!/^[a-f0-9]{64}$/.test(a.receiptId) || !/^[a-f0-9]{64}$/.test(a.authorityDigest)
      || !/^[a-f0-9]{64}$/.test(a.reservationDigest)
      || !/^[a-f0-9]{64}$/.test(a.outcomeDigest)
      || !Number.isSafeInteger(a.outputBytes) || a.outputBytes < 0 || a.outputBytes > 64_000) return false;
    const rows = await ctx.db
      .query("novitaPatchProposalReceipts")
      .withIndex("by_work_order_revision", (q) => q.eq("workOrderRevisionId", a.workOrderRevisionId))
      .take(2);
    if (rows.length !== 1) return false;
    const receipt = rows[0];
    if (receipt.jobId !== a.jobId || receipt.ownerAttempt !== a.ownerAttempt
      || receipt.ownerWorkerRunId !== a.ownerWorkerRunId
      || receipt.authorityDigest !== a.authorityDigest
      || receipt.ownerDispatchReceiptDigest !== a.ownerDispatchReceiptDigest
      || receipt.ownerDispatchPayloadDigest !== a.ownerDispatchPayloadDigest
      || receipt.reservationDigest !== a.reservationDigest) return false;
    const expectedReceiptId = await sha256Hex([
      "jarvis-novita-patch-proposal-receipt-v1",
      String(receipt.workOrderRevisionId),
      receipt.reservationDigest,
    ].join(":"));
    if (a.receiptId !== expectedReceiptId) return false;
    const expectedOutcomeDigest = await sha256Hex(canonicalNovitaPatchProposalOutcome({
      reservationDigest: receipt.reservationDigest,
      outcome: a.outcome,
      failureClass: a.failureClass,
      outputBytes: a.outputBytes,
    }));
    if (a.outcomeDigest !== expectedOutcomeDigest) return false;
    if (receipt.status === "settled") {
      return receipt.outcome === a.outcome
        && receipt.outcomeDigest === a.outcomeDigest
        && receipt.outputBytes === a.outputBytes
        && receipt.failureClass === a.failureClass;
    }
    await ctx.db.patch(receipt._id, {
      status: "settled",
      outcome: a.outcome,
      outcomeDigest: a.outcomeDigest,
      outputBytes: a.outputBytes,
      failureClass: a.failureClass,
      settledAt: Date.now(),
    });
    return true;
  },
});

