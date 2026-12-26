import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { jobRuntimeFor } from "../controlPlane";
import { attemptExecutionAuthorityFor, deliveryAttemptFor, hasLiveControllerFence } from "./dispatch-lease-ms.impl";

// Delivery liveness is separate from the closed specialist attempt that
// produced the receipt.  GitHub check waits can therefore remain durable
// without reopening or consuming specialist work.
export const touchDeliveryHeartbeat = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), authorityDigest: v.optional(v.string()), sourceWorkAttempt: v.number(),
    deliveryGeneration: v.number(), deliveryRunId: v.string(), deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    deliveryLeaseOwner: v.optional(v.string()), deliveryLeaseToken: v.optional(v.string()), deliveryLeaseVersion: v.optional(v.number()), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    const delivery = await deliveryAttemptFor(ctx, a.jobId, a.sourceWorkAttempt, a.deliveryGeneration);
    if (!row || !delivery || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)
      || !hasLiveControllerFence(row, delivery, a)
      || delivery.status !== "running") return false;
    const now = Date.now();
    if (delivery.integrationAttemptId) {
      const integration: any = await ctx.db.get(delivery.integrationAttemptId);
      const mission: any = integration ? await ctx.db.get(integration.missionId) : null;
      if (!integration || !mission || integration.controllerRunId !== delivery.deliveryRunId
        || Number(integration.leaseUntil ?? 0) < now || Number(integration.controllerDeadlineAt ?? 0) <= now
        || integration.controlRequested || mission.activeIntegrationAttemptId !== integration._id
        || mission.integrationLeaseOwner !== integration.leaseOwner
        || mission.integrationLeaseToken !== integration.leaseToken
        || Number(mission.integrationLeaseVersion) !== Number(integration.leaseVersion)) return false;
    }
    await ctx.db.patch(delivery._id, { heartbeatAt: now, updatedAt: now });
    const runtime = await jobRuntimeFor(ctx, a.jobId);
    if (runtime) await ctx.db.patch(runtime._id, { heartbeatAt: now, updatedAt: now });
    return true;
  },
});

