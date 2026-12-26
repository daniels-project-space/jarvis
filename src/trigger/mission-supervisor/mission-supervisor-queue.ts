import type { LanguageModelV2 } from "@ai-sdk/provider";
import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import type { MissionSupervisorDispatchOptions, MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import type { SupervisorPlanningTickInput, SupervisorPlanningTickResult } from "../../mastra/mission-supervisor-network";
import type { ModelTier } from "../../mastra/team";
import { MAX_JOBS, boundedString, digest, nonNegativeInteger, positiveInteger } from "./primitives";
import type { JsonRecord, ReceiptReadyJob, RecoveryCandidate, RecoveryOutput } from "./max-jobs";

export const MISSION_SUPERVISOR_QUEUE = "jarvis-mission-supervisor";

export const MISSION_SUPERVISOR_CONCURRENCY_LIMIT = 4;

export const MISSION_SUPERVISOR_MAX_DUE = 8;

export const MISSION_SUPERVISOR_ACTIVE_WAIT_MS = 15 * 60_000;

export const MISSION_SUPERVISOR_RECEIPT_WAIT_MS = 30_000;

export const MISSION_SUPERVISOR_HEARTBEAT_MS = 60_000;

export const MISSION_SUPERVISOR_MODEL_TIMEOUT_MS = 240_000;

export const MISSION_SUPERVISOR_PROMPT_VERSION = "jarvis-mission-supervisor-v1";

export const MISSION_SUPERVISOR_POLICY_MODEL_ID = "jarvis-supervisor-policy-v1";

export const MISSION_SUPERVISOR_RECOVERY_PROMPT_VERSION =
  "jarvis-mission-recovery-v1";

export const MAX_SUPERSESSIONS = MAX_JOBS - 1;

export const MAX_SNAPSHOT_BYTES = 96 * 1_024;

export const MAX_REQUEST_BYTES = 16 * 1_024;

export const MAX_RECOVERY_PROMPT_BYTES = 64 * 1_024;

export const MAX_SYNTHESIS_PROMPT_BYTES = 80 * 1_024;

export { SAFE_ID, DIGEST, TERMINAL_CODE } from "./primitives";

export const ACTIVE_JOB_STATUSES = new Set([
  "pending",
  "queued",
  "dispatching",
  "running",
  "checkpointed",
  "paused",
  "steering",
  "steered",
  "awaiting_approval",
]);

export const TERMINAL_JOB_STATUSES = new Set([
  "done",
  "error",
  "cancelled",
  "needs_input",
]);

type ConvexKind = "query" | "mutation";

export type SupervisorDecisionKind =
  | "delegate"
  | "recover"
  | "wait"
  | "request_input"
  | "replan"
  | "synthesize"
  | "fail";

export type PolicyMetadata = {
  decisionOrigin: "policy";
  modelProvider: "deterministic-policy";
  modelTier: "luna";
  modelId: typeof MISSION_SUPERVISOR_POLICY_MODEL_ID;
  reasoningEffort: "none";
  tierReason: string;
  supervisorPromptVersion: string;
};

export type ModelMetadata = {
  decisionOrigin: "model";
  modelProvider: "codex-subscription";
  modelTier: ModelTier;
  modelId: string;
  reasoningEffort: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
  tierReason: string;
  supervisorPromptVersion: string;
};

export type DecisionMetadata = PolicyMetadata | ModelMetadata;

export type MissionSupervisorRunContext = {
  runId: string;
  deploymentVersion?: string;
  signal: AbortSignal;
};

export type SupervisorDecision =
  | {
      kind: "delegate";
      workstreams: Array<{
        task: string;
        label: string;
        repo?: string;
        model: ModelTier;
        reasoningEffort: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
        modelReason: string;
        agentId: "paul" | "atlas" | "iris" | "maya" | "sentry";
        readonly: boolean;
        approvalRequired: boolean;
        risk: "low" | "medium" | "high" | "consequential";
        acceptanceCriteria: string[];
      }>;
    }
  | {
      kind: "recover";
      recoveries: Array<
        | {
            mode: "retry";
            predecessorJobId: string;
            predecessorReceiptDigest: string;
          }
        | {
            mode: "remediate" | "input_revision";
            predecessorJobId: string;
            predecessorReceiptDigest: string;
            task: string;
            label: string;
            model: ModelTier;
            agentId: "paul" | "atlas" | "iris" | "maya" | "sentry";
            risk: "low" | "medium" | "high" | "consequential";
            acceptanceCriteria: string[];
          }
      >;
    }
  | { kind: "wait"; delayMs: number; reason: string }
  | {
      kind: "request_input";
      question: string;
      reason: string;
      target?: {
        predecessorJobId: string;
        predecessorReceiptDigest: string;
      };
    }
  | { kind: "replan"; reason: string }
  | { kind: "synthesize"; summary: string }
  | { kind: "fail"; reason: string };

export type SynthesisOutput = {
  summary: string;
  evidence: string[];
};

export type SynthesisInput = {
  missionId: string;
  goal: string;
  acceptanceCriteria: string[];
  jobs: ReceiptReadyJob[];
};

export type RecoveryInput = {
  missionId: string;
  goal: string;
  acceptanceCriteria: string[];
  candidates: RecoveryCandidate[];
};

export interface MissionSupervisorTickDependencies {
  convex(
    kind: ConvexKind,
    path: string,
    args: Readonly<JsonRecord>,
  ): Promise<unknown>;
  createLeaseToken(): string;
  createLanguageModel(tier: ModelTier, turnTimeoutMs: number): LanguageModelV2;
  runPlanningNetwork(
    input: SupervisorPlanningTickInput,
    options: {
      modelFor: (tier: ModelTier) => LanguageModelV2;
      abortSignal?: AbortSignal;
    },
  ): Promise<SupervisorPlanningTickResult>;
  runSynthesis(
    input: SynthesisInput,
    options: { model: LanguageModelV2; abortSignal: AbortSignal },
  ): Promise<SynthesisOutput>;
  runRecovery(
    input: RecoveryInput,
    options: { model: LanguageModelV2; abortSignal: AbortSignal },
  ): Promise<RecoveryOutput>;
  scheduleHeartbeat(callback: () => void, delayMs: number): unknown;
  cancelHeartbeat(handle: unknown): void;
}

export interface MissionSupervisorSweepDependencies {
  convex(
    kind: ConvexKind,
    path: string,
    args: Readonly<JsonRecord>,
  ): Promise<unknown>;
  dispatchTick(
    payload: MissionSupervisorTickPayload,
    options: MissionSupervisorDispatchOptions,
  ): Promise<{ id: string }>;
}

export const projectAdmissionSchema = z.object({
  protocolVersion: z.literal(2),
  canonicalProjectId: boundedString(120),
  repository: boundedString(120).optional(),
  sourceProvider: z.enum(["github", "none"]),
  sourceBranch: boundedString(240).optional(),
  sourceRef: boundedString(500).optional(),
  sourceHeadSha: boundedString(80).optional(),
  sourceObservedAt: nonNegativeInteger,
  sourceAdmissionDigest: digest,
}).strict();

const requestedWorkstreamSchema = z.object({
  task: boundedString(4_000),
  label: boundedString(80).optional(),
  repo: boundedString(120).optional(),
  model: z.enum(["luna", "terra", "sol"]).optional(),
  reasoningEffort: z.enum(["low", "medium", "high", "xhigh", "ultra", "max"]).optional(),
  modelReason: boundedString(300).optional(),
  agentId: z.enum(["paul", "atlas", "iris", "maya", "sentry"]).optional(),
  readonly: z.boolean().optional(),
  approvalRequired: z.boolean().optional(),
  risk: z.enum(["low", "medium", "high", "consequential"]).optional(),
  acceptanceCriteria: z.array(boundedString(500)).min(1).max(8),
}).strict();

export const requestPayloadSchema = z.object({
  protocolVersion: z.literal(1),
  goal: boundedString(500).min(12),
  profile: z.enum(["short_fleet", "durable_goal"]),
  context: boundedString(8_000).optional(),
  repo: boundedString(120).optional(),
  desiredWorkstreams: z.number().int().min(1).max(6),
  requestedWorkstreams: z.array(requestedWorkstreamSchema).max(6),
  acceptanceCriteria: z.array(boundedString(500)).max(8),
  projectAdmissions: z.array(projectAdmissionSchema).min(1).max(16),
  originThreadId: boundedString(120),
  priority: z.number().int().min(0).max(100),
  risk: z.enum(["low", "medium", "high", "consequential"]),
  deadlineMs: positiveInteger,
}).strict().superRefine((request, context) => {
  if (request.requestedWorkstreams.length > request.desiredWorkstreams) {
    context.addIssue({
      code: "custom",
      path: ["requestedWorkstreams"],
      message:
        "Explicit requested workstreams cannot exceed desiredWorkstreams",
    });
  }
});

