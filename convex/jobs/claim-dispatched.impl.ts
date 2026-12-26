import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { attemptWorkspaceKey } from "../../src/lib/workspace-protocol";
import { claimDisposition } from "../../src/lib/durable-attempt-protocol";
import { observedTriggerMachineReason, type TriggerAgentMachinePreset, type TriggerAgentMachineReason } from "../../src/lib/trigger-machine";
import { patchJobWithRuntime, quarantineJobRuntime, readAttemptExecutionAuthority, readJobSchedulingAuthority } from "../controlPlane";
import { appendAttemptEvidence, attemptFor, deliveryAttemptFor } from "./dispatch-lease-ms.impl";
import { claimedJob, dispatchReceiptByDigest, dispatchReceiptMatchesRequest, upstreamEvidenceForClaim } from "./dispatch-receipt-by-digest.impl";
import { ensureAttempt, heartbeatProtocolRollout } from "./ensure-attempt.impl";

// Bind one reserved job to one Trigger run. Late/retried platform deliveries
// are harmless: only the exact live dispatch id can cross this fence.
export const claimDispatched = mutation({
  args: {
    jobId: v.id("jobs"),
    dispatchId: v.string(),
    workerRunId: v.string(),
    // Version 2 means this claim requires the exact Trigger-run heartbeat
    // fence. Optional only during the rolling-deploy bridge for older runs.
    heartbeatProtocolVersion: v.optional(v.literal(2)),
    expectedAttempt: v.optional(v.number()),
    dispatchGeneration: v.optional(v.number()),
    dispatchPhase: v.optional(v.string()),
    dispatchReceiptDigest: v.optional(v.string()),
    dispatchPayloadDigest: v.optional(v.string()),
    authorityDigest: v.optional(v.string()),
    workOrderRevisionDigest: v.optional(v.string()),
    triggerMachinePreset: v.optional(v.string()),
    triggerMachineReason: v.optional(v.string()),
    triggerObservedMachinePreset: v.optional(v.string()),
    triggerPlatformAttempt: v.optional(v.number()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const now = Date.now();
    const j: any = await ctx.db.get(a.jobId);
    if (j && j.admissionProtocolVersion !== 2) return {
      executable: false,
      held: true,
      code: "protocol_v1_admission_held",
      jobId: j._id,
    } as any;
    if (j && !await readJobSchedulingAuthority(ctx, j)) {
      await quarantineJobRuntime(ctx, j);
      return null;
    }
    const attemptNumber = j?.attempt ?? 1;
    const priorAttempt = j ? await attemptFor(ctx, a.jobId, attemptNumber) : null;
    const executionAuthority = j ? await readAttemptExecutionAuthority(ctx, j, attemptNumber) : null;
    const dispatchReceipt = typeof a.dispatchReceiptDigest === "string"
      ? await dispatchReceiptByDigest(ctx, a.dispatchReceiptDigest)
      : null;
    let triggerObservedReason = a.triggerMachineReason;
    if (j && !executionAuthority) {
      await quarantineJobRuntime(ctx, j);
      return null;
    }
    if (j?.triggerMachinePreset) {
      const observedReason = observedTriggerMachineReason({
        admittedPreset: j.triggerMachinePreset as TriggerAgentMachinePreset,
        admittedReason: j.triggerMachineReason as TriggerAgentMachineReason,
        actualPreset: String(a.triggerObservedMachinePreset ?? ""),
        triggerAttempt: Number(a.triggerPlatformAttempt),
      });
      if (a.expectedAttempt !== attemptNumber
        || a.authorityDigest !== executionAuthority?.authorityDigest
        || a.workOrderRevisionDigest !== executionAuthority?.workOrderRevisionDigest
        || a.triggerMachinePreset !== j.triggerMachinePreset
        || a.triggerMachineReason !== j.triggerMachineReason
        || !dispatchReceiptMatchesRequest(dispatchReceipt, j, a)
        || j.dispatchReceiptDigest !== dispatchReceipt?.receiptDigest
        || j.dispatchPayloadDigest !== dispatchReceipt?.payloadDigest
        || Number(j.dispatchGeneration) !== Number(dispatchReceipt?.generation)
        || j.dispatchPhase !== dispatchReceipt?.phase
        || !["reserved", "reconciling", "claimed"].includes(String(dispatchReceipt?.status))
        || (dispatchReceipt?.status === "claimed"
          && dispatchReceipt.workerRunId !== a.workerRunId.slice(0, 120))
        || !Number.isSafeInteger(a.triggerPlatformAttempt) || Number(a.triggerPlatformAttempt) < 1
        || !observedReason) return {
          executable: false,
          held: true,
          code: "trigger_launch_authority_held",
          jobId: j._id,
        };
      triggerObservedReason = observedReason;
    }
    // Trigger can redeliver after Convex committed the claim but before the
    // worker received the response. Recover exactly the already-bound launch;
    // a competing Trigger session is fenced rather than stranding `running`.
    const disposition = claimDisposition({
      jobStatus: j?.status ?? "missing", jobDispatchId: j?.dispatchId,
      requestDispatchId: a.dispatchId, requestWorkerRunId: a.workerRunId, attempt: priorAttempt,
    });
    // `heartbeatProtocolVersion` used to be absent, so keep an exact
    // response-lost replay alive during rollout. Once a V2 worker has
    // announced itself, though, a new versionless claim must not establish an
    // unfenced heartbeat lease for a later retry.
    if (a.heartbeatProtocolVersion !== 2) {
      const rollout = await heartbeatProtocolRollout(ctx);
      const runId = a.workerRunId.slice(0, 120);
      const replayOfExistingLegacyClaim = priorAttempt?.heartbeatProtocolVersion !== 2
        && (priorAttempt?.workerRunId === runId || j?.deliveryRunId === runId);
      if (rollout && !replayOfExistingLegacyClaim) return {
        executable: false,
        held: true,
        code: "heartbeat_protocol_v2_required",
        jobId: j?._id,
      } as any;
    }
    const observedMachinePatch = j?.triggerMachinePreset ? {
      triggerObservedMachinePreset: a.triggerObservedMachinePreset,
      triggerObservedMachineReason: triggerObservedReason,
      triggerPlatformAttempt: a.triggerPlatformAttempt,
    } : {};
    // Do not execute a dependency query on a redelivery. The original response
    // may have been lost after commit; this is an immutable replay envelope.
    if (disposition === "replay") {
      if (dispatchReceipt?.status !== "claimed"
        || dispatchReceipt.workerRunId !== a.workerRunId.slice(0, 120)) return null;
      if (Object.keys(observedMachinePatch).length) {
        await patchJobWithRuntime(ctx, j, observedMachinePatch);
        if (priorAttempt) await ctx.db.patch(priorAttempt._id, observedMachinePatch);
      }
      return await claimedJob(ctx, { ...j, ...observedMachinePatch }, priorAttempt?.upstreamEvidence ?? []);
    }
    if (j?.status === "running" && j.dispatchId === a.dispatchId && j.deliveryRunId === a.workerRunId.slice(0, 120)
      && j.verificationVerdict === "pass" && j.reviewReceiptId) {
      if (Object.keys(observedMachinePatch).length) {
        await patchJobWithRuntime(ctx, j, observedMachinePatch);
        if (priorAttempt) await ctx.db.patch(priorAttempt._id, observedMachinePatch);
      }
      return await claimedJob(ctx, { ...j, ...observedMachinePatch }, priorAttempt?.upstreamEvidence ?? []);
    }
    if (
      !j ||
      j.status !== "dispatching" ||
      j.dispatchId !== a.dispatchId ||
      !dispatchReceipt
    ) return null;
    const deliveryContinuation = j.verificationVerdict === "pass" && Boolean(j.reviewReceiptId);
    if (priorAttempt?.workerRunId && deliveryContinuation) {
      if (priorAttempt.workerRunId === a.workerRunId.slice(0, 120)) return null;
      const generation = Math.max(1, Number(j.deliveryGeneration ?? 1));
      const existingDelivery = await deliveryAttemptFor(ctx, a.jobId, attemptNumber, generation);
      // A lost response may only replay the immutable generation/run binding.
      if (existingDelivery && ((existingDelivery.dispatchId && existingDelivery.dispatchId !== a.dispatchId) || (existingDelivery.deliveryRunId && existingDelivery.deliveryRunId !== a.workerRunId.slice(0, 120)))) return null;
      const review: any = j.reviewReceiptId ? await ctx.db.get(j.reviewReceiptId) : null;
      if (!review || review.authorityDigest !== executionAuthority?.authorityDigest
        || review.workOrderRevisionDigest !== executionAuthority?.workOrderRevisionDigest) return null;
      const deliveryId = existingDelivery?._id ?? await ctx.db.insert("deliveryAttempts", {
        jobId: a.jobId, sourceWorkAttempt: attemptNumber, generation,
        authorityDigest: review?.authorityDigest,
        schedulingBindingDigest: review?.schedulingBindingDigest,
        workOrderRevisionId: review?.workOrderRevisionId,
        workOrderRevision: review?.workOrderRevision,
        workOrderRevisionDigest: review?.workOrderRevisionDigest,
        canonicalProjectId: review?.canonicalProjectId,
        repository: review?.repository,
        missionGroupId: j.missionGroupId,
        dispatchId: a.dispatchId, deliveryRunId: a.workerRunId.slice(0, 120),
        policy: String(j.deliveryMode ?? "manual"), status: "running",
        sourceDispatchId: a.dispatchId,
        reviewReceiptId: j.reviewReceiptId, reviewReceiptDigest: j.reviewReceiptDigest,
        reviewKeyId: review?.keyId,
        reviewLineage: j.reviewReceiptId && j.reviewReceiptDigest ? [{
          sourceWorkAttempt: attemptNumber, reviewReceiptId: j.reviewReceiptId,
          reviewReceiptDigest: j.reviewReceiptDigest, keyId: review?.keyId,
        }] : undefined,
        reviewedHeadSha: review?.headSha, reviewedBaseSha: review?.baseSha,
        reviewedHeadTreeSha: review?.headTreeSha, reviewedDiffSha256: review?.diffSha256,
        heartbeatAt: now, retries: 0, cumulativeRetries: 0, currentStep: "preflight", createdAt: now, updatedAt: now,
      });
      if (existingDelivery) await ctx.db.patch(deliveryId, {
        dispatchId: a.dispatchId, sourceDispatchId: existingDelivery.sourceDispatchId ?? a.dispatchId,
        deliveryRunId: a.workerRunId.slice(0, 120), status: "running",
        currentStep: existingDelivery.currentStep === "queued" ? "preflight" : existingDelivery.currentStep,
        heartbeatAt: now, updatedAt: now,
      });
      await patchJobWithRuntime(ctx, j, {
        status: "running", stage: "delivery", progress: "resuming verified controller delivery", startedAt: now,
        heartbeatAt: now, nextRunAt: undefined, dispatchLeaseUntil: undefined, dispatchId: a.dispatchId,
        workerRunId: a.workerRunId.slice(0, 120), deliveryRunId: a.workerRunId.slice(0, 120), deliveryGeneration: generation, activeDeliveryAttemptId: deliveryId, workerRuntime: "trigger",
        triggerObservedMachinePreset: a.triggerObservedMachinePreset,
        triggerObservedMachineReason: triggerObservedReason,
        triggerPlatformAttempt: a.triggerPlatformAttempt,
        providerRunState: "executing", providerObservedAt: now,
      });
      await ctx.db.patch(dispatchReceipt._id, {
        status: "claimed",
        workerRunId: a.workerRunId.slice(0, 120),
        leaseUntil: undefined,
        updatedAt: now,
      });
      await appendAttemptEvidence(ctx, j, "delivery_resumed", "Trusted controller resumed verified delivery without rerunning the specialist", {
        stage: "delivery", evidenceKind: "delivery", eventKey: `delivery-resume:${j.attempt ?? 1}:${a.dispatchId}`,
      });
      // `ctx.db.patch` does not mutate a document returned by `get`. Build
      // the claim from the committed authority rows so the first controller
      // response has exactly the same fence as a lost-response replay.
      const committedJob = await ctx.db.get(a.jobId);
      const committedAttempt = committedJob ? await attemptFor(ctx, a.jobId, attemptNumber) : null;
      return committedJob ? await claimedJob(ctx, committedJob, committedAttempt?.upstreamEvidence ?? []) : null;
    }
    if (priorAttempt?.workerRunId || (priorAttempt?.dispatchId && priorAttempt.dispatchId !== a.dispatchId)) {
      // A stale platform redelivery must not replace the original workspace
      // or session receipt. It cannot cross the launch fence a second time.
      return null;
    }
    // Legacy rows may have been reserved before attempt rows existed. Create
    // that missing causal record before changing jobs to running; otherwise a
    // lost response could strand a running job with no replay binding.
    const attempt = priorAttempt ?? await ensureAttempt(ctx, a.jobId, attemptNumber, "dispatching", now, { dispatchId: a.dispatchId });
    if (attempt.dispatchId && attempt.dispatchId !== a.dispatchId) return null;
    const upstreamEvidence = await upstreamEvidenceForClaim(ctx, j);
    if (!upstreamEvidence) return null;
    await patchJobWithRuntime(ctx, j, {
      status: "running",
      stage: "starting",
      progress: "starting secure workspace",
      percent: Math.max(2, j.percent ?? 0),
      startedAt: now,
      heartbeatAt: now,
      progressAt: now,
      stalledAt: undefined,
      stallReason: undefined,
      nextRunAt: undefined,
      dispatchLeaseUntil: undefined,
      workerRunId: a.workerRunId.slice(0, 120),
      // This belongs to the current claim, not the job forever. An older
      // worker may legitimately claim a later retry during the rollout.
      heartbeatProtocolVersion: a.heartbeatProtocolVersion,
      dispatchId: a.dispatchId,
      workerRuntime: "trigger",
      triggerObservedMachinePreset: a.triggerObservedMachinePreset,
      triggerObservedMachineReason: triggerObservedReason,
      triggerPlatformAttempt: a.triggerPlatformAttempt,
      providerRunState: "executing",
      providerObservedAt: now,
    });
    await ctx.db.patch(dispatchReceipt._id, {
      status: "claimed",
      workerRunId: a.workerRunId.slice(0, 120),
      leaseUntil: undefined,
      updatedAt: now,
    });
    // Bind dispatch, worker identities and the exact upstream snapshot in the
    // same transaction as running. This makes exact lost-response replay
    // reachable while fencing every competing delivery.
    const workspaceLineage = String(j.workspaceLineage ?? `sandbox:${String(a.jobId)}:lineage:1`);
    const workspaceKey = attemptWorkspaceKey(workspaceLineage, j.attempt ?? 1);
    await ctx.db.patch(attempt._id, {
      status: "running",
      workspaceKey,
      workspaceLineage,
      workerBranch: j.workerBranch,
      sessionId: a.workerRunId.slice(0, 120),
      workerRunId: a.workerRunId.slice(0, 120),
      heartbeatProtocolVersion: a.heartbeatProtocolVersion,
      dispatchId: a.dispatchId,
      dispatchGeneration: dispatchReceipt.generation,
      dispatchPhase: dispatchReceipt.phase,
      dispatchReceiptId: dispatchReceipt._id,
      dispatchReceiptDigest: dispatchReceipt.receiptDigest,
      dispatchPayloadDigest: dispatchReceipt.payloadDigest,
      triggerMachinePreset: dispatchReceipt.triggerMachinePreset,
      triggerMachineReason: dispatchReceipt.triggerMachineReason,
      triggerObservedMachinePreset: a.triggerObservedMachinePreset,
      triggerObservedMachineReason: triggerObservedReason,
      triggerPlatformAttempt: a.triggerPlatformAttempt,
      upstreamEvidence,
      launchedAt: now,
      livenessAt: now,
      progressAt: now,
      lastEventAt: now,
    });
    await appendAttemptEvidence(ctx, j, "started", `Attempt ${j.attempt ?? 1} started`, {
      stage: "starting",
      percent: Math.max(2, j.percent ?? 0),
      evidenceKind: "attempt_launch",
      data: { workspace: workspaceKey, workspaceLineage, workerBranch: j.workerBranch, session: a.workerRunId.slice(0, 120) },
    });
    // Never use the pre-patch object here. Convex documents are immutable
    // snapshots, unlike the old unit-test fake; returning it lost the newly
    // committed worker and delivery fence on an initial response.
    const committedJob = await ctx.db.get(a.jobId);
    const committedAttempt = committedJob ? await attemptFor(ctx, a.jobId, attemptNumber) : null;
    return committedJob ? await claimedJob(ctx, committedJob, committedAttempt?.upstreamEvidence ?? []) : null;
  },
});

