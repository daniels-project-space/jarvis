import { z } from "zod";
import type { MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import { MAX_AUTONOMOUS_RECOVERIES, MAX_JOBS, MAX_RECOVERY_BATCH, MAX_RECOVERY_GENERATION, SupervisorRuntimeError, parseWithCode } from "./max-jobs";
import type { AuthoritativeSnapshot, ExactTerminalJob, PreparedDecision, RequestPayload, SupervisorLeaseFence } from "./max-jobs";
import { MISSION_SUPERVISOR_HEARTBEAT_MS, TERMINAL_JOB_STATUSES } from "./mission-supervisor-queue";
import type { MissionSupervisorTickDependencies } from "./mission-supervisor-queue";
import { planEmptyMission } from "./delegate-decision";
import { validateRecoveryLineage } from "./run-jarvis-receipt-synthesis";
import { activeDecision, deterministicRetryDecision, manualNewMissionDecision, modelRecoveryDecision, receiptWaitDecision, withinRecoveryCaps } from "./active-decision";
import { exactTerminalReceipt, lineageNode, recoveryAuthoritySchema } from "./validated-recovery-lineage";
import type { ModelRecoveryTarget } from "./validated-recovery-lineage";
import { pendingInputTarget, synthesisDecision, targetedInputDecision } from "./pending-input-target";
import { receiptReady } from "./canonical-supervisor-digest";
import { renewFailureSchema, renewSuccessSchema } from "./snapshot-job-schema";

export async function decide(
  payload: MissionSupervisorTickPayload,
  snapshotDigest: string,
  snapshot: AuthoritativeSnapshot,
  request: RequestPayload,
  signal: AbortSignal,
  dependencies: MissionSupervisorTickDependencies,
): Promise<PreparedDecision> {
  if (snapshot.jobs.length === 0) {
    return await planEmptyMission(
      payload,
      snapshotDigest,
      snapshot,
      request,
      signal,
      dependencies,
    );
  }
  const lineage = validateRecoveryLineage(snapshot);
  const active = activeDecision(lineage.leaves);
  if (active) return active;

  const terminalLeaves = lineage.leaves.filter((job) =>
    TERMINAL_JOB_STATUSES.has(job.status)
  );
  const receiptsPending = terminalLeaves.filter((job) => job.receipt === null);
  if (receiptsPending.length > 0) {
    return receiptWaitDecision(receiptsPending);
  }
  const invalidReceipt = terminalLeaves.find((job) =>
    !exactTerminalReceipt(job)
  );
  if (invalidReceipt) {
    throw new SupervisorRuntimeError(
      "invalid_terminal_receipt",
      `Terminal workstream ${invalidReceipt.jobId} is not bound to exact v2 receipt authority`,
    );
  }
  const exactTerminalLeaves = terminalLeaves as ExactTerminalJob[];
  const availableCapacity = Math.max(
    0,
    Math.min(MAX_JOBS, snapshot.supervisor.maxJobs)
      - snapshot.supervisor.totalJobs,
  );

  const inputTarget = pendingInputTarget(snapshot, lineage);
  if (inputTarget) {
    if (inputTarget.job.status === "cancelled") {
      return manualNewMissionDecision(
        inputTarget.job,
        "was cancelled and cannot be revived by an input revision",
      );
    }
    if (inputTarget.node.generation >= MAX_RECOVERY_GENERATION) {
      return manualNewMissionDecision(
        inputTarget.job,
        `reached the recovery generation limit ${MAX_RECOVERY_GENERATION}`,
      );
    }
    if (availableCapacity < 1) {
      return manualNewMissionDecision(
        inputTarget.job,
        "cannot create an input-revised successor within the mission job cap",
      );
    }
    return await modelRecoveryDecision(
      snapshotDigest,
      snapshot,
      [inputTarget],
      signal,
      dependencies,
    );
  }

  const retry = deterministicRetryDecision(
    exactTerminalLeaves,
    lineage,
    availableCapacity,
  );
  if (retry) return retry;

  if (availableCapacity > 0) {
    const remediable = exactTerminalLeaves
      .filter((job) =>
        job.status === "error"
        && job.receipt.recoveryDisposition === "remediable"
        && withinRecoveryCaps(lineageNode(lineage, job))
      )
      .slice(0, Math.min(MAX_RECOVERY_BATCH, availableCapacity));
    if (remediable.length > 0) {
      const targets = remediable.map((job): ModelRecoveryTarget => {
        const authority = parseWithCode(
          recoveryAuthoritySchema,
          {
            model: job.model,
            agentId: job.agentId,
            risk: job.risk,
          },
          "recovery_authority_invalid",
          "Remediable workstream authority is invalid",
        );
        return {
          job,
          node: lineageNode(lineage, job),
          mode: "remediate",
          authority,
          targetedInput: null,
        };
      });
      return await modelRecoveryDecision(
        snapshotDigest,
        snapshot,
        targets,
        signal,
        dependencies,
      );
    }
  }

  const unresolved = lineage.leaves.find((job) => job.status !== "done");
  if (unresolved) {
    if (unresolved.status === "cancelled") {
      return manualNewMissionDecision(
        unresolved,
        "was cancelled under an operator-stop receipt",
      );
    }
    if (
      (unresolved.status === "error" || unresolved.status === "needs_input")
      && exactTerminalReceipt(unresolved)
    ) {
      const node = lineageNode(lineage, unresolved);
      if (node.generation >= MAX_RECOVERY_GENERATION) {
        return manualNewMissionDecision(
          unresolved,
          `reached the recovery generation limit ${MAX_RECOVERY_GENERATION}`,
        );
      }
      if (availableCapacity < 1) {
        return manualNewMissionDecision(
          unresolved,
          "cannot create another successor within the mission job cap",
        );
      }
      if (
        unresolved.status === "needs_input"
        || node.autonomousRecoveryCount >= MAX_AUTONOMOUS_RECOVERIES
        || unresolved.receipt.recoveryDisposition === "operator_stop"
      ) {
        return targetedInputDecision(
          unresolved,
          unresolved.status === "needs_input"
            ? "the agent's missing decision"
            : node.autonomousRecoveryCount
                >= MAX_AUTONOMOUS_RECOVERIES
              ? `the autonomous recovery cap ${MAX_AUTONOMOUS_RECOVERIES}`
              : `operator-stop terminal code ${unresolved.receipt.terminalCode}`,
        );
      }
      return manualNewMissionDecision(
        unresolved,
        `ended with unsupported recovery disposition ${unresolved.receipt.recoveryDisposition} (${unresolved.receipt.terminalCode})`,
      );
    }
    return manualNewMissionDecision(
      unresolved,
      `ended in unsupported state ${unresolved.status}`,
    );
  }

  if (!lineage.leaves.every(receiptReady)) {
    throw new SupervisorRuntimeError(
      "invalid_terminal_receipt",
      "Successful recovery leaves are not bound to exact succeeded/pass receipts",
    );
  }
  return await synthesisDecision(
    snapshot,
    lineage.leaves,
    signal,
    dependencies,
  );
}

export type LeaseHeartbeat = {
  signal: AbortSignal;
  stop(): Promise<void>;
  assertLive(): void;
};

export async function beginLeaseHeartbeat(
  fence: SupervisorLeaseFence,
  externalSignal: AbortSignal,
  dependencies: MissionSupervisorTickDependencies,
): Promise<LeaseHeartbeat> {
  const lost = new AbortController();
  const signal = AbortSignal.any([externalSignal, lost.signal]);
  let heartbeatError: SupervisorRuntimeError | undefined;
  let stopped = false;
  let chain = Promise.resolve();

  const markLost = (error: unknown): void => {
    if (heartbeatError) return;
    heartbeatError = error instanceof SupervisorRuntimeError
      ? error
      : new SupervisorRuntimeError(
          "lease_lost",
          "Mission supervisor lease renewal failed",
        );
    lost.abort(heartbeatError);
  };

  const renew = async (): Promise<void> => {
    if (stopped || heartbeatError) return;
    let raw: unknown;
    try {
      raw = await dependencies.convex(
        "mutation",
        "missionSupervisor:renewV1",
        fence,
      );
    } catch (error) {
      markLost(error);
      return;
    }
    const result = parseWithCode(
      z.union([renewSuccessSchema, renewFailureSchema]),
      raw,
      "lease_lost",
      "Mission supervisor renewal response is invalid",
    );
    if (
      !result.renewed ||
      result.leaseVersion !== fence.leaseVersion ||
      result.inputRevision !== fence.expectedInputRevision
    ) {
      markLost(
        new SupervisorRuntimeError(
          "lease_lost",
          `Mission supervisor lease was lost: ${result.renewed ? "fence_changed" : result.reason}`,
        ),
      );
    }
  };

  await renew();
  if (heartbeatError) throw heartbeatError;
  const handle = dependencies.scheduleHeartbeat(() => {
    chain = chain.then(renew).catch(markLost);
  }, MISSION_SUPERVISOR_HEARTBEAT_MS);

  return {
    signal,
    async stop() {
      if (!stopped) {
        stopped = true;
        dependencies.cancelHeartbeat(handle);
      }
      await chain;
      if (heartbeatError) throw heartbeatError;
      if (externalSignal.aborted) {
        throw new SupervisorRuntimeError(
          "task_cancelled",
          "Trigger cancelled the mission supervisor tick",
        );
      }
    },
    assertLive() {
      if (heartbeatError) throw heartbeatError;
      if (externalSignal.aborted) {
        throw new SupervisorRuntimeError(
          "task_cancelled",
          "Trigger cancelled the mission supervisor tick",
        );
      }
    },
  };
}

