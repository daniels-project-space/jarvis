import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import type { ModelTier } from "../../mastra/team";
import { MAX_AUTONOMOUS_RECOVERIES, MAX_RECOVERY_BATCH, MAX_RECOVERY_GENERATION, SupervisorRuntimeError, canonicalJson, modelMetadata, parseWithCode, policyMetadata, safeBoundedText, sha256Hex } from "./max-jobs";
import type { AuthoritativeSnapshot, ExactTerminalJob, PreparedDecision, RecoveryCandidate, RecoveryLineageNode, RecoveryOutput, SnapshotJob } from "./max-jobs";
import { ACTIVE_JOB_STATUSES, MISSION_SUPERVISOR_ACTIVE_WAIT_MS, MISSION_SUPERVISOR_MODEL_TIMEOUT_MS, MISSION_SUPERVISOR_RECEIPT_WAIT_MS, MISSION_SUPERVISOR_RECOVERY_PROMPT_VERSION } from "./mission-supervisor-queue";
import type { MissionSupervisorTickDependencies } from "./mission-supervisor-queue";
import { lineageNode } from "./validated-recovery-lineage";
import type { ModelRecoveryTarget, ValidatedRecoveryLineage } from "./validated-recovery-lineage";
import { recoveryOutputSchema, recoveryRevisionSchema } from "./canonical-supervisor-digest";

export function activeDecision(jobs: readonly SnapshotJob[]): PreparedDecision | null {
  const active = jobs.filter((job) => ACTIVE_JOB_STATUSES.has(job.status));
  if (active.length === 0) return null;
  const reason = `${active.length} workstream(s) remain active; job transitions mark the mission due immediately for sweep dispatch, and this is only the 15-minute dead-man fallback.`;
  return {
    decision: {
      kind: "wait",
      delayMs: MISSION_SUPERVISOR_ACTIVE_WAIT_MS,
      reason,
    },
    rationale: reason,
    metadata: policyMetadata(
      "Deterministic active-work dead-man policy; no model was invoked",
    ),
  };
}

export function receiptWaitDecision(jobs: readonly SnapshotJob[]): PreparedDecision {
  const reason = `${jobs.length} terminal workstream receipt(s) are not yet available from immutable authority.`;
  return {
    decision: {
      kind: "wait",
      delayMs: MISSION_SUPERVISOR_RECEIPT_WAIT_MS,
      reason,
    },
    rationale: reason,
    metadata: policyMetadata(
      "Deterministic receipt-readiness policy; no model was invoked",
    ),
  };
}

export function withinRecoveryCaps(node: RecoveryLineageNode): boolean {
  return node.generation < MAX_RECOVERY_GENERATION
    && node.autonomousRecoveryCount < MAX_AUTONOMOUS_RECOVERIES;
}

export function deterministicRetryDecision(
  leaves: readonly ExactTerminalJob[],
  lineage: ValidatedRecoveryLineage,
  availableCapacity: number,
): PreparedDecision | null {
  if (availableCapacity < 1) return null;
  const retryable = leaves
    .filter((job) =>
      job.status === "error"
      && job.receipt.recoveryDisposition === "retryable"
      && withinRecoveryCaps(lineageNode(lineage, job))
    )
    .slice(0, Math.min(MAX_RECOVERY_BATCH, availableCapacity));
  if (retryable.length === 0) return null;
  const terminalCodes = retryable
    .map((job) => job.receipt.terminalCode)
    .join(", ");
  const reason = safeBoundedText(
    `${retryable.length} exact terminal receipt(s) are explicitly retryable within generation and autonomous recovery caps (${terminalCodes}).`,
    1_000,
    "Exact retryable terminal receipts remain within bounded recovery caps.",
  );
  return {
    decision: {
      kind: "recover",
      recoveries: retryable.map((job) => ({
        mode: "retry",
        predecessorJobId: job.jobId,
        predecessorReceiptDigest: job.receipt.receiptDigest,
      })),
    },
    rationale: reason,
    metadata: policyMetadata(
      "Deterministic receipt-classified retry policy; no model was invoked",
    ),
  };
}

const MODEL_RANK: Record<ModelTier, number> = {
  luna: 0,
  terra: 1,
  sol: 2,
};

const RISK_RANK: Record<
  "low" | "medium" | "high" | "consequential",
  number
> = {
  low: 0,
  medium: 1,
  high: 2,
  consequential: 3,
};

function modelRecoveryCandidate(
  snapshotDigest: string,
  target: ModelRecoveryTarget,
): RecoveryCandidate {
  const { job, node, mode, authority, targetedInput } = target;
  return {
    candidateId: sha256Hex(canonicalJson({
      protocolVersion: 1,
      snapshotDigest,
      mode,
      predecessorJobId: job.jobId,
      predecessorReceiptDigest: job.receipt.receiptDigest,
    })),
    mode,
    jobId: job.jobId,
    label: job.label ?? job.task.slice(0, 80),
    task: job.task,
    repo: job.repo,
    model: authority.model,
    agentId: authority.agentId,
    risk: authority.risk,
    acceptanceCriteria: job.acceptanceCriteria,
    terminalCode: job.receipt.terminalCode,
    recoveryDisposition: job.receipt.recoveryDisposition as
      | "retryable"
      | "remediable"
      | "needs_input"
      | "operator_stop",
    result: job.result,
    verificationNote: job.verificationNote,
    evidenceSummary: job.evidenceSummary,
    generation: node.generation,
    autonomousRecoveryCount: node.autonomousRecoveryCount,
    targetedInput,
  };
}

function validateModelRecoveryOutput(
  output: RecoveryOutput,
  candidates: readonly RecoveryCandidate[],
): z.infer<typeof recoveryRevisionSchema>[] {
  const parsed = parseWithCode(
    recoveryOutputSchema,
    output,
    "recovery_invalid",
    "Jarvis recovery output is invalid",
  );
  if (parsed.revisions.length !== candidates.length) {
    throw new SupervisorRuntimeError(
      "recovery_invalid",
      "Jarvis recovery did not revise every offered candidate exactly once",
    );
  }
  const byCandidate = new Map(
    parsed.revisions.map((revision) => [revision.candidateId, revision]),
  );
  if (
    byCandidate.size !== parsed.revisions.length
    || candidates.some((candidate) => !byCandidate.has(candidate.candidateId))
  ) {
    throw new SupervisorRuntimeError(
      "recovery_invalid",
      "Jarvis recovery substituted or duplicated a candidate identity",
    );
  }
  return candidates.map((candidate) => {
    const revision = byCandidate.get(candidate.candidateId)!;
    if (
      revision.mode !== candidate.mode
      || MODEL_RANK[revision.model] < MODEL_RANK[candidate.model]
      || RISK_RANK[revision.risk] < RISK_RANK[candidate.risk]
      || candidate.acceptanceCriteria.some((criterion) =>
        !revision.acceptanceCriteria.includes(criterion)
      )
      || revision.task.trim() === candidate.task.trim()
      || (candidate.mode === "input_revision" && !candidate.targetedInput)
    ) {
      throw new SupervisorRuntimeError(
        "recovery_authority_downgrade",
        "Jarvis recovery changed mode or weakened immutable work authority",
      );
    }
    return revision;
  });
}

export async function modelRecoveryDecision(
  snapshotDigest: string,
  snapshot: AuthoritativeSnapshot,
  targets: readonly ModelRecoveryTarget[],
  signal: AbortSignal,
  dependencies: MissionSupervisorTickDependencies,
): Promise<PreparedDecision> {
  const candidates = targets.map((target) =>
    modelRecoveryCandidate(snapshotDigest, target)
  );
  const model = dependencies.createLanguageModel(
    "sol",
    MISSION_SUPERVISOR_MODEL_TIMEOUT_MS,
  );
  const output = await dependencies.runRecovery(
    {
      missionId: snapshot.mission.missionId,
      goal: snapshot.mission.goal,
      acceptanceCriteria: snapshot.mission.acceptanceCriteria,
      candidates,
    },
    { model, abortSignal: signal },
  );
  const revisions = validateModelRecoveryOutput(output, candidates);
  return {
    decision: {
      kind: "recover",
      recoveries: revisions.map((revision, index) => ({
        mode: revision.mode,
        predecessorJobId: targets[index].job.jobId,
        predecessorReceiptDigest:
          targets[index].job.receipt.receiptDigest,
        task: revision.task,
        label: revision.label,
        model: revision.model,
        agentId: revision.agentId,
        risk: revision.risk,
        acceptanceCriteria: revision.acceptanceCriteria,
      })),
    },
    rationale: safeBoundedText(
      output.rationale,
      1_000,
      "Jarvis produced bounded receipt-classified recovery revisions.",
    ),
    metadata: modelMetadata(
      `Sol produced ${targets[0].mode} revisions for ${targets.length} exact terminal receipt(s) without weakening authority`,
      MISSION_SUPERVISOR_RECOVERY_PROMPT_VERSION,
    ),
  };
}

export function manualNewMissionDecision(
  job: SnapshotJob,
  detail: string,
): PreparedDecision {
  const label = job.label ?? job.task.slice(0, 80);
  const reason = safeBoundedText(
    `This supervised mission stopped safely because "${label}" ${detail}. Start a new mission with the required operator decision or revised scope; the terminal job will not be revived in place.`,
    1_000,
    "This supervised mission stopped safely. Start a new mission with revised scope.",
  );
  return {
    decision: { kind: "fail", reason },
    rationale: reason,
    metadata: policyMetadata(
      "Deterministic fail-closed recovery boundary; no model was invoked",
    ),
  };
}

export function invalidPendingInput(message: string): never {
  throw new SupervisorRuntimeError("invalid_pending_input_authority", message);
}

