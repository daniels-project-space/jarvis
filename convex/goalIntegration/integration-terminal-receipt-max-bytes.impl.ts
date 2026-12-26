import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime, patchMissionWithRuntime, readAttemptExecutionAuthority } from "../controlPlane";
import { CONTROLLER_STATE_MS, SHA, TERMINAL, fifoHead, sha256Hex } from "./controller-state-ms.impl";
import { appendEvent } from "./carried-integration-delivery.impl";

export const LEASE_MS = 45_000;

export const MAX_PROVIDER_EFFECTS = 1_024;

export const INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES = 600_000;

export const INTEGRATION_TERMINAL_RECEIPT_TARGET_BYTES = 180_000;

export const INTEGRATION_TERMINAL_MAX_WORK_ATTEMPTS = 32;

export const INTEGRATION_TERMINAL_MAX_DELIVERIES = 64;

export const INTEGRATION_EFFECT_COLUMNS = [
  "effectIdDigest", "kind", "providerIdentityDigest", "requestDigest", "expectedBaseSha",
  "headSha", "treeSha", "observation", "providerHeadSha", "providerResponseDigest",
] as const;

export const DIGEST = /^[0-9a-f]{64}$/i;

export const ZERO_OID = "0".repeat(40);

export function canonicalValue(value: any): any {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") return Object.fromEntries(
    Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => [key, canonicalValue(value[key])]),
  );
  return value;
}

export async function integrationEffectManifest(effect: any) {
  return {
    // Effect ids and provider identities may each be hundreds of bytes. Their
    // collision-resistant digests are exact cold-row lookup evidence without
    // making the terminal document scale with caller-controlled strings.
    effectIdDigest: await sha256Hex(String(effect.effectId)),
    kind: effect.effectKind,
    providerIdentityDigest: await sha256Hex(String(effect.providerIdentity)),
    requestDigest: effect.requestDigest,
    expectedBaseSha: effect.expectedBaseSha,
    headSha: effect.headSha,
    treeSha: effect.treeSha,
    observation: effect.observation ?? null,
    providerHeadSha: effect.providerHeadSha ?? null,
    providerResponseDigest: effect.providerResponseDigest ?? null,
  };
}

export function serializedBytes(value: string) {
  return new TextEncoder().encode(value).byteLength;
}

export function compactEffectManifest(effect: Awaited<ReturnType<typeof integrationEffectManifest>>) {
  return INTEGRATION_EFFECT_COLUMNS.map((column) => (effect as Record<string, unknown>)[column] ?? null);
}

export function expandIntegrationEffectManifest(row: unknown[]) {
  return Object.fromEntries(INTEGRATION_EFFECT_COLUMNS.map((column, index) => [column, row[index] ?? null]));
}

export function integratedEffectChainMatches(attempt: any, effects: any[], finalEffectId?: string) {
  if (!SHA.test(String(attempt.preparedIntegrationHeadSha ?? ""))
    || !SHA.test(String(attempt.preparedIntegrationTreeSha ?? ""))
    || effects.length !== Number(attempt.providerEffectCount ?? effects.length)) return false;
  const finalEffects = effects.filter((effect: any) => effect.effectKind === "update_ref");
  if (finalEffects.length !== 1) return false;
  const final = finalEffects[0];
  if (finalEffectId && final.effectId !== finalEffectId) return false;
  if (final.effectId !== attempt.preparedEffectId
    || final.expectedBaseSha !== attempt.expectedIntegrationRefSha
    || final.headSha !== attempt.preparedIntegrationHeadSha
    || final.treeSha !== attempt.preparedIntegrationTreeSha) return false;
  return effects.every((effect: any) => {
    if (effect.observation !== "applied" || effect.providerHeadSha !== effect.headSha
      || effect.treeSha !== attempt.preparedIntegrationTreeSha) return false;
    if (effect.effectKind === "stage_blob") return SHA.test(String(effect.headSha ?? ""));
    if (effect.effectKind === "stage_tree") return effect.headSha === attempt.preparedIntegrationTreeSha;
    if (effect.effectKind === "stage_commit") return effect.headSha === attempt.preparedIntegrationHeadSha;
    return effect.effectKind === "update_ref";
  });
}

export type IntegrationTerminalReleaseDecision = Readonly<{
  releasable: boolean;
  state: "unresolved" | "resolved_without_applied_final" | "applied_final";
  reason?: string;
  finalEffectId?: string;
  appliedHeadSha?: string;
}>;

/** The one provider-truth predicate used before any terminal receipt or FIFO release. */
export function integrationTerminalReleaseDecision(attempt: any, effects: any[]): IntegrationTerminalReleaseDecision {
  if (effects.length !== Number(attempt.providerEffectCount ?? effects.length)) {
    return { releasable: false, state: "unresolved", reason: "provider effect count does not match cold authority" };
  }
  if (effects.some((effect: any) => !["applied", "not_applied"].includes(String(effect.observation ?? "")))) {
    return { releasable: false, state: "unresolved", reason: "a prepared provider effect is unobserved or unknown" };
  }
  if (effects.some((effect: any) => effect.observation === "applied" && effect.providerHeadSha !== effect.headSha)) {
    return { releasable: false, state: "unresolved", reason: "an applied provider effect lacks its exact immutable identity" };
  }
  const appliedFinals = effects.filter((effect: any) => effect.effectKind === "update_ref" && effect.observation === "applied");
  if (!appliedFinals.length) return { releasable: true, state: "resolved_without_applied_final" };
  if (appliedFinals.length !== 1 || !integratedEffectChainMatches(attempt, effects, appliedFinals[0].effectId)) {
    return { releasable: false, state: "unresolved", reason: "the applied final effect chain is not exact and complete" };
  }
  return {
    releasable: true,
    state: "applied_final",
    finalEffectId: appliedFinals[0].effectId,
    appliedHeadSha: appliedFinals[0].headSha,
  };
}

export type ReceiptWriteBlocked = Readonly<{
  blocked: true;
  code: "provider_effects_unresolved" | "applied_final_requires_completion" | "byte_limit";
  serializedBytes?: number;
  byteLimit: number;
}>;

export function integrationTerminalReceiptByteGuard(receiptJson: string):
  | Readonly<{ blocked: false; serializedBytes: number; byteLimit: number }>
  | ReceiptWriteBlocked {
  const receiptBytes = serializedBytes(receiptJson);
  return receiptBytes > INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES
    ? { blocked: true, code: "byte_limit", serializedBytes: receiptBytes, byteLimit: INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES }
    : { blocked: false, serializedBytes: receiptBytes, byteLimit: INTEGRATION_TERMINAL_RECEIPT_MAX_BYTES };
}

async function authoritativeProviderEffects(ctx: any, attempt: any) {
  const cold = await ctx.db.query("integrationProviderEffects")
    .withIndex("by_attempt_prepared", (q: any) => q.eq("integrationAttemptId", attempt._id)).collect();
  return [...(cold.length ? cold : (attempt.effects ?? []))]
    .sort((left: any, right: any) => left.preparedAt - right.preparedAt || left.effectId.localeCompare(right.effectId));
}

export async function terminalReleaseDecisionForAttempt(ctx: any, attempt: any) {
  return integrationTerminalReleaseDecision(attempt, await authoritativeProviderEffects(ctx, attempt));
}

export async function resolveIntegrationAttention(ctx: any, attempt: any, now: number) {
  const attention: any = await ctx.db.query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", `integration-reconciliation:${String(attempt._id)}`)).first();
  if (attention && attention.status !== "resolved") await ctx.db.patch(attention._id, { status: "resolved", updatedAt: now });
}

// Two Trigger deliveries may race, but Convex grants one mission integration
// lease. The losing run performs no provider write and checkpoints normally.
export const claim = mutation({
  args: {
    id: v.id("integrationAttempts"), controllerRunId: v.string(), leaseOwner: v.string(), leaseToken: v.string(),
    authorityDigest: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const attempt: any = await ctx.db.get(args.id);
    if (!attempt || TERMINAL.has(attempt.status)) return null;
    const now = Date.now();
    // Control may fence an in-flight provider request before its callback
    // returns. Even a correctly reconcile-only replacement must not classify
    // an exact object/ref as absent until the original server-owned state
    // deadline and bounded provider request have both elapsed.
    if (Number(attempt.reconcileAfter ?? 0) > now) return null;
    const mission: any = await ctx.db.get(attempt.missionId);
    const job: any = await ctx.db.get(attempt.jobId);
    const executionAuthority = job
      ? await readAttemptExecutionAuthority(ctx, job, Number(attempt.workAttempt))
      : null;
    const delivery: any = job?.activeDeliveryAttemptId ? await ctx.db.get(job.activeDeliveryAttemptId) : null;
    if (!mission || mission.mode !== "goal" || mission.status !== "running" || !job
      || !executionAuthority || args.authorityDigest !== executionAuthority.authorityDigest
      || attempt.authorityDigest !== executionAuthority.authorityDigest
      || attempt.schedulingBindingDigest !== executionAuthority.schedulingBindingDigest
      || attempt.workOrderRevisionId !== executionAuthority.workOrderRevisionId
      || attempt.workOrderRevision !== executionAuthority.workOrderRevision
      || attempt.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
      || attempt.canonicalProjectId !== executionAuthority.canonicalProjectId
      || attempt.missionGroupId !== executionAuthority.missionGroupId
      || attempt.projectGroupId !== executionAuthority.projectGroupId
      || attempt.integrationLineage !== executionAuthority.integrationLineage
      || attempt.repository !== executionAuthority.repository
      || job.integrationAttemptId !== attempt._id || job.deliveryRunId !== args.controllerRunId
      || delivery?.integrationAttemptId !== attempt._id || delivery?.deliveryRunId !== args.controllerRunId
      || delivery?.authorityDigest !== executionAuthority.authorityDigest
      || delivery?.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
      || delivery?.policy !== "mission_integration" || !["pending", "running"].includes(job.status)) return null;
    const head = await fifoHead(ctx, mission._id, attempt.repository);
    if (!head || head._id !== attempt._id) return null;
    if (mission.activeIntegrationAttemptId && mission.activeIntegrationAttemptId !== attempt._id) {
      const active: any = await ctx.db.get(mission.activeIntegrationAttemptId);
      if (active && Number(active.leaseUntil ?? 0) >= now
        && active.leaseOwner === mission.integrationLeaseOwner
        && active.leaseToken === mission.integrationLeaseToken
        && Number(active.leaseVersion) === Number(mission.integrationLeaseVersion)) return null;
    }
    if (attempt.controllerRunId && attempt.controllerRunId !== args.controllerRunId
      && Number(attempt.leaseUntil ?? 0) >= now) return null;
    const version = Math.max(Number(mission.integrationLeaseVersion ?? 0), Number(attempt.leaseVersion ?? 0)) + 1;
    const until = now + LEASE_MS;
    // A recovered attempt retains its original exact CAS and reviewed cold
    // receipt. A new generation binds them once from the authoritative head.
    let expectedIntegrationBaseSha = String(attempt.expectedIntegrationBaseSha ?? "");
    let expectedIntegrationBaseObservedAt = Number(attempt.expectedIntegrationBaseObservedAt ?? 0);
    if (!expectedIntegrationBaseSha) {
      if (mission.integrationHeadSha) {
        expectedIntegrationBaseSha = String(mission.integrationHeadSha);
        expectedIntegrationBaseObservedAt = Number(mission.integrationObservedAt ?? 0);
      } else {
        expectedIntegrationBaseSha = String(attempt.reviewedBaseSha);
        expectedIntegrationBaseObservedAt = Number(job.sourceObservedAt ?? 0);
      }
    }
    if (!SHA.test(expectedIntegrationBaseSha) || !Number.isSafeInteger(expectedIntegrationBaseObservedAt)
      || expectedIntegrationBaseObservedAt <= 0
      || (mission.integrationHeadSha
        ? expectedIntegrationBaseSha !== mission.integrationHeadSha
        : expectedIntegrationBaseSha !== attempt.reviewedBaseSha || expectedIntegrationBaseSha !== job.sourceHeadSha)) return null;
    const expectedIntegrationRefSha = String(attempt.expectedIntegrationRefSha ?? mission.integrationHeadSha ?? ZERO_OID);
    await ctx.db.patch(attempt._id, {
      status: "claimed",
      controllerRunId: args.controllerRunId.slice(0, 160), leaseOwner: args.leaseOwner.slice(0, 160),
      leaseToken: args.leaseToken.slice(0, 160), leaseVersion: version, leaseUntil: until,
      expectedIntegrationBaseSha, expectedIntegrationBaseObservedAt, expectedIntegrationRefSha, updatedAt: now,
      controllerState: "command", controllerStateSince: now,
      controllerDeadlineAt: now + CONTROLLER_STATE_MS.command, controllerHeartbeatAt: now,
    });
    await patchMissionWithRuntime(ctx, mission, {
      activeIntegrationAttemptId: attempt._id, integrationLeaseOwner: args.leaseOwner.slice(0, 160),
      integrationLeaseToken: args.leaseToken.slice(0, 160), integrationLeaseVersion: version,
      integrationLeaseUntil: until, updatedAt: now,
    });
    await patchJobWithRuntime(ctx, job, { integrationState: "integrating", evidenceSummary: "signed worker receipt claimed by controller" });
    await appendEvent(ctx, { ...job, integrationAttemptId: attempt._id }, "integration_claimed", `Controller claimed integration generation ${attempt.generation}`);
    return { ...attempt, status: "claimed", controllerRunId: args.controllerRunId, leaseOwner: args.leaseOwner,
      leaseToken: args.leaseToken, leaseVersion: version, leaseUntil: until,
      expectedIntegrationBaseSha, expectedIntegrationBaseObservedAt, expectedIntegrationRefSha,
      controllerState: "command", controllerStateSince: now,
      controllerDeadlineAt: now + CONTROLLER_STATE_MS.command, controllerHeartbeatAt: now };
  },
});

