import { query, type MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { patchJobWithRuntime, readAttemptExecutionAuthority } from "../controlPlane";
import { INTEGRATION_EFFECT_COLUMNS, INTEGRATION_TERMINAL_MAX_DELIVERIES, INTEGRATION_TERMINAL_MAX_WORK_ATTEMPTS, INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES, INTEGRATION_TERMINAL_RECEIPT_TARGET_BYTES, MAX_PROVIDER_EFFECTS, canonicalValue, compactEffectManifest, integrationEffectManifest, integrationTerminalReceiptByteGuard, integrationTerminalReleaseDecision, resolveIntegrationAttention, serializedBytes, terminalReleaseDecisionForAttempt } from "./integration-terminal-receipt-max-bytes.impl";
import type { ReceiptWriteBlocked } from "./integration-terminal-receipt-max-bytes.impl";
import { NONTERMINAL } from "./nonterminal.impl";

export const CONTROLLER_STATE_MS = { command: 2 * 60_000, provider: 5 * 60_000, reconcile: 2 * 60_000 } as const;

export const SHA = /^[0-9a-f]{40,64}$/i;

export const TERMINAL = new Set(["integrated", "conflict", "stale", "cancelled", "exhausted", "parked"]);

export async function sha256Hex(value: string) {
  const bytes = new TextEncoder().encode(value);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function closeIntegrationDispatchReceipt(
  ctx: MutationCtx,
  job: Pick<Doc<"jobs">, "dispatchReceiptId" | "dispatchId" | "deliveryRunId" | "dispatchReceiptDigest" | "dispatchPayloadDigest">,
  reason: string,
  now = Date.now(),
) {
  if (!job?.dispatchReceiptId || !job.dispatchId || !job.deliveryRunId) return false;
  const receipt = await ctx.db.get(job.dispatchReceiptId);
  if (!receipt
    || receipt.status !== "claimed"
    || receipt.dispatchId !== job.dispatchId
    || receipt.workerRunId !== job.deliveryRunId
    || receipt.receiptDigest !== job.dispatchReceiptDigest
    || receipt.payloadDigest !== job.dispatchPayloadDigest) return false;
  await ctx.db.patch(receipt._id, {
    status: "closed",
    closeReason: reason.slice(0, 180),
    leaseUntil: undefined,
    closedAt: now,
    updatedAt: now,
  });
  return true;
}

export function storedTerminalReceipt(value: any): value is { receiptDigest: string; receiptJson: string; outcome: string } {
  return Boolean(value && value.blocked !== true && typeof value.receiptDigest === "string");
}

/** Build and insert a canonical terminal receipt only from authoritative rows. */
export async function writeIntegrationTerminalReceipt(ctx: any, attempt: any, outcome: string, detail?: {
  reason?: string;
  repairJobId?: any;
  cumulativeRetries?: number;
  appliedFinalEffectId?: string;
}) {
  const [existing, mission, job, review, workAttempts, deliveryAttempts, coldEffects] = await Promise.all([
    ctx.db.query("integrationTerminalReceipts")
      .withIndex("by_attempt", (q: any) => q.eq("integrationAttemptId", attempt._id)).first(),
    ctx.db.get(attempt.missionId),
    ctx.db.get(attempt.jobId),
    ctx.db.get(attempt.reviewReceiptId),
    ctx.db.query("workAttempts").withIndex("by_job_attempt", (q: any) => q.eq("jobId", attempt.jobId)).collect(),
    ctx.db.query("deliveryAttempts").withIndex("by_job", (q: any) => q.eq("jobId", attempt.jobId)).collect(),
    ctx.db.query("integrationProviderEffects").withIndex("by_attempt_prepared", (q: any) => q.eq("integrationAttemptId", attempt._id)).collect(),
  ]);
  if (!mission || !job || !review
    || review.jobId !== attempt.jobId || review.attempt !== attempt.workAttempt
    || review.receiptDigest !== attempt.reviewReceiptDigest
    || review.repository !== attempt.repository || review.workerBranch !== attempt.workerBranch
    || review.sourceBranch !== job.sourceBranch || review.workspaceLineage !== job.workspaceLineage
    || review.retryLineage !== job.retryLineage
    || review.baseSha !== attempt.reviewedBaseSha || review.headSha !== attempt.reviewedHeadSha
    || review.headTreeSha !== attempt.reviewedHeadTreeSha || review.diffSha256 !== attempt.reviewedDiffSha256
    || !SHA.test(String(job.sourceHeadSha ?? "")) || review.baseSha !== job.sourceHeadSha) return null;
  const executionAuthority = await readAttemptExecutionAuthority(ctx, job, Number(attempt.workAttempt));
  if (!executionAuthority
    || attempt.authorityDigest !== executionAuthority.authorityDigest
    || attempt.schedulingBindingDigest !== executionAuthority.schedulingBindingDigest
    || attempt.workOrderRevisionId !== executionAuthority.workOrderRevisionId
    || attempt.workOrderRevision !== executionAuthority.workOrderRevision
    || attempt.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || review.authorityDigest !== executionAuthority.authorityDigest
    || review.schedulingBindingDigest !== executionAuthority.schedulingBindingDigest
    || review.workOrderRevisionId !== executionAuthority.workOrderRevisionId
    || review.workOrderRevision !== executionAuthority.workOrderRevision
    || review.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest) return null;
  const delivery: any = job.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
  if (!delivery || delivery.integrationAttemptId !== attempt._id
    || delivery.sourceWorkAttempt !== attempt.workAttempt
    || delivery.reviewReceiptId !== attempt.reviewReceiptId
    || delivery.reviewReceiptDigest !== attempt.reviewReceiptDigest
    || delivery.reviewedBaseSha !== attempt.reviewedBaseSha
    || delivery.reviewedHeadSha !== attempt.reviewedHeadSha
    || delivery.authorityDigest !== executionAuthority.authorityDigest
    || delivery.schedulingBindingDigest !== executionAuthority.schedulingBindingDigest
    || delivery.workOrderRevisionId !== executionAuthority.workOrderRevisionId
    || delivery.workOrderRevision !== executionAuthority.workOrderRevision
    || delivery.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
    || delivery.reviewedHeadTreeSha !== attempt.reviewedHeadTreeSha
    || delivery.reviewedDiffSha256 !== attempt.reviewedDiffSha256) return null;
  const repair: any = detail?.repairJobId ? await ctx.db.get(detail.repairJobId) : null;
  const orderedEffects = [...(coldEffects.length ? coldEffects : (attempt.effects ?? []))]
    .sort((left: any, right: any) => left.preparedAt - right.preparedAt || left.effectId.localeCompare(right.effectId));
  // Full provider ids/responses remain in one cold row. The terminal manifest
  // carries exact digests, so its size is independent of response bodies,
  // provider URLs, and caller-sized effect ids.
  const effects = await Promise.all(orderedEffects.map(integrationEffectManifest));
  if (effects.length > MAX_PROVIDER_EFFECTS) return null;
  const orderedEffectIdentityDigest = await sha256Hex(JSON.stringify(effects));
  const release = integrationTerminalReleaseDecision(attempt, orderedEffects);
  if (!release.releasable) return {
    blocked: true, code: "provider_effects_unresolved", byteLimit: INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES,
  } satisfies ReceiptWriteBlocked;
  if (release.state === "applied_final" && detail?.appliedFinalEffectId !== release.finalEffectId) return {
    blocked: true, code: "applied_final_requires_completion", byteLimit: INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES,
  } satisfies ReceiptWriteBlocked;
  if (outcome === "integrated" && release.state !== "applied_final") return null;
  if (existing) return existing.outcome === outcome
    && existing.workOrderRevisionDigest === executionAuthority.workOrderRevisionDigest ? existing : null;
  const sourceAttempt = workAttempts.find((row: any) => row.attempt === attempt.workAttempt);
  if (!sourceAttempt || sourceAttempt.authorityDigest !== executionAuthority.authorityDigest
    || sourceAttempt.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest) return null;
  const orderedWorkAttempts = workAttempts.sort((a: any, b: any) => a.attempt - b.attempt || String(a._id).localeCompare(String(b._id)));
  const orderedDeliveries = deliveryAttempts
    .filter((row: any) => row.jobId === attempt.jobId && row.integrationAttemptId === attempt._id)
    .sort((left: any, right: any) => left.generation - right.generation || String(left._id).localeCompare(String(right._id)));
  const workspaceAttemptManifests = orderedWorkAttempts.map((row: any) => ({
    id: String(row._id), attempt: row.attempt, parentAttempt: row.parentAttempt ?? null, workspaceKey: row.workspaceKey ?? null,
    workOrderRevisionDigest: row.workOrderRevisionDigest ?? null,
    workspaceLineage: row.workspaceLineage ?? null, workerBranch: row.workerBranch ?? null,
    sourceHeadSha: row.sourceHeadSha ?? null, parentCheckpointHeadSha: row.parentCheckpointHeadSha ?? null,
    checkpointHeadSha: row.checkpointHeadSha ?? null, workerRunId: row.workerRunId ?? null,
    providerWorkspaceId: row.providerWorkspaceId ?? null, providerSessionId: row.providerSessionId ?? null,
  }));
  const deliveryManifests = orderedDeliveries.map((row: any) => ({
    id: String(row._id), generation: row.generation,
    workOrderRevisionDigest: row.workOrderRevisionDigest ?? null,
    parentDeliveryAttemptId: row.parentDeliveryAttemptId ? String(row.parentDeliveryAttemptId) : null,
    sourceWorkAttempt: row.sourceWorkAttempt, deliveryRunId: row.deliveryRunId ?? null,
    reviewReceiptId: row.reviewReceiptId ? String(row.reviewReceiptId) : null,
    reviewReceiptDigest: row.reviewReceiptDigest ?? null, reviewKeyId: row.reviewKeyId ?? null,
    cumulativeRetries: row.cumulativeRetries ?? 0, currentStep: row.currentStep ?? null,
    status: row.status, outcome: row.outcome ?? null,
  }));
  const receiptCore = {
    version: 1,
    kind: "mission_integration_terminal",
    outcome,
    mission: {
      id: String(mission._id), repository: attempt.repository, primaryRepository: mission.primaryRepo ?? null,
      workstreamId: attempt.workstreamId, revisionWave: attempt.revisionWave,
    },
    job: {
      id: String(job._id), workAttempt: attempt.workAttempt, parentJobId: job.parentJobId ?? null,
      retryLineage: job.retryLineage ?? null, workspaceLineage: job.workspaceLineage ?? null,
      workOrderRevision: executionAuthority.workOrderRevision,
      workOrderRevisionDigest: executionAuthority.workOrderRevisionDigest,
    },
    review: {
      id: String(review._id), digest: review.receiptDigest, keyId: review.keyId ?? "legacy-v1",
      signature: review.signature, agentEvidenceSha256: review.agentEvidenceSha256,
    },
    source: { branch: job.sourceBranch ?? attempt.sourceBranch, headSha: job.sourceHeadSha ?? null },
    worker: {
      branch: attempt.workerBranch, reviewedBaseSha: attempt.reviewedBaseSha,
      reviewedHeadSha: attempt.reviewedHeadSha, reviewedHeadTreeSha: attempt.reviewedHeadTreeSha,
      reviewedDiffSha256: attempt.reviewedDiffSha256,
    },
    integration: {
      attemptId: String(attempt._id), branch: attempt.integrationBranch, generation: attempt.generation,
      deliveryGeneration: delivery?.generation ?? job.deliveryGeneration ?? null,
      cumulativeRetries: detail?.cumulativeRetries ?? attempt.cumulativeRetries,
      expectedBaseSha: attempt.expectedIntegrationBaseSha ?? null,
      expectedBaseObservedAt: attempt.expectedIntegrationBaseObservedAt ?? null,
      expectedRefSha: attempt.expectedIntegrationRefSha ?? null,
      preparedHeadSha: attempt.preparedIntegrationHeadSha ?? null,
      preparedTreeSha: attempt.preparedIntegrationTreeSha ?? null,
    },
    controller: {
      runId: attempt.controllerRunId ?? null, leaseVersion: attempt.leaseVersion,
      deliveryRunId: delivery?.deliveryRunId ?? job.deliveryRunId ?? null,
    },
    terminal: {
      outcome, reason: detail?.reason?.slice(0, 500) ?? attempt.retryReason ?? null,
      deliveryStatus: outcome === "integrated" ? "done" : "blocked",
      deliveryOutcome: outcome === "integrated" ? "mission_integrated" : outcome,
      focusedRepair: repair ? {
        jobId: String(repair._id), parentJobId: repair.parentJobId ?? null,
        workerBranch: repair.workerBranch ?? null, workspaceLineage: repair.workspaceLineage ?? null,
        retryLineage: repair.retryLineage ?? null,
      } : null,
    },
  };
  const inlineReceipt = canonicalValue({
    ...receiptCore,
    lineageMode: "inline",
    workspaceAttempts: workspaceAttemptManifests,
    deliveryLineage: deliveryManifests,
    providerEffects: {
      count: effects.length, orderedEffectIdentityDigest,
      columns: INTEGRATION_EFFECT_COLUMNS, ordered: effects.map(compactEffectManifest),
    },
  });
  const inlineJson = JSON.stringify(inlineReceipt);
  const compactMode = orderedWorkAttempts.length > INTEGRATION_TERMINAL_MAX_WORK_ATTEMPTS
    || orderedDeliveries.length > INTEGRATION_TERMINAL_MAX_DELIVERIES
    || serializedBytes(inlineJson) > INTEGRATION_TERMINAL_RECEIPT_TARGET_BYTES;
  const boundedEnds = <T>(rows: T[]) => ({ head: rows.slice(0, 2), tail: rows.slice(Math.max(2, rows.length - 2)) });
  const compactWorkSummary = workspaceAttemptManifests.map((row: any) => ({
    id: row.id, attempt: row.attempt, parentAttempt: row.parentAttempt,
    sourceHeadSha: row.sourceHeadSha, checkpointHeadSha: row.checkpointHeadSha,
  }));
  const compactDeliverySummary = deliveryManifests.map((row: any) => ({
    id: row.id, generation: row.generation, sourceWorkAttempt: row.sourceWorkAttempt,
    cumulativeRetries: row.cumulativeRetries, status: row.status, outcome: row.outcome,
  }));
  const compactEffects = effects.map(compactEffectManifest);
  const finalEffectIndex = orderedEffects.findIndex((effect: any) => effect.effectId === attempt.preparedEffectId);
  const receipt = compactMode ? canonicalValue({
    ...receiptCore,
    version: 2,
    lineageMode: "compact_manifest",
    workspaceAttempts: {
      count: workspaceAttemptManifests.length,
      orderedDigest: await sha256Hex(JSON.stringify(canonicalValue(workspaceAttemptManifests))),
      ...boundedEnds(compactWorkSummary),
    },
    deliveryLineage: {
      count: deliveryManifests.length,
      orderedDigest: await sha256Hex(JSON.stringify(canonicalValue(deliveryManifests))),
      ...boundedEnds(compactDeliverySummary),
    },
    providerEffects: {
      count: effects.length, orderedEffectIdentityDigest, columns: INTEGRATION_EFFECT_COLUMNS,
      mode: "compact_manifest", ...boundedEnds(compactEffects),
      final: finalEffectIndex >= 0 ? compactEffects[finalEffectIndex] : null,
    },
  }) : inlineReceipt;
  const receiptJson = compactMode ? JSON.stringify(receipt) : inlineJson;
  const receiptGuard = integrationTerminalReceiptByteGuard(receiptJson);
  if (receiptGuard.blocked) return receiptGuard;
  const receiptDigest = await sha256Hex(receiptJson);
  const id = await ctx.db.insert("integrationTerminalReceipts", {
    missionId: attempt.missionId, jobId: attempt.jobId, integrationAttemptId: attempt._id,
    workOrderRevisionDigest: executionAuthority.workOrderRevisionDigest,
    outcome, receiptJson, receiptDigest, createdAt: Date.now(),
  });
  return { _id: id, outcome, receiptJson, receiptDigest };
}

export async function fifoHead(ctx: any, missionId: any, repository: string) {
  const candidates = await Promise.all(NONTERMINAL.map((status) => ctx.db.query("integrationAttempts")
    .withIndex("by_mission_repository_status_generation", (q: any) => q.eq("missionId", missionId).eq("repository", repository).eq("status", status))
    .order("asc").first()));
  return candidates.filter(Boolean).sort((left: any, right: any) => left.generation - right.generation)[0] ?? null;
}

export async function wakeNextIntegration(ctx: any, attempt: any) {
  const current: any = await ctx.db.get(attempt._id);
  if (!current || !TERMINAL.has(current.status) || !current.terminalReceiptDigest) return false;
  const [receipt, mission, release] = await Promise.all([
    ctx.db.query("integrationTerminalReceipts")
      .withIndex("by_attempt", (q: any) => q.eq("integrationAttemptId", current._id)).first(),
    ctx.db.get(current.missionId),
    terminalReleaseDecisionForAttempt(ctx, current),
  ]);
  if (!receipt || receipt.receiptDigest !== current.terminalReceiptDigest || receipt.outcome !== current.outcome
    || !release.releasable
    || (release.state === "applied_final" && mission?.integrationHeadSha !== release.appliedHeadSha)) return false;
  await resolveIntegrationAttention(ctx, current, Date.now());
  const next: any = await fifoHead(ctx, attempt.missionId, attempt.repository);
  if (!next) return true;
  await ctx.db.patch(next._id, { status: "queued", updatedAt: Date.now() });
  const job: any = await ctx.db.get(next.jobId);
  if (job && job.status === "pending") await patchJobWithRuntime(ctx, job, {
    integrationState: "queued", nextRunAt: Date.now(), evidenceSummary: "signed review is next in the repository integration FIFO",
  });
  return true;
}

