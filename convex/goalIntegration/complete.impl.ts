import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { insertJobWithRuntime, patchJobWithRuntime, patchMissionWithRuntime, promoteCompletedJobDependents, readAttemptExecutionAuthority } from "../controlPlane";
import { ensureGoalNodeHandoff } from "../goalHandoffs";
import { sealProjectSourceAdmission } from "../../src/lib/source-admission";
import { appendEvent, carriedIntegrationDelivery, exactFence, fenceArgs } from "./carried-integration-delivery.impl";
import { ZERO_OID, integratedEffectChainMatches, resolveIntegrationAttention, terminalReleaseDecisionForAttempt } from "./integration-terminal-receipt-max-bytes.impl";
import { SHA, TERMINAL, closeIntegrationDispatchReceipt, fifoHead, sha256Hex, storedTerminalReceipt, wakeNextIntegration, writeIntegrationTerminalReceipt } from "./controller-state-ms.impl";
import { finalizeMissionControlIfSettled, queueSteeredContinuation } from "./heartbeat.impl";

export const complete = mutation({
  args: { ...fenceArgs, effectId: v.string() },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    if (args.effectId.length < 1 || args.effectId.length > 300) return false;
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    const effect: any = attempt ? await ctx.db.query("integrationProviderEffects")
      .withIndex("by_attempt_effect", (q: any) => q.eq("integrationAttemptId", attempt._id).eq("effectId", args.effectId)).first() : null;
    const effects: any[] = attempt ? await ctx.db.query("integrationProviderEffects")
      .withIndex("by_attempt_prepared", (q: any) => q.eq("integrationAttemptId", attempt._id)).collect() : [];
    if (!job || !await exactFence(ctx, mission, attempt, args, job) || attempt.preparedEffectId !== args.effectId
      || effect?.effectKind !== "update_ref" || effect.observation !== "applied"
      || effect.providerHeadSha !== attempt.preparedIntegrationHeadSha
      || !integratedEffectChainMatches(attempt, effects, args.effectId)
      || String(mission.integrationHeadSha ?? ZERO_OID) !== attempt.expectedIntegrationRefSha) return false;
    const requestedControl = attempt.controlRequested as "pause" | "cancel" | "steer" | undefined;
    const terminalOutcome = requestedControl === "cancel" ? "cancelled" : requestedControl === "steer" ? "stale" : "integrated";
    const terminal = await writeIntegrationTerminalReceipt(ctx, attempt, terminalOutcome, requestedControl
      ? {
          reason: `${requestedControl} requested during the applied final CAS; provider truth reconciled first`,
          appliedFinalEffectId: args.effectId,
        }
      : { appliedFinalEffectId: args.effectId });
    if (!storedTerminalReceipt(terminal)) {
      if (terminal?.blocked) await ctx.db.patch(attempt._id, {
        retryReason: `terminal receipt ${terminal.code}: ${terminal.serializedBytes ?? "lineage"}/${terminal.byteLimit}`,
        updatedAt: Date.now(),
      });
      return false;
    }
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      status: terminalOutcome, outcome: terminalOutcome, terminalReceiptDigest: terminal.receiptDigest,
      controlRequested: undefined, controlRequestedAt: undefined, reconcileAfter: undefined,
      leaseUntil: undefined, completedAt: now, updatedAt: now,
    });
    if (job.activeDeliveryAttemptId) {
      const delivery: any = await ctx.db.get(job.activeDeliveryAttemptId);
      if (delivery?.integrationAttemptId === attempt._id) await ctx.db.patch(delivery._id, {
        status: requestedControl && requestedControl !== "pause" ? "blocked" : "done",
        outcome: requestedControl === "cancel" ? "cancelled" : requestedControl === "steer" ? "stale" : "mission_integrated", currentStep: "terminal",
        terminalReceiptDigest: terminal.receiptDigest, completedAt: now,
        leaseUntil: undefined, updatedAt: now,
      });
    }
    await patchMissionWithRuntime(ctx, mission, {
      integrationHeadSha: attempt.preparedIntegrationHeadSha,
      integrationObservedAt: now,
      integrationGeneration: Math.max(Number(mission.integrationGeneration ?? 0), Number(attempt.generation)),
      activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
      integrationLeaseUntil: undefined, updatedAt: now,
    });
    if (requestedControl === "steer") await queueSteeredContinuation(ctx, job, now);
    else await patchJobWithRuntime(ctx, job, {
      status: requestedControl === "pause" ? "paused" : requestedControl === "cancel" ? "cancelled" : "done",
      stage: requestedControl === "pause" ? "paused" : requestedControl === "cancel" ? "cancelled" : "integrated",
      percent: requestedControl ? job.percent : 100, completedAt: requestedControl === "pause" ? undefined : now, heartbeatAt: now,
      nextRunAt: undefined, integrationState: requestedControl === "cancel" ? "cancelled" : "integrated",
      deliveryStatus: "merged", mergeCommitSha: attempt.preparedIntegrationHeadSha,
      evidenceSummary: `review ${attempt.reviewReceiptDigest.slice(0, 12)} reconciled at ${attempt.preparedIntegrationHeadSha.slice(0, 12)}`,
      progress: requestedControl ? `${requestedControl} preserved after the applied provider ref was reconciled` : "reviewed worker receipt integrated into the mission head",
    });
    await closeIntegrationDispatchReceipt(ctx, job, `integration ${terminalOutcome} terminal receipt persisted`, now);
    const prior = await ctx.db.query("workReceipts")
      .withIndex("by_job_attempt", (q: any) => q.eq("jobId", job._id).eq("attempt", attempt.workAttempt)).first();
    const acceptedResult = String(job.result ?? "").slice(0, 4_000);
    const acceptedEvidence = String(job.verificationNote ?? "").slice(0, 1_000);
    if (!prior) await ctx.db.insert("workReceipts", {
      jobId: job._id, attempt: attempt.workAttempt, status: terminalOutcome === "integrated" ? "succeeded" : terminalOutcome,
      authorityDigest: attempt.authorityDigest,
      schedulingBindingDigest: attempt.schedulingBindingDigest,
      workOrderRevisionId: attempt.workOrderRevisionId,
      workOrderRevision: attempt.workOrderRevision,
      workOrderRevisionDigest: attempt.workOrderRevisionDigest,
      canonicalProjectId: attempt.canonicalProjectId,
      repository: attempt.repository,
      acceptanceEvidence: [String(job.verificationNote ?? "controller review passed")],
      artifacts: [attempt.workerBranch, attempt.integrationBranch, attempt.preparedIntegrationHeadSha],
      verification: "pass", deliveryOutcome: terminalOutcome === "integrated" ? "mission_integrated" : terminalOutcome,
      terminalEventKey: `integration:${String(attempt._id)}:integrated`,
      // The integration receipt has its own exact identity/digest. The work
      // receipt continues to bind the accepted terminal result and evidence.
      resultDigest: await sha256Hex(acceptedResult), evidenceDigest: await sha256Hex(acceptedEvidence),
      reviewReceiptSignature: job.reviewReceiptSignature, reviewDiffSha256: attempt.reviewedDiffSha256,
      reviewReceiptId: attempt.reviewReceiptId, reviewReceiptDigest: attempt.reviewReceiptDigest, createdAt: now,
    });
    if (!requestedControl && terminalOutcome === "integrated") {
      const completed = {
        ...job,
        status: "done",
        stage: "integrated",
        completedAt: now,
        integrationState: "integrated",
        deliveryStatus: "merged",
        mergeCommitSha: attempt.preparedIntegrationHeadSha,
      };
      await ensureGoalNodeHandoff(ctx, completed);
      await promoteCompletedJobDependents(ctx, completed, now);
    }
    await appendEvent(ctx, job, "integration_completed", `Mission integration advanced once to ${attempt.preparedIntegrationHeadSha}`, {
      integrationBase: attempt.expectedIntegrationBaseSha, integrationHead: attempt.preparedIntegrationHeadSha,
      workerHead: attempt.reviewedHeadSha,
    });
    await wakeNextIntegration(ctx, attempt);
    await finalizeMissionControlIfSettled(ctx, mission);
    return true;
  },
});

/** Explicit resume grants one more reconciliation run over the same receipt. */
export async function resumeIntegrationReconciliation(ctx: any, job: any, now = Date.now()) {
  if (job?.status !== "needs_input" || job.integrationState !== "needs_attention" || !job.integrationAttemptId) return false;
  const attempt: any = await ctx.db.get(job.integrationAttemptId);
  const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
  const delivery: any = job.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
  const executionAuthority = await readAttemptExecutionAuthority(ctx, job, Number(attempt?.workAttempt));
  if (!attempt || TERMINAL.has(attempt.status) || !attempt.reconciliationAttentionAt
    || !mission || mission.mode !== "goal" || mission.status !== "running"
    || !executionAuthority || attempt.authorityDigest !== executionAuthority.authorityDigest
    || attempt.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || delivery?.authorityDigest !== executionAuthority.authorityDigest
    || delivery?.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || delivery?.integrationAttemptId !== attempt._id || delivery.status !== "checkpointed") return false;
  const head = await fifoHead(ctx, attempt.missionId, attempt.repository);
  if (!head || head._id !== attempt._id) return false;
  const nextGeneration = Number(delivery.generation) + 1;
  const existing: any = await ctx.db.query("deliveryAttempts")
    .withIndex("by_job_source_generation", (q: any) => q.eq("jobId", job._id)
      .eq("sourceWorkAttempt", attempt.workAttempt).eq("generation", nextGeneration)).first();
  const nextDeliveryId = existing?._id ?? await ctx.db.insert("deliveryAttempts", {
    jobId: job._id, sourceWorkAttempt: attempt.workAttempt, generation: nextGeneration,
    policy: "mission_integration", status: "checkpointed", parentDeliveryAttemptId: delivery._id,
    ...carriedIntegrationDelivery(delivery), heartbeatAt: now, retries: 0,
    cumulativeRetries: Number(attempt.cumulativeRetries ?? delivery.cumulativeRetries ?? 0),
    currentStep: "queued", retryReason: "integration reconciliation resumed by control",
    createdAt: now, updatedAt: now,
  });
  if (!existing) await ctx.db.patch(delivery._id, {
    status: "abandoned", completedAt: now, leaseOwner: undefined, leaseToken: undefined,
    leaseUntil: undefined, retryReason: "integration reconciliation resumed by control", updatedAt: now,
  });
  await ctx.db.patch(attempt._id, {
    status: "queued", reconciliationAttentionAt: undefined,
    controllerRunId: undefined, leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
    retryReason: "integration reconciliation resumed by control", updatedAt: now,
  });
  await patchJobWithRuntime(ctx, job, {
    status: "pending", stage: "delivery", progress: "resuming the same signed integration authority for reconciliation",
    integrationState: "retry_due", nextRunAt: now,
    activeDeliveryAttemptId: nextDeliveryId, deliveryGeneration: nextGeneration,
    dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
    deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
    heartbeatAt: now,
  });
  await resolveIntegrationAttention(ctx, attempt, now);
  await appendEvent(ctx, job, "integration_resumed", "Exact provider reconciliation resumed without rerunning the specialist", {
    retries: Number(attempt.cumulativeRetries ?? 0), deliveryGeneration: nextGeneration,
  });
  return true;
}

export const failFocused = mutation({
  args: { ...fenceArgs, kind: v.union(v.literal("conflict"), v.literal("stale")), reason: v.string() },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    const mission: any = attempt ? await ctx.db.get(attempt.missionId) : null;
    const job: any = attempt ? await ctx.db.get(attempt.jobId) : null;
    if (!job || !await exactFence(ctx, mission, attempt, args, job)) return null;
    const release = await terminalReleaseDecisionForAttempt(ctx, attempt);
    if (!release.releasable || release.state === "applied_final") return null;
    const now = Date.now();
    if (!job.canonicalProjectId || !SHA.test(String(attempt.expectedIntegrationBaseSha ?? ""))
      || !Number.isSafeInteger(attempt.expectedIntegrationBaseObservedAt)
      || Number(attempt.expectedIntegrationBaseObservedAt) <= 0) return null;
    const projectAdmission = await sealProjectSourceAdmission({
      protocolVersion: 2,
      canonicalProjectId: job.canonicalProjectId,
      repository: attempt.repository,
      sourceProvider: "github",
      sourceBranch: attempt.integrationBranch,
      sourceRef: `refs/heads/${attempt.integrationBranch}`,
      sourceHeadSha: String(attempt.expectedIntegrationBaseSha),
      sourceObservedAt: Number(attempt.expectedIntegrationBaseObservedAt),
    });
    const repairId = await insertJobWithRuntime(ctx, {
      repo: attempt.repository,
      task: [
        `Focused ${args.kind} repair for reviewed workstream ${attempt.workstreamId}.`,
        `Original signed receipt ${attempt.reviewReceiptDigest}; worker ${attempt.workerBranch} at ${attempt.reviewedHeadSha}.`,
        `Current mission integration branch ${attempt.integrationBranch} at ${attempt.expectedIntegrationBaseSha}.`,
        `Repair only this receipt against the current integration head. Do not rerun or modify unrelated workstreams.`,
        args.reason.slice(0, 1_000),
      ].join("\n\n"),
      status: "pending", readonly: false, model: "terra", reasoningEffort: "high", mcp: ["context7"],
      missionId: String(mission._id), label: `${args.kind} repair · ${attempt.workstreamId}`.slice(0, 80),
      visibility: "conversation", originThreadId: mission.originThreadId, agentId: job.agentId ?? "paul",
      risk: "high", priority: 99, stage: "queued", percent: 0, progressAt: now, heartbeatAt: now,
      attempt: 1, maxAttempts: 8, nextRunAt: now, parentJobId: String(job._id),
      goalStage: job.goalStage, goalWorkstreamId: `${attempt.workstreamId}-repair-${attempt.generation}`,
      goalWave: attempt.revisionWave, acceptanceCriteria: ["Produce a fresh exact signed receipt against the current integration head"],
      projectAdmission, integrationBranch: attempt.integrationBranch,
      integrationState: "awaiting_review", createdAt: now,
    });
    const repair: any = await ctx.db.get(repairId);
    if (!repair?.workspaceLineage) throw new Error("Focused repair lost its immutable workspace admission");
    const terminal = await writeIntegrationTerminalReceipt(ctx, attempt, args.kind, { reason: args.reason, repairJobId: repairId });
    if (!storedTerminalReceipt(terminal)) throw new Error("focused integration terminal receipt could not be canonicalized");
    await ctx.db.patch(attempt._id, {
      status: args.kind, outcome: args.kind, retryReason: args.reason.slice(0, 500), repairJobId: repairId,
      terminalReceiptDigest: terminal.receiptDigest, leaseUntil: undefined, completedAt: now, updatedAt: now,
    });
    if (job.activeDeliveryAttemptId) {
      const delivery: any = await ctx.db.get(job.activeDeliveryAttemptId);
      if (delivery?.integrationAttemptId === attempt._id) await ctx.db.patch(delivery._id, {
        status: "blocked", outcome: args.kind, currentStep: "terminal",
        terminalReceiptDigest: terminal.receiptDigest, completedAt: now,
        leaseUntil: undefined, updatedAt: now,
      });
    }
    await patchJobWithRuntime(ctx, job, {
      status: "done", stage: "repair queued", completedAt: now, integrationState: args.kind,
      evidenceSummary: `${args.kind}: ${args.reason.slice(0, 300)}`, progress: "review retained; focused integration repair queued",
    });
    await patchMissionWithRuntime(ctx, mission, {
      activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
      integrationLeaseUntil: undefined, agentCount: Number(mission.agentCount ?? 0) + 1, updatedAt: now,
    });
    await appendEvent(ctx, job, `integration_${args.kind}`, args.reason, { repairJobId: String(repairId) });
    await wakeNextIntegration(ctx, attempt);
    return { repairJobId: repairId };
  },
});

