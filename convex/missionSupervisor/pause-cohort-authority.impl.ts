import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import type { MissionSupervisorControl, MissionSupervisorState, SupervisorWakeTicket } from "./safe-key.impl";
import { supervisorControlBatchDigest } from "./authoritative-snapshot.impl";
import type { PauseCohortAuthority } from "./authoritative-snapshot.impl";
import { MISSION_SUPERVISOR_MAX_JOBS } from "./mission-supervisor-lease-ms.impl";
import { canonicalControlJobIds } from "./hold-mission-for-input.impl";
import type { NormalizedControlRequest, SupervisorControlOutcome } from "./hold-mission-for-input.impl";

export async function pauseCohortAuthority(
  ctx: Pick<MutationCtx, "db">,
  state: MissionSupervisorState,
): Promise<PauseCohortAuthority | null> {
  const fields = [
    state.pauseCohortProtocolVersion,
    state.pauseCohortControlReceiptId,
    state.pauseCohortInputRevision,
    state.pauseCohortJobCount,
    state.pauseCohortDigest,
  ];
  if (fields.every((field) => field === undefined)) return null;
  if (
    state.pauseCohortProtocolVersion !== 1
    || !state.pauseCohortControlReceiptId
    || !Number.isSafeInteger(state.pauseCohortInputRevision)
    || Number(state.pauseCohortInputRevision) < 0
    || !Number.isSafeInteger(state.pauseCohortJobCount)
    || Number(state.pauseCohortJobCount) < 1
    || Number(state.pauseCohortJobCount) > MISSION_SUPERVISOR_MAX_JOBS
    || typeof state.pauseCohortDigest !== "string"
    || !/^[0-9a-f]{64}$/.test(state.pauseCohortDigest)
  ) {
    return { ok: false, reason: "missing_or_invalid_pause_cohort" };
  }
  const receipt = await ctx.db.get(state.pauseCohortControlReceiptId);
  if (
    !receipt
    || receipt.protocolVersion !== 1
    || String(receipt.missionId) !== String(state.missionId)
    || receipt.action !== "pause"
    || !receipt.applied
    || receipt.noop
    || receipt.scope !== "supervisor_active_job_batch"
    || receipt.resultState !== "paused"
    || receipt.batchProtocolVersion !== 1
    || receipt.resultInputRevision !== state.pauseCohortInputRevision
    || receipt.expectedInputRevision + 1 !== receipt.resultInputRevision
    || receipt.resultInputRevision! > state.inputRevision
    || receipt.affectedJobCount !== state.pauseCohortJobCount
    || receipt.batchDigest !== state.pauseCohortDigest
    || !receipt.affectedJobIds
    || receipt.affectedJobIds.length !== receipt.affectedJobCount
    || canonicalControlJobIds(receipt.affectedJobIds).some((jobId, index) =>
      String(jobId) !== String(receipt.affectedJobIds![index])
    )
  ) {
    return { ok: false, reason: "missing_or_invalid_pause_cohort" };
  }
  const digest = await supervisorControlBatchDigest({
    missionId: receipt.missionId,
    action: "pause",
    requestKey: receipt.requestKey,
    requestDigest: receipt.requestDigest,
    expectedInputRevision: receipt.expectedInputRevision,
    resultInputRevision: receipt.resultInputRevision,
    affectedJobIds: receipt.affectedJobIds,
  });
  if (digest !== receipt.batchDigest) {
    return { ok: false, reason: "missing_or_invalid_pause_cohort" };
  }
  return {
    ok: true,
    receipt,
    affectedJobIds: receipt.affectedJobIds,
  };
}

function wakeTicketFromControlReceipt(
  receipt: MissionSupervisorControl,
): SupervisorWakeTicket | null {
  if (!receipt.wakeRequested) return null;
  if (
    receipt.ticketLeaseVersion === undefined
    || receipt.ticketEpoch === undefined
    || receipt.ticketDecisionSequence === undefined
    || receipt.ticketInputRevision === undefined
  ) {
    throw new Error("Supervisor control receipt has an incomplete wake ticket");
  }
  return {
    protocolVersion: 1,
    missionId: receipt.missionId,
    expectedLeaseVersion: receipt.ticketLeaseVersion,
    expectedEpoch: receipt.ticketEpoch,
    expectedDecisionSequence: receipt.ticketDecisionSequence,
    expectedInputRevision: receipt.ticketInputRevision,
  };
}

export function supervisorControlResult(
  receipt: MissionSupervisorControl,
  replayed: boolean,
) {
  const fleetWakeTicket = (
    receipt.action === "resume"
    && receipt.applied
    && !receipt.noop
    && receipt.fleetManifestProtocolVersion === 1
    && Number.isSafeInteger(receipt.fleetManifestCount)
    && Number(receipt.fleetManifestCount) > 0
    && receipt.fleetManifest?.length === receipt.fleetManifestCount
    && typeof receipt.fleetManifestDigest === "string"
  )
    ? {
      protocolVersion: 1 as const,
      controlReceiptId: receipt._id,
    }
    : null;
  return {
    applied: receipt.applied,
    replayed,
    noop: receipt.noop,
    reason: receipt.reason,
    scope: receipt.scope,
    missionId: receipt.missionId,
    action: receipt.action,
    requestDigest: receipt.requestDigest,
    controlReceiptId: receipt._id,
    inputDigest: receipt.inputDigest,
    state: receipt.resultState,
    inputRevision: receipt.resultInputRevision,
    batchProtocolVersion: receipt.batchProtocolVersion,
    affectedJobIds: receipt.affectedJobIds,
    affectedJobCount: receipt.affectedJobCount,
    batchDigest: receipt.batchDigest,
    sourcePauseControlReceiptId: receipt.sourcePauseControlReceiptId,
    fleetWakeTicket,
    wakeTicket: wakeTicketFromControlReceipt(receipt),
  };
}

export async function persistSupervisorControl(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  request: NormalizedControlRequest,
  outcome: SupervisorControlOutcome,
  now: number,
) {
  const ticket = outcome.wakeTicket ?? null;
  const receiptId = await ctx.db.insert("missionSupervisorControls", {
    protocolVersion: 1,
    missionId,
    requestKey: request.requestKey,
    requestDigest: request.requestDigest,
    action: request.action,
    expectedInputRevision: request.expectedInputRevision,
    inputDigest: request.inputDigest,
    applied: outcome.applied,
    noop: outcome.noop,
    reason: outcome.reason,
    scope: outcome.scope,
    resultState: outcome.resultState,
    resultInputRevision: outcome.resultInputRevision,
    batchProtocolVersion: outcome.batchProtocolVersion,
    affectedJobIds: outcome.affectedJobIds,
    affectedJobCount: outcome.affectedJobCount,
    batchDigest: outcome.batchDigest,
    sourcePauseControlReceiptId: outcome.sourcePauseControlReceiptId,
    fleetManifestProtocolVersion: outcome.fleetManifestProtocolVersion,
    fleetManifest: outcome.fleetManifest,
    fleetManifestCount: outcome.fleetManifestCount,
    fleetManifestDigest: outcome.fleetManifestDigest,
    wakeRequested: Boolean(ticket),
    ticketLeaseVersion: ticket?.expectedLeaseVersion,
    ticketEpoch: ticket?.expectedEpoch,
    ticketDecisionSequence: ticket?.expectedDecisionSequence,
    ticketInputRevision: ticket?.expectedInputRevision,
    createdAt: now,
  });
  const receipt = await ctx.db.get(receiptId);
  if (!receipt) throw new Error("Supervisor control receipt was not persisted");
  return receipt;
}

export async function recordSupervisorControl(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  request: NormalizedControlRequest,
  outcome: SupervisorControlOutcome,
  now: number,
) {
  const receipt = await persistSupervisorControl(
    ctx,
    missionId,
    request,
    outcome,
    now,
  );
  return supervisorControlResult(receipt, false);
}

