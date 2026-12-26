import type { Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { agentValidator, modelTierValidator, riskValidator } from "./safe-key.impl";
import type { ModelTier, WorkRisk, WorkerReasoningEffort } from "./safe-key.impl";

export const MISSION_SUPERVISOR_LEASE_MS = 10 * 60_000;

export const MISSION_SUPERVISOR_MAX_JOBS = 24;

export const MISSION_SUPERVISOR_MAX_DECISIONS = 64;

export const REQUEST_PAYLOAD_MAX_BYTES = 16 * 1024;

export const DECISION_PAYLOAD_MAX_BYTES = 48 * 1024;

export const SNAPSHOT_MAX_BYTES = 96 * 1024;

export const SYNTHESIS_SUMMARY_MAX_BYTES = 4_000;

export const NOTIFICATION_MAX_BYTES = 1_200;

export const DEFAULT_DEADLINE_MS = 7 * 24 * 60 * 60_000;

export const MIN_DEADLINE_MS = 10 * 60_000;

export const MAX_DEADLINE_MS = 30 * 24 * 60 * 60_000;

export const SUPERVISOR_DELEGATE_RECHECK_MS = 30_000;

export const SUPERVISOR_WAIT_MIN_MS = 5_000;

export const SUPERVISOR_WAIT_MAX_MS = 15 * 60_000;

export const FAILURE_ESCALATION_COUNT = 5;

export const FAILURE_BACKOFF_BASE_MS = 30_000;

export const FAILURE_BACKOFF_MAX_MS = 15 * 60_000;

// Trigger issues RFC 4648 base64url lease tokens. Both "-" and "_" are
// valid in every position, including the first character, so the durable
// authority validator must accept the complete generator alphabet.
export const SAFE_LEASE_TOKEN = /^[A-Za-z0-9_-][A-Za-z0-9._~:/+=-]{15,239}$/;

export const SAFE_ERROR_CODE = /^[a-z][a-z0-9_:-]{0,79}$/;

export const profileValidator = v.union(
  v.literal("short_fleet"),
  v.literal("durable_goal"),
);

export const reasoningEffortValidator = v.union(
  v.literal("none"),
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
  v.literal("max"),
);

const workerReasoningEffortValidator = v.union(
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
  v.literal("max"),
);

export const decisionOriginValidator = v.union(
  v.literal("model"),
  v.literal("policy"),
);

export const modelProviderValidator = v.union(
  v.literal("codex-subscription"),
  v.literal("deterministic-policy"),
);

export const controlActionValidator = v.union(
  v.literal("pause"),
  v.literal("resume"),
  v.literal("cancel"),
  v.literal("steer"),
  v.literal("provide_input"),
);

export const requestedWorkstreamValidator = v.object({
  task: v.string(),
  label: v.optional(v.string()),
  repo: v.optional(v.string()),
  model: v.optional(modelTierValidator),
  reasoningEffort: v.optional(workerReasoningEffortValidator),
  modelReason: v.optional(v.string()),
  agentId: v.optional(agentValidator),
  readonly: v.optional(v.boolean()),
  approvalRequired: v.optional(v.boolean()),
  risk: v.optional(riskValidator),
  acceptanceCriteria: v.optional(v.array(v.string())),
});

const delegatedWorkstreamValidator = v.object({
  task: v.string(),
  label: v.string(),
  repo: v.optional(v.string()),
  model: modelTierValidator,
  reasoningEffort: workerReasoningEffortValidator,
  modelReason: v.string(),
  agentId: agentValidator,
  readonly: v.boolean(),
  approvalRequired: v.boolean(),
  risk: riskValidator,
  acceptanceCriteria: v.array(v.string()),
});

const retryRecoveryValidator = v.object({
  mode: v.literal("retry"),
  predecessorJobId: v.id("jobs"),
  predecessorReceiptDigest: v.string(),
});

const revisedRecoveryFields = {
  predecessorJobId: v.id("jobs"),
  predecessorReceiptDigest: v.string(),
  task: v.string(),
  label: v.string(),
  model: modelTierValidator,
  agentId: agentValidator,
  risk: riskValidator,
  acceptanceCriteria: v.array(v.string()),
};

const remediateRecoveryValidator = v.object({
  mode: v.literal("remediate"),
  ...revisedRecoveryFields,
});

const inputRevisionRecoveryValidator = v.object({
  mode: v.literal("input_revision"),
  ...revisedRecoveryFields,
});

const recoveryValidator = v.union(
  retryRecoveryValidator,
  remediateRecoveryValidator,
  inputRevisionRecoveryValidator,
);

export const supervisorDecisionValidator = v.union(
  v.object({
    kind: v.literal("delegate"),
    workstreams: v.array(delegatedWorkstreamValidator),
  }),
  v.object({
    kind: v.literal("recover"),
    recoveries: v.array(recoveryValidator),
  }),
  v.object({
    kind: v.literal("wait"),
    delayMs: v.number(),
    reason: v.string(),
  }),
  v.object({
    kind: v.literal("request_input"),
    question: v.string(),
    reason: v.string(),
    target: v.optional(v.object({
      predecessorJobId: v.id("jobs"),
      predecessorReceiptDigest: v.string(),
    })),
  }),
  v.object({
    kind: v.literal("replan"),
    reason: v.string(),
  }),
  v.object({
    kind: v.literal("synthesize"),
    summary: v.string(),
  }),
  v.object({
    kind: v.literal("fail"),
    reason: v.string(),
  }),
);

export type RequestedWorkstreamInput = {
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
  acceptanceCriteria?: string[];
};

export type PermanentAgent = "paul" | "atlas" | "iris" | "maya" | "sentry";

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";

type DecisionOrigin = "model" | "policy";

type ModelProvider = "codex-subscription" | "deterministic-policy";

export type SupervisorControlAction =
  | "pause"
  | "resume"
  | "cancel"
  | "steer"
  | "provide_input";

type RetryRecoveryInput = {
  mode: "retry";
  predecessorJobId: Id<"jobs">;
  predecessorReceiptDigest: string;
};

type RevisedRecoveryInput = {
  mode: "remediate" | "input_revision";
  predecessorJobId: Id<"jobs">;
  predecessorReceiptDigest: string;
  task: string;
  label: string;
  model: ModelTier;
  agentId: PermanentAgent;
  risk: WorkRisk;
  acceptanceCriteria: string[];
};

export type RecoveryInput = RetryRecoveryInput | RevisedRecoveryInput;

export type CommitMetadataInput = {
  decisionOrigin: DecisionOrigin;
  modelProvider: ModelProvider;
  modelTier: ModelTier;
  modelId: string;
  reasoningEffort: ReasoningEffort;
  tierReason: string;
  supervisorPromptVersion: string;
  triggerRunId: string;
  deploymentVersion?: string;
};

