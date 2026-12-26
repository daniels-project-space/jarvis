import type { RecoveryInput, RequestedWorkstreamInput } from "./mission-supervisor-lease-ms.impl";
import { boundedCriteria, boundedText, canonicalRepository, optionalBoundedText } from "./safe-key.impl";
import type { DelegatedWorkstreamInput, SupervisorDecisionInput, WorkerReasoningEffort } from "./safe-key.impl";
import { delegatedWorkIdentity } from "./normalize-supervisor-decision.impl";
import { modelRank, riskRank } from "./release-failure-v1.impl";
import { requireSha256Digest } from "./hold-mission-for-input.impl";

export function normalizeWorkstreams(
  workstreams: readonly RequestedWorkstreamInput[] | undefined,
): Array<{
  task: string;
  label?: string;
  repo?: string;
  model?: "luna" | "terra" | "sol";
  reasoningEffort?: WorkerReasoningEffort;
  modelReason?: string;
  agentId?: "paul" | "atlas" | "iris" | "maya" | "sentry";
  readonly?: boolean;
  approvalRequired?: boolean;
  risk?: "low" | "medium" | "high" | "consequential";
  acceptanceCriteria: string[];
}> {
  if (workstreams === undefined) return [];
  if (workstreams.length > 6) {
    throw new Error("requestedWorkstreams may contain at most 6 items");
  }
  return workstreams.map((workstream, index) => {
    const acceptanceCriteria = boundedCriteria(
      workstream.acceptanceCriteria,
      `requestedWorkstreams[${index}].acceptanceCriteria`,
      8,
    );
    if (acceptanceCriteria.length === 0) {
      throw new Error(
        `requestedWorkstreams[${index}].acceptanceCriteria must contain at least 1 item`,
      );
    }
    return {
      task: boundedText(
        workstream.task,
        `requestedWorkstreams[${index}].task`,
        12,
        4_000,
      ),
      label: optionalBoundedText(
        workstream.label,
        `requestedWorkstreams[${index}].label`,
        80,
        3,
      ),
      repo: canonicalRepository(
        workstream.repo,
        `requestedWorkstreams[${index}].repo`,
      ),
      model: workstream.model,
      reasoningEffort: workstream.reasoningEffort,
      modelReason: optionalBoundedText(
        workstream.modelReason,
        `requestedWorkstreams[${index}].modelReason`,
        300,
      ),
      agentId: workstream.agentId,
      readonly: workstream.readonly,
      approvalRequired: workstream.approvalRequired,
      risk: workstream.risk,
      acceptanceCriteria,
    };
  });
}

export function normalizeDelegatedWorkstreams(
  workstreams: readonly DelegatedWorkstreamInput[],
) {
  if (workstreams.length < 1 || workstreams.length > 6) {
    throw new Error("delegate.workstreams must contain between 1 and 6 items");
  }
  const normalized = workstreams.map((workstream, index) => {
    const acceptanceCriteria = boundedCriteria(
      workstream.acceptanceCriteria,
      `decision.workstreams[${index}].acceptanceCriteria`,
      8,
    );
    if (acceptanceCriteria.length === 0) {
      throw new Error(
        `decision.workstreams[${index}].acceptanceCriteria must contain at least 1 item`,
      );
    }
    return {
      task: boundedText(
        workstream.task,
        `decision.workstreams[${index}].task`,
        12,
        4_000,
      ),
      label: boundedText(
        workstream.label,
        `decision.workstreams[${index}].label`,
        3,
        80,
      ),
      repo: canonicalRepository(
        workstream.repo,
        `decision.workstreams[${index}].repo`,
      ),
      model: workstream.model,
      reasoningEffort: workstream.reasoningEffort,
      modelReason: boundedText(
        workstream.modelReason,
        `decision.workstreams[${index}].modelReason`,
        1,
        300,
      ),
      agentId: workstream.agentId,
      readonly: workstream.readonly,
      approvalRequired: workstream.approvalRequired,
      risk: workstream.risk,
      acceptanceCriteria,
    };
  });
  const fingerprints = normalized.map((workstream) =>
    delegatedWorkIdentity(workstream)
  );
  if (new Set(fingerprints).size !== fingerprints.length) {
    throw new Error("delegate.workstreams contains duplicate work");
  }
  return normalized;
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function workerEffortRank(value: unknown): number {
  return ["low", "medium", "high", "xhigh", "ultra", "max"].indexOf(String(value));
}

export function policyDelegationMatchesRequest(
  decision: Extract<SupervisorDecisionInput, { kind: "delegate" }>,
  requestPayloadJson: string,
  missionGoal: string,
): boolean {
  let request: Record<string, unknown> | null = null;
  try {
    request = jsonRecord(JSON.parse(requestPayloadJson));
  } catch {
    return false;
  }
  if (!request) return false;
  const desiredWorkstreams = Number(request.desiredWorkstreams);
  const requested = Array.isArray(request.requestedWorkstreams)
    ? request.requestedWorkstreams.map(jsonRecord).filter((item): item is Record<string, unknown> => item !== null)
    : [];
  if (
    !Number.isSafeInteger(desiredWorkstreams)
    || desiredWorkstreams < 1
    || decision.workstreams.length !== desiredWorkstreams
  ) return false;

  const requestRepo = typeof request.repo === "string" ? request.repo : undefined;
  const requestCriteria = Array.isArray(request.acceptanceCriteria)
    ? request.acceptanceCriteria.filter((item): item is string => typeof item === "string")
    : [];
  const preserves = (
    workstream: DelegatedWorkstreamInput,
    source: Record<string, unknown>,
    fallbackTask?: string,
  ) => {
    const sourceTask = typeof source.task === "string" ? source.task : fallbackTask;
    const sourceRepo = typeof source.repo === "string" ? source.repo : requestRepo;
    const sourceCriteria = Array.isArray(source.acceptanceCriteria)
      ? source.acceptanceCriteria.filter((item): item is string => typeof item === "string")
      : requestCriteria;
    if (!sourceTask || workstream.task !== sourceTask || workstream.repo !== sourceRepo) return false;
    if (typeof source.agentId === "string" && workstream.agentId !== source.agentId) return false;
    if (typeof source.model === "string" && modelRank(workstream.model) < modelRank(source.model)) return false;
    if (
      typeof source.reasoningEffort === "string"
      && workerEffortRank(workstream.reasoningEffort) < workerEffortRank(source.reasoningEffort)
    ) return false;
    if (source.readonly === true && workstream.readonly !== true) return false;
    if (source.approvalRequired === true && workstream.approvalRequired !== true) return false;
    if (typeof source.risk === "string" && riskRank(workstream.risk) < riskRank(source.risk)) return false;
    return sourceCriteria.every((criterion) => workstream.acceptanceCriteria.includes(criterion));
  };

  if (requested.length === 0) {
    return desiredWorkstreams === 1
      && preserves(decision.workstreams[0], { ...request, task: missionGoal }, missionGoal);
  }
  if (requested.length !== desiredWorkstreams) return false;
  const unmatched = [...decision.workstreams];
  for (const source of requested) {
    const match = unmatched.findIndex((workstream) => preserves(workstream, source));
    if (match < 0) return false;
    unmatched.splice(match, 1);
  }
  return unmatched.length === 0;
}

export function normalizeRecoveries(
  recoveries: readonly RecoveryInput[],
): RecoveryInput[] {
  if (recoveries.length < 1 || recoveries.length > 4) {
    throw new Error("recover.recoveries must contain between 1 and 4 items");
  }
  const normalized = recoveries.map((recovery, index): RecoveryInput => {
    const predecessorReceiptDigest = requireSha256Digest(
      recovery.predecessorReceiptDigest,
      `decision.recoveries[${index}].predecessorReceiptDigest`,
    );
    if (recovery.mode === "retry") {
      return {
        mode: "retry",
        predecessorJobId: recovery.predecessorJobId,
        predecessorReceiptDigest,
      };
    }
    const acceptanceCriteria = boundedCriteria(
      recovery.acceptanceCriteria,
      `decision.recoveries[${index}].acceptanceCriteria`,
      8,
    );
    if (acceptanceCriteria.length === 0) {
      throw new Error(
        `decision.recoveries[${index}].acceptanceCriteria must contain at least 1 item`,
      );
    }
    return {
      mode: recovery.mode,
      predecessorJobId: recovery.predecessorJobId,
      predecessorReceiptDigest,
      task: boundedText(
        recovery.task,
        `decision.recoveries[${index}].task`,
        12,
        4_000,
      ),
      label: boundedText(
        recovery.label,
        `decision.recoveries[${index}].label`,
        3,
        80,
      ),
      model: recovery.model,
      agentId: recovery.agentId,
      risk: recovery.risk,
      acceptanceCriteria,
    };
  });
  const predecessorIds = normalized.map((recovery) =>
    String(recovery.predecessorJobId)
  );
  if (new Set(predecessorIds).size !== predecessorIds.length) {
    throw new Error("recover.recoveries contains duplicate predecessors");
  }
  const hasRetry = normalized.some((recovery) => recovery.mode === "retry");
  if (hasRetry && normalized.some((recovery) => recovery.mode !== "retry")) {
    throw new Error(
      "recover.recoveries cannot mix policy retries with model revisions",
    );
  }
  return normalized;
}

