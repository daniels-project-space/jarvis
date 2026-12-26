import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { readJobSchedulingAuthority, readJobWorkOrderAuthority } from "../controlPlane";
import { readExactSupervisorJobDecisionProvenance } from "../missionSupervisorWake";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { sha256Hex } from "../../src/lib/source-admission";
import { MISSION_SUPERVISOR_MAX_AUTONOMOUS_RECOVERIES, MISSION_SUPERVISOR_MAX_RECOVERY_GENERATION } from "../missionSupervisorProtocol";
import { SUPERVISOR_JOB_CONTROL_MAX_JOBS } from "./supervisor-job-control-max-jobs.impl";
import type { SupervisorJobControlMemberPlan } from "./supervisor-job-control-max-jobs.impl";

export function dispatchIsClosedForResume(
  member: SupervisorJobControlMemberPlan,
  receipt: Doc<"dispatchReceipts"> | null,
): boolean {
  const launched = Boolean(
    member.currentAttempt?.workerRunId
    || member.currentAttempt?.sessionId
    || member.currentAttempt?.launchedAt,
  );
  if (!launched) {
    return !receipt || ["closed", "superseded"].includes(receipt.status);
  }
  return Boolean(
    receipt
    && receipt.status === "closed"
    && member.currentAttempt?.completedAt,
  );
}

function supersessionDigestPayload(
  row: Doc<"missionSupervisorSupersessions">,
) {
  return {
    protocolVersion: row.protocolVersion,
    supersessionKey: row.supersessionKey,
    missionId: String(row.missionId),
    decisionKey: row.decisionKey,
    decisionOrdinal: row.decisionOrdinal,
    mode: row.mode,
    rootJobId: String(row.rootJobId),
    generation: row.generation,
    autonomousRecoveryCount: row.autonomousRecoveryCount,
    predecessorJobId: String(row.predecessorJobId),
    predecessorAttempt: row.predecessorAttempt,
    predecessorReceiptId: String(row.predecessorReceiptId),
    predecessorReceiptDigest: row.predecessorReceiptDigest,
    successorJobId: String(row.successorJobId),
    successorSchedulingBindingDigest: row.successorSchedulingBindingDigest,
    successorWorkOrderRevisionId: String(row.successorWorkOrderRevisionId),
    successorWorkOrderRevisionDigest: row.successorWorkOrderRevisionDigest,
    successorCanonicalProjectId: row.successorCanonicalProjectId,
    successorRepository: row.successorRepository ?? null,
    successorSourceAdmissionDigest: row.successorSourceAdmissionDigest,
    observedInputRevision: row.observedInputRevision,
    inputControlReceiptId: row.inputControlReceiptId
      ? String(row.inputControlReceiptId)
      : null,
    inputControlRequestDigest: row.inputControlRequestDigest ?? null,
    inputControlDigest: row.inputControlDigest ?? null,
  };
}

function canonicalFlatJson(value: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right)),
  ));
}

export async function exactSupersessionEdgeIsValid(
  ctx: Pick<MutationCtx, "db">,
  edge: Doc<"missionSupervisorSupersessions">,
  missionId: Id<"missions">,
): Promise<boolean> {
  if (
    edge.protocolVersion !== 1
    || String(edge.missionId) !== String(missionId)
    || String(edge.predecessorJobId) === String(edge.successorJobId)
    || !Number.isSafeInteger(edge.decisionOrdinal)
    || edge.decisionOrdinal < 0
    || edge.decisionOrdinal >= SUPERVISOR_JOB_CONTROL_MAX_JOBS
    || !Number.isSafeInteger(edge.generation)
    || edge.generation < 1
    || edge.generation > MISSION_SUPERVISOR_MAX_RECOVERY_GENERATION
    || !Number.isSafeInteger(edge.autonomousRecoveryCount)
    || edge.autonomousRecoveryCount < 0
    || edge.autonomousRecoveryCount
      > MISSION_SUPERVISOR_MAX_AUTONOMOUS_RECOVERIES
    || edge.supersessionDigest !== await sha256Hex(
      canonicalFlatJson(supersessionDigestPayload(edge)),
    )
  ) {
    return false;
  }
  const [predecessor, successor, root] = await Promise.all([
    ctx.db.get(edge.predecessorJobId),
    ctx.db.get(edge.successorJobId),
    ctx.db.get(edge.rootJobId),
  ]);
  if (
    !predecessor
    || !successor
    || !root
    || predecessor.missionId !== String(missionId)
    || successor.missionId !== String(missionId)
    || root.missionId !== String(missionId)
  ) {
    return false;
  }
  const [
    predecessorTerminal,
    predecessorScheduling,
    successorProvenance,
    successorScheduling,
    order,
    inputControl,
  ] =
    await Promise.all([
      exactTerminalWorkReceipt(ctx, predecessor),
      readJobSchedulingAuthority(ctx, predecessor),
      readExactSupervisorJobDecisionProvenance(ctx, successor),
      readJobSchedulingAuthority(ctx, successor),
      readJobWorkOrderAuthority(ctx, successor),
      edge.inputControlReceiptId
        ? ctx.db.get(edge.inputControlReceiptId)
        : Promise.resolve(null),
    ]);
  if (
    !predecessorTerminal
    || !predecessorScheduling
    || !successorProvenance.ok
    || successorProvenance.decision.kind !== "recover"
    || successorProvenance.provenance.decisionKey !== edge.decisionKey
    || successorProvenance.provenance.ordinal !== edge.decisionOrdinal
    || successorProvenance.decision.observedInputRevision
      !== edge.observedInputRevision
    || !successorProvenance.decision.supersessionIds
    || edge.decisionOrdinal
      >= successorProvenance.decision.supersessionIds.length
    || String(
      successorProvenance.decision.supersessionIds[edge.decisionOrdinal],
    ) !== String(edge._id)
    || edge.predecessorAttempt !== predecessorTerminal.receipt.attempt
    || String(edge.predecessorReceiptId)
      !== String(predecessorTerminal.receipt._id)
    || edge.predecessorReceiptDigest
      !== predecessorTerminal.receipt.receiptDigest
    || !successorScheduling
    || !order
    || predecessorScheduling.binding.canonicalProjectId
      !== successorScheduling.binding.canonicalProjectId
    || predecessorScheduling.binding.projectRepository
      !== successorScheduling.binding.projectRepository
    || predecessorScheduling.binding.sourceAdmissionDigest
      !== successorScheduling.binding.sourceAdmissionDigest
    || successorScheduling.digest !== edge.successorSchedulingBindingDigest
    || String(order.row._id) !== String(edge.successorWorkOrderRevisionId)
    || order.digest !== edge.successorWorkOrderRevisionDigest
    || successor.canonicalProjectId !== edge.successorCanonicalProjectId
    || successor.repo !== edge.successorRepository
    || successor.sourceAdmissionDigest !== edge.successorSourceAdmissionDigest
  ) {
    return false;
  }
  const inputControlValid = edge.mode === "input_revision"
    ? Boolean(
      inputControl
      && String(inputControl.missionId) === String(missionId)
      && inputControl.action === "provide_input"
      && inputControl.applied
      && !inputControl.noop
      && inputControl.scope
        === `terminal_leaf_recovery_input:${String(predecessor._id)}`
      && inputControl.requestDigest === edge.inputControlRequestDigest
      && inputControl.inputDigest === edge.inputControlDigest
      && inputControl.resultInputRevision === edge.observedInputRevision
      && inputControl.expectedInputRevision + 1
        === edge.observedInputRevision
    )
    : !edge.inputControlReceiptId
      && !edge.inputControlRequestDigest
      && !edge.inputControlDigest;
  const disposition = predecessorTerminal.receipt.recoveryDisposition;
  const permitted =
    (edge.mode === "retry" && disposition === "retryable")
    || (
      edge.mode === "remediate"
      && (disposition === "retryable" || disposition === "remediable")
    )
    || (
      edge.mode === "input_revision"
      && ["retryable", "remediable", "needs_input", "operator_stop"].includes(
        disposition ?? "",
      )
      && inputControlValid
      && Number.isSafeInteger(
        predecessorTerminal.receipt.observedInputRevision,
      )
      && edge.observedInputRevision
        > Number(predecessorTerminal.receipt.observedInputRevision)
    );
  if (!inputControlValid || !permitted) return false;
  return true;
}

