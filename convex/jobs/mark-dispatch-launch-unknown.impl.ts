import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime } from "../controlPlane";
import { appendAttemptEvidence } from "./dispatch-lease-ms.impl";

// A failed Trigger transport can mean "accepted, response lost". Preserve the
// exact dispatch/attempt identity until the bounded lease reaper observes it;
// the global Trigger idempotency key makes the later retry a reconciliation,
// not a second launch.
export const markDispatchLaunchUnknown = mutation({
  args: {
    jobId: v.id("jobs"),
    dispatchId: v.string(),
    dispatchGeneration: v.optional(v.number()),
    dispatchPhase: v.optional(v.string()),
    dispatchReceiptDigest: v.optional(v.string()),
    dispatchPayloadDigest: v.optional(v.string()),
    reason: v.string(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || row.status !== "dispatching" || row.dispatchId !== a.dispatchId) return false;
    const now = Date.now();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- schema-validated dispatch receipt
    const receipt: any = row.dispatchReceiptId ? await ctx.db.get(row.dispatchReceiptId) : null;
    if (!receipt || receipt.dispatchId !== a.dispatchId
      || receipt.receiptDigest !== row.dispatchReceiptDigest
      || receipt.payloadDigest !== row.dispatchPayloadDigest
      || (a.dispatchGeneration !== undefined && a.dispatchGeneration !== receipt.generation)
      || (a.dispatchPhase !== undefined && a.dispatchPhase !== receipt.phase)
      || (a.dispatchReceiptDigest !== undefined && a.dispatchReceiptDigest !== receipt.receiptDigest)
      || (a.dispatchPayloadDigest !== undefined && a.dispatchPayloadDigest !== receipt.payloadDigest)
      || !["reserved", "reconciling"].includes(receipt.status)) return false;
    const retryAt = now + 30_000;
    await patchJobWithRuntime(ctx, row, {
      progress: `worker launch outcome unknown · ${a.reason.slice(0, 220)}`,
      dispatchLeaseUntil: retryAt,
      providerRunState: "reconciling",
      providerObservedAt: now,
      heartbeatAt: now,
    });
    await ctx.db.patch(receipt._id, {
      status: "reconciling",
      leaseUntil: retryAt,
      updatedAt: now,
    });
    await appendAttemptEvidence(ctx, row, "dispatch_launch_unknown", a.reason.slice(0, 500), {
      stage: "dispatching",
      percent: row.percent,
      evidenceKind: "reconcile",
      eventKey: `dispatch-unknown:${row.attempt ?? 1}:${a.dispatchId}`,
    });
    return true;
  },
});

