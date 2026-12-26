import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { readAttemptExecutionAuthority } from "../controlPlane";

// Cold receipt access is worker-only and returns exactly the immutable record
// named by the compact claim pointer. It is never part of an agent prompt or
// sandbox configuration.
export const reviewReceipt = query({
  args: { jobId: v.id("jobs"), expectedAttempt: v.number(), reviewReceiptId: v.id("reviewReceipts"), workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row: any = await ctx.db.get(a.jobId);
    if (!row || (row.attempt ?? 1) !== a.expectedAttempt || row.reviewReceiptId !== a.reviewReceiptId) return null;
    const authority = await readAttemptExecutionAuthority(ctx, row, a.expectedAttempt);
    if (!authority) return null;
    const receipt: any = await ctx.db.get(a.reviewReceiptId);
    if (!receipt || receipt.jobId !== a.jobId || receipt.attempt !== a.expectedAttempt
      || receipt.receiptDigest !== row.reviewReceiptDigest
      || receipt.authorityDigest !== authority.authorityDigest
      || receipt.workOrderRevisionDigest !== authority.workOrderRevisionDigest) return null;
    return { ...receipt, keyId: receipt.keyId ?? "legacy-v1" };
  },
});

