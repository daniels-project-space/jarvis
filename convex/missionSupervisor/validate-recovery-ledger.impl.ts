import { query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { readJobSchedulingAuthority, readJobWorkOrderAuthority } from "../controlPlane";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { MISSION_SUPERVISOR_MAX_AUTONOMOUS_RECOVERIES, MISSION_SUPERVISOR_MAX_RECOVERY_GENERATION } from "../missionSupervisorProtocol";
import type { RecoveryLedgerResult, RecoveryLineageNode } from "./release-failure-v1.impl";
import { supersessionDigest } from "./supersession-digest.impl";
import { MISSION_SUPERVISOR_MAX_DECISIONS } from "./mission-supervisor-lease-ms.impl";

export async function validateRecoveryLedger(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  jobs: Doc<"jobs">[],
  supersessions: Doc<"missionSupervisorSupersessions">[],
): Promise<RecoveryLedgerResult> {
  // Let the structural pass name a one-edge fork/cycle precisely. Anything
  // denser than one outgoing edge per physical job is impossible even before
  // lineage validation.
  if (supersessions.length > jobs.length) {
    return { ok: false, reason: "recovery_lineage_too_large" };
  }
  const jobsById = new Map(jobs.map((job) => [String(job._id), job]));
  if (jobsById.size !== jobs.length) {
    return { ok: false, reason: "recovery_job_ledger_ambiguous" };
  }
  const incoming = new Map<
    string,
    Doc<"missionSupervisorSupersessions">
  >();
  const outgoing = new Map<
    string,
    Doc<"missionSupervisorSupersessions">
  >();
  const keys = new Set<string>();
  const rootGenerations = new Set<string>();

  for (const job of jobs) {
    if (
      job.missionId !== String(missionId)
      || !Number.isSafeInteger(job.supervisorEpoch)
      || typeof job.supervisorDecisionKey !== "string"
      || !Number.isSafeInteger(job.supervisorJobOrdinal)
    ) {
      return {
        ok: false,
        reason: "recovery_job_provenance_invalid",
        jobId: job._id,
      };
    }
  }

  for (const edge of supersessions) {
    const predecessorKey = String(edge.predecessorJobId);
    const successorKey = String(edge.successorJobId);
    const predecessor = jobsById.get(predecessorKey);
    const successor = jobsById.get(successorKey);
    const rootGeneration = `${String(edge.rootJobId)}:${edge.generation}`;
    if (
      edge.protocolVersion !== 1
      || String(edge.missionId) !== String(missionId)
      || !predecessor
      || !successor
      || predecessorKey === successorKey
      || !Number.isSafeInteger(edge.decisionOrdinal)
      || edge.decisionOrdinal < 0
      || !Number.isSafeInteger(edge.generation)
      || edge.generation < 1
      || edge.generation > MISSION_SUPERVISOR_MAX_RECOVERY_GENERATION
      || !Number.isSafeInteger(edge.autonomousRecoveryCount)
      || edge.autonomousRecoveryCount < 0
      || edge.autonomousRecoveryCount
        > MISSION_SUPERVISOR_MAX_AUTONOMOUS_RECOVERIES
      || keys.has(edge.supersessionKey)
      || rootGenerations.has(rootGeneration)
    ) {
      return {
        ok: false,
        reason: "recovery_lineage_binding_invalid",
        jobId: predecessor?._id ?? successor?._id,
      };
    }
    if (outgoing.has(predecessorKey)) {
      return {
        ok: false,
        reason: "recovery_lineage_fork",
        jobId: predecessor._id,
      };
    }
    if (incoming.has(successorKey)) {
      return {
        ok: false,
        reason: "recovery_lineage_merge",
        jobId: successor._id,
      };
    }
    if (
      successor.supervisorDecisionKey !== edge.decisionKey
      || successor.supervisorJobOrdinal !== edge.decisionOrdinal
      || successor.schedulingBindingDigest
        !== edge.successorSchedulingBindingDigest
      || successor.workOrderRevisionId !== edge.successorWorkOrderRevisionId
      || successor.workOrderRevisionDigest
        !== edge.successorWorkOrderRevisionDigest
      || successor.canonicalProjectId !== edge.successorCanonicalProjectId
      || successor.repo !== edge.successorRepository
      || successor.sourceAdmissionDigest
        !== edge.successorSourceAdmissionDigest
      || edge.supersessionDigest !== await supersessionDigest(edge)
    ) {
      return {
        ok: false,
        reason: "recovery_successor_binding_mismatch",
        jobId: successor._id,
      };
    }
    keys.add(edge.supersessionKey);
    rootGenerations.add(rootGeneration);
    outgoing.set(predecessorKey, edge);
    incoming.set(successorKey, edge);
  }

  const nodes = new Map<string, RecoveryLineageNode>();
  const visiting = new Set<string>();
  const resolve = (jobKey: string): RecoveryLineageNode | null => {
    const resolved = nodes.get(jobKey);
    if (resolved) return resolved;
    if (visiting.has(jobKey)) return null;
    visiting.add(jobKey);
    const edge = incoming.get(jobKey);
    let node: RecoveryLineageNode;
    if (!edge) {
      const job = jobsById.get(jobKey);
      if (!job) return null;
      node = {
        rootJobId: job._id,
        generation: 0,
        autonomousRecoveryCount: 0,
      };
    } else {
      const parent = resolve(String(edge.predecessorJobId));
      if (!parent) return null;
      node = {
        rootJobId: parent.rootJobId,
        generation: parent.generation + 1,
        autonomousRecoveryCount:
          parent.autonomousRecoveryCount
          + (edge.mode === "input_revision" ? 0 : 1),
      };
      if (
        String(edge.rootJobId) !== String(node.rootJobId)
        || edge.generation !== node.generation
        || edge.autonomousRecoveryCount !== node.autonomousRecoveryCount
      ) {
        return null;
      }
    }
    visiting.delete(jobKey);
    nodes.set(jobKey, node);
    return node;
  };
  for (const job of jobs) {
    if (!resolve(String(job._id))) {
      return {
        ok: false,
        reason: "recovery_lineage_cycle_or_cap_reset",
        jobId: job._id,
      };
    }
  }

  const decisions = await ctx.db
    .query("missionSupervisorDecisions")
    .withIndex("by_mission_epoch_sequence", (q) =>
      q.eq("missionId", missionId)
    )
    .take(MISSION_SUPERVISOR_MAX_DECISIONS + 1);
  if (decisions.length > MISSION_SUPERVISOR_MAX_DECISIONS) {
    return { ok: false, reason: "recovery_decision_ledger_too_large" };
  }
  const decisionsByKey = new Map<string, Doc<"missionSupervisorDecisions">>();
  for (const decision of decisions) {
    if (decisionsByKey.has(decision.decisionKey)) {
      return { ok: false, reason: "recovery_decision_ledger_ambiguous" };
    }
    decisionsByKey.set(decision.decisionKey, decision);
  }
  for (const job of jobs) {
    const decision = decisionsByKey.get(job.supervisorDecisionKey!);
    const ordinal = Number(job.supervisorJobOrdinal);
    const edge = incoming.get(String(job._id));
    if (
      !decision
      || decision.epoch !== job.supervisorEpoch
      || ordinal < 0
      || ordinal >= decision.createdJobIds.length
      || String(decision.createdJobIds[ordinal]) !== String(job._id)
      || (edge ? decision.kind !== "recover" : decision.kind !== "delegate")
      || (edge && (
        !decision.supersessionIds
        || ordinal >= decision.supersessionIds.length
        || String(decision.supersessionIds[ordinal]) !== String(edge._id)
      ))
    ) {
      return {
        ok: false,
        reason: "recovery_creation_provenance_mismatch",
        jobId: job._id,
      };
    }
  }

  const terminalReceipts = new Map<
    string,
    Awaited<ReturnType<typeof exactTerminalWorkReceipt>>
  >();
  for (const edge of supersessions) {
    const predecessor = jobsById.get(String(edge.predecessorJobId))!;
    const successor = jobsById.get(String(edge.successorJobId))!;
    const [terminal, predecessorScheduling, successorScheduling, successorOrder] =
      await Promise.all([
        exactTerminalWorkReceipt(ctx, predecessor),
        readJobSchedulingAuthority(ctx, predecessor),
        readJobSchedulingAuthority(ctx, successor),
        readJobWorkOrderAuthority(ctx, successor),
      ]);
    if (
      !terminal
      || !predecessorScheduling
      || !successorScheduling
      || !successorOrder
      || terminal.receipt._id !== edge.predecessorReceiptId
      || terminal.receipt.receiptDigest !== edge.predecessorReceiptDigest
      || terminal.receipt.attempt !== edge.predecessorAttempt
      || predecessorScheduling.binding.canonicalProjectId
        !== successorScheduling.binding.canonicalProjectId
      || predecessorScheduling.binding.projectRepository
        !== successorScheduling.binding.projectRepository
      || predecessorScheduling.binding.sourceAdmissionDigest
        !== successorScheduling.binding.sourceAdmissionDigest
      || successorOrder.digest !== edge.successorWorkOrderRevisionDigest
      || successorScheduling.digest !== edge.successorSchedulingBindingDigest
    ) {
      return {
        ok: false,
        reason: "recovery_receipt_or_authority_mismatch",
        jobId: predecessor._id,
      };
    }
    const disposition = terminal.receipt.recoveryDisposition;
    const decision = decisionsByKey.get(edge.decisionKey);
    if (
      !decision
      || edge.observedInputRevision !== decision.observedInputRevision
    ) {
      return {
        ok: false,
        reason: "recovery_input_fence_mismatch",
        jobId: predecessor._id,
      };
    }
    const inputControl = edge.inputControlReceiptId
      ? await ctx.db.get(edge.inputControlReceiptId)
      : null;
    const inputControlValid = edge.mode === "input_revision"
      ? Boolean(
        inputControl
        && inputControl.missionId === missionId
        && inputControl.action === "provide_input"
        && inputControl.applied
        && !inputControl.noop
        && inputControl.scope
          === `terminal_leaf_recovery_input:${String(predecessor._id)}`
        && inputControl.requestDigest === edge.inputControlRequestDigest
        && inputControl.inputDigest === edge.inputControlDigest
        && inputControl.resultInputRevision === edge.observedInputRevision
        && inputControl.expectedInputRevision + 1
          === edge.observedInputRevision,
      )
      : !edge.inputControlReceiptId
        && !edge.inputControlRequestDigest
        && !edge.inputControlDigest;
    const permitted =
      (edge.mode === "retry" && disposition === "retryable")
      || (edge.mode === "remediate"
        && (disposition === "retryable" || disposition === "remediable"))
      || (edge.mode === "input_revision"
        && ["retryable", "remediable", "needs_input", "operator_stop"].includes(
          disposition ?? "",
        )
        && inputControlValid
        && Number.isSafeInteger(terminal.receipt.observedInputRevision)
        && edge.observedInputRevision
          > Number(terminal.receipt.observedInputRevision));
    if (!permitted) {
      return {
        ok: false,
        reason: "recovery_disposition_mismatch",
        jobId: predecessor._id,
      };
    }
    terminalReceipts.set(String(predecessor._id), terminal);
  }

  return {
    ok: true,
    ledger: {
      nodes,
      incoming,
      outgoing,
      terminalReceipts,
      leaves: jobs.filter((job) => !outgoing.has(String(job._id))),
    },
  };
}

