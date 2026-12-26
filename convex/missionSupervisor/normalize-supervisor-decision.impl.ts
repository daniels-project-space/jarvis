import type { ProjectSourceAdmission } from "../../src/lib/source-admission";
import { SAFE_KEY, boundedCriteria, boundedInteger, boundedText, canonicalJson, canonicalRepository, optionalBoundedText, redactedBoundedText, utf8Bytes } from "./safe-key.impl";
import type { MissionSupervisorState, SupervisorDecisionInput, SupervisorWakeTicket } from "./safe-key.impl";
import { normalizeDelegatedWorkstreams, normalizeRecoveries, normalizeWorkstreams } from "./normalize-workstreams.impl";
import { DEFAULT_DEADLINE_MS, MAX_DEADLINE_MS, MIN_DEADLINE_MS, REQUEST_PAYLOAD_MAX_BYTES, SAFE_LEASE_TOKEN, SUPERVISOR_WAIT_MAX_MS, SUPERVISOR_WAIT_MIN_MS, SYNTHESIS_SUMMARY_MAX_BYTES } from "./mission-supervisor-lease-ms.impl";
import type { CommitMetadataInput, RequestedWorkstreamInput } from "./mission-supervisor-lease-ms.impl";
import { requireSha256Digest } from "./hold-mission-for-input.impl";

export function normalizeSupervisorDecision(
  decision: SupervisorDecisionInput,
): SupervisorDecisionInput {
  switch (decision.kind) {
    case "delegate":
      return {
        kind: "delegate",
        workstreams: normalizeDelegatedWorkstreams(decision.workstreams),
      };
    case "recover":
      return {
        kind: "recover",
        recoveries: normalizeRecoveries(decision.recoveries),
      };
    case "wait":
      return {
        kind: "wait",
        delayMs: boundedInteger(
          decision.delayMs,
          "decision.delayMs",
          SUPERVISOR_WAIT_MIN_MS,
          SUPERVISOR_WAIT_MAX_MS,
          decision.delayMs,
        ),
        reason: redactedBoundedText(
          decision.reason,
          "decision.reason",
          1,
          500,
        ),
      };
    case "request_input":
      return {
        kind: "request_input",
        question: redactedBoundedText(
          decision.question,
          "decision.question",
          12,
          1_000,
        ),
        reason: redactedBoundedText(
          decision.reason,
          "decision.reason",
          1,
          500,
        ),
        target: decision.target
          ? {
            predecessorJobId: decision.target.predecessorJobId,
            predecessorReceiptDigest: requireSha256Digest(
              decision.target.predecessorReceiptDigest,
              "decision.target.predecessorReceiptDigest",
            ),
          }
          : undefined,
      };
    case "replan":
      return {
        kind: "replan",
        reason: redactedBoundedText(
          decision.reason,
          "decision.reason",
          12,
          1_000,
        ),
      };
    case "synthesize":
      return {
        kind: "synthesize",
        summary: redactedBoundedText(
          decision.summary,
          "decision.summary",
          12,
          SYNTHESIS_SUMMARY_MAX_BYTES,
        ),
      };
    case "fail":
      return {
        kind: "fail",
        reason: redactedBoundedText(
          decision.reason,
          "decision.reason",
          12,
          1_000,
        ),
      };
  }
}

export function normalizeCommitMetadata(
  decision: SupervisorDecisionInput,
  input: CommitMetadataInput,
) {
  const metadata = {
    decisionOrigin: input.decisionOrigin,
    modelProvider: input.modelProvider,
    modelTier: input.modelTier,
    modelId: boundedText(input.modelId, "modelId", 1, 120),
    reasoningEffort: input.reasoningEffort,
    tierReason: redactedBoundedText(input.tierReason, "tierReason", 1, 500),
    supervisorPromptVersion: boundedText(
      input.supervisorPromptVersion,
      "supervisorPromptVersion",
      1,
      80,
    ),
    triggerRunId: boundedText(input.triggerRunId, "triggerRunId", 1, 160),
    deploymentVersion: optionalBoundedText(
      input.deploymentVersion,
      "deploymentVersion",
      160,
    ),
  };
  const policyKind = ["wait", "replan"].includes(decision.kind)
    || (decision.kind === "recover"
      && decision.recoveries.every((recovery) => recovery.mode === "retry"));
  const modelOnlyKind = decision.kind === "recover"
    && decision.recoveries.every((recovery) => recovery.mode !== "retry");
  if (
    metadata.decisionOrigin === "model"
      ? metadata.modelProvider !== "codex-subscription"
      : metadata.modelProvider !== "deterministic-policy"
  ) {
    throw new Error("decisionOrigin and modelProvider do not match");
  }
  if (policyKind && metadata.decisionOrigin !== "policy") {
    throw new Error(`${decision.kind} must use deterministic policy authorship`);
  }
  if (modelOnlyKind && metadata.decisionOrigin !== "model") {
    throw new Error(`${decision.kind} must use Codex subscription authorship`);
  }
  if (metadata.decisionOrigin === "policy" && (
    metadata.modelTier !== "luna"
    || metadata.modelId !== "jarvis-supervisor-policy-v1"
    || metadata.reasoningEffort !== "none"
  )) {
    throw new Error("Deterministic policy metadata is not canonical");
  }
  if (metadata.decisionOrigin === "model" && metadata.reasoningEffort === "none") {
    throw new Error("Model-authored decisions require a model reasoning effort");
  }
  return metadata;
}

export function sortedAdmissions(
  admissions: readonly ProjectSourceAdmission[],
): ProjectSourceAdmission[] {
  return admissions
    .map((admission) => ({ ...admission }))
    .sort((left, right) =>
      (left.repository ?? "evidence").localeCompare(right.repository ?? "evidence")
    );
}

export function delegatedWorkIdentity(work: {
  agentId: string | null | undefined;
  repo: string | null | undefined;
  task: string;
}): string {
  return canonicalJson({
    agentId: work.agentId ?? null,
    repo: work.repo ?? null,
    task: work.task.trim().replace(/\s+/gu, " ").toLowerCase(),
  });
}

export function normalizedStartRequest(args: {
  requestKey: string;
  goal: string;
  profile?: "short_fleet" | "durable_goal";
  context?: string;
  repo?: string;
  desiredWorkstreams?: number;
  requestedWorkstreams?: RequestedWorkstreamInput[];
  acceptanceCriteria?: string[];
  projectAdmissions: ProjectSourceAdmission[];
  originThreadId?: string;
  priority?: number;
  risk?: "low" | "medium" | "high" | "consequential";
  deadlineMs?: number;
}) {
  const requestKey = boundedText(args.requestKey, "requestKey", 1, 160);
  if (!SAFE_KEY.test(requestKey)) throw new Error("requestKey has an invalid format");
  const goal = boundedText(args.goal, "goal", 12, 500);
  const profile = args.profile ?? "short_fleet";
  const context = optionalBoundedText(args.context, "context", 8_000);
  const repo = canonicalRepository(args.repo, "repo");
  const requestedWorkstreams = normalizeWorkstreams(args.requestedWorkstreams);
  const minimumDesiredWorkstreams = profile === "durable_goal" ? 2 : 1;
  const desiredWorkstreams = boundedInteger(
    args.desiredWorkstreams,
    "desiredWorkstreams",
    minimumDesiredWorkstreams,
    6,
    Math.max(minimumDesiredWorkstreams, requestedWorkstreams.length),
  );
  const acceptanceCriteria = boundedCriteria(
    args.acceptanceCriteria,
    "acceptanceCriteria",
    8,
  );
  const projectAdmissions = sortedAdmissions(args.projectAdmissions);
  const originThreadId =
    optionalBoundedText(args.originThreadId, "originThreadId", 120) ?? "main";
  const priority = boundedInteger(args.priority, "priority", 0, 100, 50);
  const risk = args.risk ?? "low";
  const deadlineMs = boundedInteger(
    args.deadlineMs,
    "deadlineMs",
    MIN_DEADLINE_MS,
    MAX_DEADLINE_MS,
    DEFAULT_DEADLINE_MS,
  );
  const payload = {
    protocolVersion: 1,
    goal,
    profile,
    context,
    repo,
    desiredWorkstreams,
    requestedWorkstreams,
    acceptanceCriteria,
    projectAdmissions,
    originThreadId,
    priority,
    risk,
    deadlineMs,
  };
  const requestPayloadJson = canonicalJson(payload);
  const idempotencyPayloadJson = canonicalJson({
    ...payload,
    projectAdmissions: projectAdmissions.map((admission) => ({
      protocolVersion: admission.protocolVersion,
      canonicalProjectId: admission.canonicalProjectId,
      repository: admission.repository ?? null,
      sourceProvider: admission.sourceProvider,
      sourceBranch: admission.sourceBranch ?? null,
      sourceRef: admission.sourceRef ?? null,
    })),
  });
  if (utf8Bytes(requestPayloadJson) > REQUEST_PAYLOAD_MAX_BYTES) {
    throw new Error(`Canonical request payload exceeds ${REQUEST_PAYLOAD_MAX_BYTES} UTF-8 bytes`);
  }
  return {
    requestKey,
    payload,
    requestPayloadJson,
    idempotencyPayloadJson,
  };
}

export function validateLeaseIdentity(owner: string, token: string): void {
  if (!SAFE_KEY.test(owner)) throw new Error("leaseOwner has an invalid format");
  if (!SAFE_LEASE_TOKEN.test(token)) throw new Error("leaseToken has an invalid format");
}

export function supervisorWakeTicket(
  state: Pick<
    MissionSupervisorState,
    | "missionId"
    | "leaseVersion"
    | "epoch"
    | "nextDecisionSequence"
    | "inputRevision"
  >,
): SupervisorWakeTicket {
  return {
    protocolVersion: 1,
    missionId: state.missionId,
    expectedLeaseVersion: state.leaseVersion,
    expectedEpoch: state.epoch,
    expectedDecisionSequence: state.nextDecisionSequence,
    expectedInputRevision: state.inputRevision,
  };
}

