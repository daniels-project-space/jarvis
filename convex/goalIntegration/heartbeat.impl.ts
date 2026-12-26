import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { activateStagedJobWorkOrderRevision, ensureWorkAttempt, patchJobWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { exactFence, fenceArgs } from "./carried-integration-delivery.impl";
import { CONTROLLER_STATE_MS, SHA, closeIntegrationDispatchReceipt, storedTerminalReceipt, wakeNextIntegration, writeIntegrationTerminalReceipt } from "./controller-state-ms.impl";
import { DIGEST, LEASE_MS, MAX_PROVIDER_EFFECTS } from "./integration-terminal-receipt-max-bytes.impl";

export const heartbeat = mutation({
  args: {
    ...fenceArgs,
    state: v.optional(v.union(v.literal("command"), v.literal("provider"), v.literal("reconcile"))),
    // Retained for rolling workers, but callers cannot choose or extend a
    // state deadline. The server owns the fixed budget below.
    deadlineAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    // Job controls clear these two authority leases transactionally. Reading
    // the large job document on every pulse adds no fence that the mission and
    // attempt documents do not already provide.
    if (!await exactFence(ctx, mission, attempt, args)) return false;
    const now = Date.now();
    if (Number(attempt.controllerDeadlineAt ?? 0) <= now) return false;
    const current = String(attempt.controllerState ?? "command") as keyof typeof CONTROLLER_STATE_MS;
    const requested = args.state ?? current;
    const allowed = current === requested
      || (current === "command" && requested === "provider")
      || (current === "provider" && requested === "reconcile");
    if (!allowed) return false;
    const transitioned = requested !== current;
    const until = now + LEASE_MS;
    await ctx.db.patch(attempt._id, {
      leaseUntil: until, controllerHeartbeatAt: now,
      ...(transitioned ? { controllerState: requested, controllerStateSince: now,
        controllerDeadlineAt: now + CONTROLLER_STATE_MS[requested] } : {}),
      updatedAt: now,
    });
    // Control still fences the exact mission token/version transactionally,
    // while the compact attempt row is the sole steady-state liveness write.
    // Mission/UI projections therefore do not invalidate every 30 seconds.
    return true;
  },
});

export const prepare = mutation({
  args: {
    ...fenceArgs, effectId: v.string(),
    effectKind: v.union(v.literal("stage_blob"), v.literal("stage_tree"), v.literal("stage_commit"), v.literal("update_ref")),
    provider: v.literal("github"), providerIdentity: v.string(), providerMethod: v.literal("POST"),
    providerTarget: v.string(), requestDigest: v.string(), expectedIntegrationRefSha: v.optional(v.string()),
    preparedIntegrationHeadSha: v.string(), preparedIntegrationTreeSha: v.string(),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    if (!await exactFence(ctx, mission, attempt, args, job)
      || args.effectId.length < 1 || args.effectId.length > 300
      || !SHA.test(args.preparedIntegrationHeadSha) || !SHA.test(args.preparedIntegrationTreeSha)
      || !DIGEST.test(args.requestDigest)
      || attempt.controlRequested && !await ctx.db.query("integrationProviderEffects")
        .withIndex("by_attempt_effect", (q: any) => q.eq("integrationAttemptId", attempt._id).eq("effectId", args.effectId)).first()
      || (args.effectKind === "update_ref" && args.expectedIntegrationRefSha !== attempt.expectedIntegrationRefSha)) return null;
    const existing: any = await ctx.db.query("integrationProviderEffects")
      .withIndex("by_attempt_effect", (q: any) => q.eq("integrationAttemptId", attempt._id).eq("effectId", args.effectId)).first();
    if (existing) {
      const same = existing.effectKind === args.effectKind && existing.provider === args.provider
        && existing.providerIdentity === args.providerIdentity && existing.providerMethod === args.providerMethod
        && existing.providerTarget === args.providerTarget && existing.requestDigest === args.requestDigest
        && existing.expectedBaseSha === args.expectedIntegrationRefSha
        && existing.headSha === args.preparedIntegrationHeadSha && existing.treeSha === args.preparedIntegrationTreeSha;
      return same ? { replay: true, observation: existing.observation ?? null } : null;
    }
    if (Number(attempt.providerEffectCount ?? 0) >= MAX_PROVIDER_EFFECTS) return null;
    const now = Date.now();
    await ctx.db.insert("integrationProviderEffects", {
      integrationAttemptId: attempt._id,
      effectId: args.effectId, effectKind: args.effectKind, provider: args.provider,
      providerIdentity: args.providerIdentity.slice(0, 500), providerMethod: args.providerMethod,
      providerTarget: args.providerTarget.slice(0, 500), requestDigest: args.requestDigest,
      expectedBaseSha: args.expectedIntegrationRefSha,
      headSha: args.preparedIntegrationHeadSha, treeSha: args.preparedIntegrationTreeSha, preparedAt: now,
    });
    await ctx.db.patch(attempt._id, {
      status: "prepared", providerEffectCount: Number(attempt.providerEffectCount ?? 0) + 1,
      ...(args.effectKind === "update_ref" ? { preparedEffectId: args.effectId } : {}),
      preparedIntegrationHeadSha: args.preparedIntegrationHeadSha,
      preparedIntegrationTreeSha: args.preparedIntegrationTreeSha, updatedAt: now,
    });
    return { replay: false, observation: null };
  },
});

export async function queueSteeredContinuation(ctx: any, job: any, now: number) {
  const nextAttempt = Number(job.attempt ?? 1) + 1;
  if (!job.pendingWorkOrderRevisionId || !job.pendingWorkOrderRevisionDigest) {
    throw new Error("Steering continuation requires an append-only staged work-order revision");
  }
  const pending: any = await ctx.db.get(job.pendingWorkOrderRevisionId);
  if (!pending || pending.revisionDigest !== job.pendingWorkOrderRevisionDigest) {
    throw new Error("Steering continuation lost its staged revision authority");
  }
  const awaitingApproval = pending.approvalRequired === true;
  const revised = await activateStagedJobWorkOrderRevision(ctx, job, {
    status: awaitingApproval ? "awaiting_approval" : "pending",
    approvalStatus: awaitingApproval ? "pending" : undefined,
    stage: awaitingApproval ? "approval" : "queued",
    progress: awaitingApproval
      ? "provider truth reconciled — steering continuation awaits protected approval"
      : "provider truth reconciled — steering continuation queued",
    attempt: nextAttempt, startedAt: undefined, completedAt: undefined, nextRunAt: awaitingApproval ? undefined : now,
    integrationAttemptId: undefined, integrationState: undefined, activeDeliveryAttemptId: undefined,
    reviewReceiptId: undefined, reviewReceiptDigest: undefined, reviewReceiptSignature: undefined,
    verificationVerdict: undefined, verificationNote: undefined, verifiedAt: undefined,
    dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
    workerRuntime: undefined, providerRunState: undefined, providerObservedAt: undefined,
    deliveryLeaseVersion: Math.max(0, Number(job.deliveryLeaseVersion ?? 0)) + 1,
    deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
    heartbeatAt: now,
  });
  await ensureWorkAttempt(ctx, revised, nextAttempt, awaitingApproval ? "awaiting_approval" : "pending", now, { parentAttempt: job.attempt ?? 1 });
  if (awaitingApproval) {
    const approvals = await ctx.db.query("approvals")
      .withIndex("by_job", (q: any) => q.eq("jobId", String(job._id))).take(20);
    if (!approvals.some((approval: any) => approval.status === "pending")) await ctx.db.insert("approvals", {
      jobId: String(job._id), kind: "steering",
      summary: (revised.label || revised.task).slice(0, 240), risk: revised.risk ?? "consequential",
      payload: { repo: revised.repo, agentId: revised.agentId, reason: revised.approvalReason },
      status: "pending", requestedAt: now,
    });
  }
}

export async function finalizeMissionControlIfSettled(ctx: any, mission: any) {
  const requested = mission?.controlRequested as "pause" | "cancel" | undefined;
  if (!requested) return;
  const attempts = await ctx.db.query("integrationAttempts")
    .withIndex("by_mission_generation", (q: any) => q.eq("missionId", mission._id)).take(100);
  if (attempts.some((attempt: any) => attempt.controlRequested)) return;
  const now = Date.now();
  const jobs = await ctx.db.query("jobs").withIndex("by_mission", (q: any) => q.eq("missionId", String(mission._id))).take(100);
  for (const child of jobs) {
    if (["done", "error", "cancelled"].includes(child.status)) continue;
    await patchJobWithRuntime(ctx, child, requested === "pause" ? {
      status: "paused", stage: "paused", progress: "Goal Mode paused after provider reconciliation",
      nextRunAt: undefined, deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
    } : {
      status: "cancelled", stage: "cancelled", progress: "Goal Mode cancelled after provider reconciliation",
      completedAt: now, nextRunAt: undefined, deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
    });
  }
  await patchMissionWithRuntime(ctx, mission, requested === "pause" ? {
    status: "paused", phase: "paused", controlRequested: undefined, controlRequestedAt: undefined,
    activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
    integrationLeaseUntil: undefined, updatedAt: now,
  } : {
    status: "cancelled", phase: "cancelled", controlRequested: undefined, controlRequestedAt: undefined,
    activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
    integrationLeaseUntil: undefined, completedAt: now, updatedAt: now,
  });
}

async function settleRequestedControlWithoutRef(ctx: any, attempt: any, mission: any, job: any) {
  const control = attempt.controlRequested as "pause" | "cancel" | "steer" | undefined;
  if (!control) return false;
  const effects = await ctx.db.query("integrationProviderEffects")
    .withIndex("by_attempt_prepared", (q: any) => q.eq("integrationAttemptId", attempt._id)).collect();
  if (effects.some((effect: any) => !effect.observation || effect.observation === "unknown")) return false;
  if (effects.some((effect: any) => effect.effectKind === "update_ref" && effect.observation === "applied")) return false;
  const now = Date.now();
  const delivery: any = job.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
  if (control === "pause") {
    await ctx.db.patch(attempt._id, {
      status: "queued", controlRequested: undefined, controlRequestedAt: undefined,
      reconcileAfter: undefined,
      controllerRunId: undefined, leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
      retryReason: "paused after exact provider reconciliation", updatedAt: now,
    });
    if (delivery?.integrationAttemptId === attempt._id) await ctx.db.patch(delivery._id, {
      status: "checkpointed", leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
      retryReason: "paused after exact provider reconciliation", heartbeatAt: now, updatedAt: now,
    });
    await patchJobWithRuntime(ctx, job, {
      status: "paused", stage: "paused", progress: "paused after exact provider reconciliation",
      integrationState: "queued", nextRunAt: undefined, deliveryRunId: undefined,
      deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
      heartbeatAt: now,
    });
    await closeIntegrationDispatchReceipt(ctx, job, "integration pause settled after provider reconciliation", now);
    await patchMissionWithRuntime(ctx, mission, {
      activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
      integrationLeaseUntil: undefined, updatedAt: now,
    });
    await finalizeMissionControlIfSettled(ctx, { ...mission, activeIntegrationAttemptId: undefined });
    return true;
  }
  const outcome = control === "cancel" ? "cancelled" : "stale";
  const terminal = await writeIntegrationTerminalReceipt(ctx, attempt, outcome, {
    reason: control === "cancel" ? "cancelled after exact provider reconciliation" : "superseded after exact provider reconciliation",
  });
  if (!storedTerminalReceipt(terminal)) return false;
  await ctx.db.patch(attempt._id, {
    status: outcome, outcome, terminalReceiptDigest: terminal.receiptDigest,
    controlRequested: undefined, controlRequestedAt: undefined, reconcileAfter: undefined, controllerRunId: undefined,
    leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined, completedAt: now, updatedAt: now,
  });
  if (delivery?.integrationAttemptId === attempt._id) await ctx.db.patch(delivery._id, {
    status: "blocked", outcome, currentStep: "terminal", terminalReceiptDigest: terminal.receiptDigest,
    leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
    completedAt: now, heartbeatAt: now, updatedAt: now,
  });
  await patchMissionWithRuntime(ctx, mission, {
    activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
    integrationLeaseUntil: undefined, updatedAt: now,
  });
  if (control === "steer") await queueSteeredContinuation(ctx, job, now);
  else await patchJobWithRuntime(ctx, job, {
    status: "cancelled", stage: "cancelled", completedAt: now, nextRunAt: undefined,
    integrationState: "cancelled", progress: "cancelled after exact provider reconciliation",
    deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
  });
  await closeIntegrationDispatchReceipt(ctx, job, `integration ${outcome} terminal receipt persisted`, now);
  await wakeNextIntegration(ctx, attempt);
  await finalizeMissionControlIfSettled(ctx, mission);
  return true;
}

export const settleControl = mutation({
  args: { ...fenceArgs },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    if (!job || !await exactFence(ctx, mission, attempt, args, job)) return false;
    return await settleRequestedControlWithoutRef(ctx, attempt, mission, job);
  },
});

