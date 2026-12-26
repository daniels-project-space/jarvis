import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime } from "../controlPlane";
import { attemptExecutionAuthorityFor, deliveryAttemptFor, deliveryClaimMatches } from "./dispatch-lease-ms.impl";

const DELIVERY_LEASE_MS = 45_000;

// Convex is the delivery linearization point. The controller acquires this
// immediately before a push, PR, merge, receipt or finalization; control can
// still arrive during an in-flight external call, so the following durable
// writer rechecks status/attempt and never resurrects the old lease.
export const linearizeDelivery = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), authorityDigest: v.optional(v.string()), deliveryLeaseOwner: v.string(), deliveryLeaseToken: v.string(),
    deliveryLeaseVersion: v.optional(v.number()), workerToken: v.optional(v.string()),
    sourceWorkAttempt: v.optional(v.number()), deliveryGeneration: v.optional(v.number()), deliveryRunId: v.optional(v.string()), deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)) return null;
    const deliveryAttempt = a.deliveryGeneration === undefined ? null : await deliveryAttemptFor(
      ctx, a.jobId, Number(a.sourceWorkAttempt), Number(a.deliveryGeneration),
    );
    if (a.deliveryGeneration !== undefined && !deliveryClaimMatches(row, deliveryAttempt, a)) return null;
    const now = Date.now();
    if (deliveryAttempt?.integrationAttemptId) {
      const integration: any = await ctx.db.get(deliveryAttempt.integrationAttemptId);
      const mission: any = integration ? await ctx.db.get(integration.missionId) : null;
      if (!integration || !mission || integration.controllerRunId !== deliveryAttempt.deliveryRunId
        || Number(integration.leaseUntil ?? 0) < now || Number(integration.controllerDeadlineAt ?? 0) <= now
        || integration.controlRequested || mission.activeIntegrationAttemptId !== integration._id
        || mission.integrationLeaseOwner !== integration.leaseOwner
        || mission.integrationLeaseToken !== integration.leaseToken
        || Number(mission.integrationLeaseVersion) !== Number(integration.leaseVersion)) return null;
    }
    const sameOwner = row.deliveryLeaseOwner === a.deliveryLeaseOwner && row.deliveryLeaseToken === a.deliveryLeaseToken;
    const requestedVersion = Number(a.deliveryLeaseVersion ?? 0);
    const live = sameOwner && Number(row.deliveryLeaseUntil ?? 0) >= now && requestedVersion === Number(row.deliveryLeaseVersion);
    if (row.deliveryLeaseUntil && Number(row.deliveryLeaseUntil) >= now && !live) return null;
    const version = live ? Number(row.deliveryLeaseVersion) : Math.max(0, Number(row.deliveryLeaseVersion ?? 0)) + 1;
    const until = now + DELIVERY_LEASE_MS;
    await patchJobWithRuntime(ctx, row, {
      deliveryLeaseVersion: version, deliveryLeaseOwner: a.deliveryLeaseOwner.slice(0, 120),
      deliveryLeaseToken: a.deliveryLeaseToken.slice(0, 160), deliveryLeaseUntil: until, heartbeatAt: now,
    });
    if (deliveryAttempt) await ctx.db.patch(deliveryAttempt._id, {
      leaseOwner: a.deliveryLeaseOwner.slice(0, 120), leaseToken: a.deliveryLeaseToken.slice(0, 160),
      leaseVersion: version, leaseUntil: until, heartbeatAt: now, updatedAt: now,
    });
    return { owner: a.deliveryLeaseOwner, token: a.deliveryLeaseToken, version, until };
  },
});

