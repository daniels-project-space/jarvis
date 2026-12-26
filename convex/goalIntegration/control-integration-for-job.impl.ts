import { query } from "../_generated/server";
import { patchJobWithRuntime, patchMissionWithRuntime, readAttemptExecutionAuthority } from "../controlPlane";
import { CONTROLLER_STATE_MS, TERMINAL, storedTerminalReceipt, wakeNextIntegration, writeIntegrationTerminalReceipt } from "./controller-state-ms.impl";
import { carriedIntegrationDelivery } from "./carried-integration-delivery.impl";

/** Job controls fence both controller leases in the same Convex transaction. */
export async function controlIntegrationForJob(ctx: any, job: any, action: "pause" | "cancel" | "steer") {
  if (!job.integrationAttemptId) return null;
  const attempt: any = await ctx.db.get(job.integrationAttemptId);
  if (!attempt || attempt.jobId !== job._id || TERMINAL.has(attempt.status)) return null;
  const executionAuthority = await readAttemptExecutionAuthority(ctx, job, Number(attempt.workAttempt));
  if (!executionAuthority || attempt.authorityDigest !== executionAuthority.authorityDigest
    || attempt.schedulingBindingDigest !== executionAuthority.schedulingBindingDigest
    || attempt.workOrderRevisionId !== executionAuthority.workOrderRevisionId
    || attempt.workOrderRevision !== executionAuthority.workOrderRevision
    || attempt.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || attempt.repository !== executionAuthority.repository
    || attempt.integrationLineage !== executionAuthority.integrationLineage) return null;
  const mission: any = await ctx.db.get(attempt.missionId);
  const delivery: any = job.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
  const now = Date.now();
  const effects = await ctx.db.query("integrationProviderEffects")
    .withIndex("by_attempt_prepared", (q: any) => q.eq("integrationAttemptId", attempt._id)).collect();
  const requiresReconciliation = effects.some((effect: any) => !effect.observation || effect.observation === "unknown"
    || (effect.effectKind === "update_ref" && effect.observation === "applied"));
  if (mission?.activeIntegrationAttemptId === attempt._id) await patchMissionWithRuntime(ctx, mission, {
    activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
    integrationLeaseUntil: undefined, updatedAt: now,
  });
  if (requiresReconciliation) {
    const originalDeadline = Math.max(now, Math.min(
      now + CONTROLLER_STATE_MS.provider,
      Number(attempt.controllerDeadlineAt ?? now),
    ));
    const reconcileAfter = Math.max(now + 90_000, originalDeadline + 1);
    let nextDeliveryId = delivery?._id;
    let nextGeneration = Number(delivery?.generation ?? job.deliveryGeneration ?? 1);
    if (delivery && !["done", "blocked", "abandoned"].includes(delivery.status)) {
      nextGeneration += 1;
      nextDeliveryId = await ctx.db.insert("deliveryAttempts", {
        jobId: job._id, sourceWorkAttempt: attempt.workAttempt, generation: nextGeneration,
        policy: "mission_integration", status: "checkpointed", parentDeliveryAttemptId: delivery._id,
        ...carriedIntegrationDelivery(delivery), heartbeatAt: now, retries: 0,
        cumulativeRetries: Number(delivery.cumulativeRetries ?? 0), currentStep: "queued",
        retryReason: `${action} requested; provider reconciliation required`, createdAt: now, updatedAt: now,
      });
      await ctx.db.patch(delivery._id, {
        status: "abandoned", completedAt: now, leaseOwner: undefined, leaseToken: undefined,
        leaseUntil: undefined, retryReason: `${action} requested during provider effect`, updatedAt: now,
      });
    }
    await ctx.db.patch(attempt._id, {
      status: "queued", controlRequested: action, controlRequestedAt: now, reconcileAfter,
      leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
      retryReason: `${action} requested; exact provider reconciliation pending`, updatedAt: now,
    });
    await patchJobWithRuntime(ctx, job, {
      status: "pending", stage: `${action} requested`, progress: `${action} requested — reconciling an in-flight provider effect`,
      integrationState: `${action}_requested`, nextRunAt: reconcileAfter,
      activeDeliveryAttemptId: nextDeliveryId, deliveryGeneration: nextGeneration,
      dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
      deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
      heartbeatAt: now,
    });
    return { terminal: false, reconcile: true, outcome: `${action}_requested` };
  }
  if (action === "pause") {
    await ctx.db.patch(attempt._id, {
      status: "queued", leaseOwner: undefined, leaseToken: undefined,
      leaseUntil: undefined, retryReason: "paused by job control", updatedAt: now,
    });
    if (delivery && !["done", "blocked", "abandoned"].includes(delivery.status)) await ctx.db.patch(delivery._id, {
      status: "checkpointed", leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
      retryReason: "paused by job control", heartbeatAt: now, updatedAt: now,
    });
    return { terminal: false, reconcile: false };
  }
  const outcome = action === "steer" ? "stale" : "cancelled";
  const reason = action === "steer" ? "signed review superseded by job steering" : "cancelled by job control";
  const terminal = await writeIntegrationTerminalReceipt(ctx, attempt, outcome, { reason });
  if (!storedTerminalReceipt(terminal)) throw new Error("job control integration receipt could not be canonicalized");
  await ctx.db.patch(attempt._id, {
    status: outcome, outcome, retryReason: reason, terminalReceiptDigest: terminal.receiptDigest,
    leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined, completedAt: now, updatedAt: now,
  });
  if (delivery && !["done", "blocked", "abandoned"].includes(delivery.status)) await ctx.db.patch(delivery._id, {
    status: "blocked", outcome, currentStep: "terminal", terminalReceiptDigest: terminal.receiptDigest,
    leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined, completedAt: now, heartbeatAt: now, updatedAt: now,
  });
  await wakeNextIntegration(ctx, attempt);
  return { terminal: true, outcome, receiptDigest: terminal.receiptDigest };
}

