import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime, patchMissionWithRuntime, readAttemptExecutionAuthority } from "../controlPlane";
import { TERMINAL, closeIntegrationDispatchReceipt, fifoHead } from "./controller-state-ms.impl";
import { appendEvent, carriedIntegrationDelivery, exactFence, fenceArgs } from "./carried-integration-delivery.impl";

export const INTEGRATION_RECONCILIATION_LIMIT = 16;

const MISSION_HORIZON_MS = 14 * 86_400_000;

function reconciliationDelayMs(retries: number) {
  return Math.min(6 * 60 * 60_000, 5 * 60_000 * 2 ** Math.max(0, retries - 1));
}

function reconciliationBudget(attempt: any, now: number) {
  const retries = Number(attempt.cumulativeRetries ?? 0) + 1;
  return {
    retries,
    exhausted: retries > INTEGRATION_RECONCILIATION_LIMIT || now - Number(attempt.createdAt ?? now) >= MISSION_HORIZON_MS,
    nextRunAt: now + reconciliationDelayMs(retries),
  };
}

async function openIntegrationAttention(ctx: any, job: any, attempt: any, now: number) {
  const fingerprint = `integration-reconciliation:${String(attempt._id)}`;
  const existing: any = await ctx.db.query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint)).first();
  const item = {
    fingerprint, project: attempt.repository,
    title: "Mission integration needs reconciliation attention",
    detail: "Automatic reconciliation reached its bounded budget while exact provider truth remained unresolved. The signed receipt and cold effects remain the FIFO head; resume retries this controller authority without rerunning the specialist.",
    evidence: [`Job ${String(job._id)}`, `Integration ${String(attempt._id)}`, `Specialist attempt ${attempt.workAttempt}`],
    severity: "error", impact: 95, urgency: 80, confidence: 1,
    actionClass: "ask", status: "open", jobId: String(job._id), updatedAt: now,
  };
  if (existing) {
    await ctx.db.patch(existing._id, item);
    return existing._id;
  }
  return await ctx.db.insert("attentionItems", { ...item, createdAt: now });
}

/**
 * One transactionally fenced watchdog path for a dead integration controller.
 * It retains the exact review/effect identity and allocates only a delivery
 * generation; the specialist work attempt is never reopened or incremented.
 */
export async function recoverExpiredIntegrationController(ctx: any, attempt: any, now = Date.now()) {
  if (!attempt || TERMINAL.has(attempt.status) || attempt.status === "queued") return null;
  const expiry = Math.min(Number(attempt.leaseUntil ?? 0), Number(attempt.controllerDeadlineAt ?? 0));
  if (expiry >= now) return null;
  const [mission, job] = await Promise.all([ctx.db.get(attempt.missionId), ctx.db.get(attempt.jobId)]);
  const executionAuthority = job
    ? await readAttemptExecutionAuthority(ctx, job, Number(attempt.workAttempt))
    : null;
  const delivery: any = job?.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
  if (!mission || !job || !executionAuthority
    || attempt.authorityDigest !== executionAuthority.authorityDigest
    || attempt.schedulingBindingDigest !== executionAuthority.schedulingBindingDigest
    || attempt.workOrderRevisionId !== executionAuthority.workOrderRevisionId
    || attempt.workOrderRevision !== executionAuthority.workOrderRevision
    || attempt.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || attempt.repository !== executionAuthority.repository
    || attempt.integrationLineage !== executionAuthority.integrationLineage
    || job.integrationAttemptId !== attempt._id
    || delivery?.integrationAttemptId !== attempt._id || delivery.status !== "running"
    || delivery.authorityDigest !== executionAuthority.authorityDigest
    || delivery.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || mission.activeIntegrationAttemptId !== attempt._id) return null;
  const head = await fifoHead(ctx, attempt.missionId, attempt.repository);
  if (!head || head._id !== attempt._id) return null;
  const budget = reconciliationBudget(attempt, now);
  const nextGeneration = Number(delivery.generation) + 1;
  let nextDeliveryId = delivery._id;
  if (!budget.exhausted) {
    const existing: any = await ctx.db.query("deliveryAttempts")
      .withIndex("by_job_source_generation", (q: any) => q.eq("jobId", job._id)
        .eq("sourceWorkAttempt", attempt.workAttempt).eq("generation", nextGeneration)).first();
    if (existing) return null;
    nextDeliveryId = await ctx.db.insert("deliveryAttempts", {
      jobId: job._id, sourceWorkAttempt: attempt.workAttempt, generation: nextGeneration,
      policy: "mission_integration", status: "checkpointed", parentDeliveryAttemptId: delivery._id,
      ...carriedIntegrationDelivery(delivery), heartbeatAt: now, retries: 0,
      cumulativeRetries: budget.retries, currentStep: "queued", retryReason: "integration controller expired",
      createdAt: now, updatedAt: now,
    });
  }
  await ctx.db.patch(delivery._id, budget.exhausted ? {
    status: "checkpointed", leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
    retryReason: "integration reconciliation budget exhausted", heartbeatAt: now, updatedAt: now,
  } : {
    status: "abandoned", completedAt: now, leaseOwner: undefined, leaseToken: undefined,
    leaseUntil: undefined, retryReason: "integration controller expired", updatedAt: now,
  });
  await ctx.db.patch(attempt._id, {
    status: budget.exhausted ? "provider_waiting" : "queued",
    controllerRunId: undefined, leaseOwner: undefined, leaseToken: undefined,
    leaseUntil: undefined, controllerHeartbeatAt: now, retryReason: "integration controller expired",
    cumulativeRetries: budget.retries,
    reconciliationAttentionAt: budget.exhausted ? now : undefined,
    updatedAt: now,
  });
  await patchMissionWithRuntime(ctx, mission, {
    activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
    integrationLeaseUntil: undefined, updatedAt: now,
  });
  await patchJobWithRuntime(ctx, job, {
    status: budget.exhausted ? "needs_input" : "pending",
    stage: budget.exhausted ? "integration attention" : "delivery",
    nextRunAt: budget.exhausted ? undefined : budget.nextRunAt,
    integrationState: budget.exhausted ? "needs_attention"
      : attempt.controlRequested ? `${attempt.controlRequested}_requested` : "retry_due",
    evidenceSummary: budget.exhausted
      ? `integration reconciliation needs attention after ${budget.retries - 1} automatic retries`
      : `expired controller fenced; reconciliation ${budget.retries}/${INTEGRATION_RECONCILIATION_LIMIT} retained`,
    activeDeliveryAttemptId: nextDeliveryId,
    deliveryGeneration: budget.exhausted ? Number(delivery.generation) : nextGeneration,
    dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
    deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
    heartbeatAt: now,
  });
  await appendEvent(ctx, job, budget.exhausted ? "integration_attention" : "integration_retry_due",
    budget.exhausted ? "Automatic reconciliation budget exhausted; provider truth retained as FIFO head" : "Expired integration controller queued for bounded reconciliation", {
      retries: budget.retries, retryLimit: INTEGRATION_RECONCILIATION_LIMIT,
    });
  if (budget.exhausted) await openIntegrationAttention(ctx, job, attempt, now);
  return { integrationAttemptId: attempt._id, jobId: job._id, deliveryAttemptId: nextDeliveryId, attention: budget.exhausted };
}

export const defer = mutation({
  args: { ...fenceArgs, reasonCode: v.string(), reason: v.string() },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    if (!job || !await exactFence(ctx, mission, attempt, args, job)) return false;
    const now = Date.now();
    const budget = reconciliationBudget(attempt, now);
    await ctx.db.patch(attempt._id, {
      // Automatic exhaustion is deliberately nonterminal. A prepared provider
      // effect may still have committed, so this exact authority remains FIFO
      // head until an explicit resume reconciles it.
      status: budget.exhausted ? "provider_waiting" : "queued",
      retryReason: `${args.reasonCode.slice(0, 80)}: ${args.reason.slice(0, 400)}`,
      cumulativeRetries: budget.retries, controllerRunId: undefined,
      leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
      reconciliationAttentionAt: budget.exhausted ? now : undefined,
      updatedAt: now,
    });
    await patchMissionWithRuntime(ctx, mission, {
      activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
      integrationLeaseUntil: undefined, updatedAt: now,
    });
    let nextDeliveryId = job.activeDeliveryAttemptId;
    let nextDeliveryGeneration = Number(job.deliveryGeneration ?? 1);
    if (!budget.exhausted && job.activeDeliveryAttemptId) {
      const prior: any = await ctx.db.get(job.activeDeliveryAttemptId);
      if (prior?.integrationAttemptId === attempt._id) {
        nextDeliveryGeneration += 1;
        nextDeliveryId = await ctx.db.insert("deliveryAttempts", {
          jobId: job._id, sourceWorkAttempt: attempt.workAttempt,
          generation: nextDeliveryGeneration, policy: "mission_integration", status: "checkpointed",
          parentDeliveryAttemptId: prior._id, ...carriedIntegrationDelivery(prior),
          heartbeatAt: now, retries: 0,
          cumulativeRetries: budget.retries, currentStep: "queued", retryReason: args.reasonCode.slice(0, 80),
          createdAt: now, updatedAt: now,
        });
        await ctx.db.patch(prior._id, {
          status: "abandoned", completedAt: now, leaseUntil: undefined,
          retryReason: args.reasonCode.slice(0, 80), updatedAt: now,
        });
      }
    } else if (budget.exhausted && job.activeDeliveryAttemptId) {
      const prior: any = await ctx.db.get(job.activeDeliveryAttemptId);
      if (prior?.integrationAttemptId === attempt._id) await ctx.db.patch(prior._id, {
        status: "checkpointed", leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
        retryReason: "integration reconciliation budget exhausted", heartbeatAt: now, updatedAt: now,
      });
    }
    await patchJobWithRuntime(ctx, job, {
      integrationState: budget.exhausted ? "needs_attention" : "retry_due",
      evidenceSummary: budget.exhausted
        ? `${args.reasonCode.slice(0, 80)} · automatic reconciliation budget exhausted`
        : `${args.reasonCode.slice(0, 80)} · retry ${budget.retries}/${INTEGRATION_RECONCILIATION_LIMIT}`,
      activeDeliveryAttemptId: nextDeliveryId,
      deliveryGeneration: nextDeliveryGeneration,
      dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
      deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
      ...(budget.exhausted ? { status: "needs_input", stage: "integration attention", nextRunAt: undefined }
        : { status: "pending", stage: "delivery", nextRunAt: budget.nextRunAt }),
    });
    await closeIntegrationDispatchReceipt(
      ctx,
      job,
      budget.exhausted ? "integration reconciliation requires attention" : "integration reconciliation continuation queued",
      now,
    );
    await appendEvent(ctx, job, budget.exhausted ? "integration_attention" : "integration_retry_due", args.reason, {
      reasonCode: args.reasonCode.slice(0, 80), retries: budget.retries,
      retryLimit: INTEGRATION_RECONCILIATION_LIMIT,
      sentryRecommendationScope: budget.exhausted ? ["resume", "escalate"] : undefined,
    });
    if (budget.exhausted) await openIntegrationAttention(ctx, job, attempt, now);
    return true;
  },
});

