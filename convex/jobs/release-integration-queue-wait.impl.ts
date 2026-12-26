import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime } from "../controlPlane";
import { attemptExecutionAuthorityFor, claimedDispatchReceiptForRow, closeClaimedDispatchReceipt, deliveryAttemptFor, deliveryClaimMatches, invalidateDeliveryLease } from "./dispatch-lease-ms.impl";

// A controller that loses a mechanical FIFO claim returns the same immutable
// delivery generation to pending. This is not a retry and consumes no work
// attempt, delivery generation, provider budget or attention item.
export const releaseIntegrationQueueWait = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), authorityDigest: v.optional(v.string()), sourceWorkAttempt: v.number(),
    deliveryGeneration: v.number(), deliveryRunId: v.string(), deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    deliveryLeaseOwner: v.optional(v.string()), deliveryLeaseToken: v.optional(v.string()), deliveryLeaseVersion: v.optional(v.number()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row: any = await ctx.db.get(a.jobId);
    const delivery: any = await deliveryAttemptFor(ctx, a.jobId, a.sourceWorkAttempt, a.deliveryGeneration);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)
      || !delivery || delivery.policy !== "mission_integration"
      || !deliveryClaimMatches(row, delivery, a)
      || !await claimedDispatchReceiptForRow(ctx, row, a.deliveryRunId)) return false;
    const now = Date.now();
    await ctx.db.patch(delivery._id, {
      status: "checkpointed", dispatchId: undefined, deliveryRunId: undefined,
      currentStep: "queued", leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
      heartbeatAt: now, updatedAt: now,
    });
    await patchJobWithRuntime(ctx, row, {
      ...invalidateDeliveryLease(row), status: "pending", stage: "delivery",
      progress: "integration receipt waiting in repository FIFO", integrationState: "provider_waiting",
      dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
      nextRunAt: now, heartbeatAt: now,
    });
    await closeClaimedDispatchReceipt(ctx, row, a.deliveryRunId, "integration FIFO claim was not available", now);
    return true;
  },
});

