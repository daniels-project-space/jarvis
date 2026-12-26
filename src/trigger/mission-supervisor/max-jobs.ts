import { createHash } from "node:crypto";
import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import type { ModelTier } from "../../mastra/team";
import { codexModelFor } from "../model-policy";
import { MISSION_SUPERVISOR_POLICY_MODEL_ID, MISSION_SUPERVISOR_PROMPT_VERSION, requestPayloadSchema } from "./mission-supervisor-queue";
import { TERMINAL_CODE, boundedString, digest, nonNegativeInteger, nullableDigest, positiveInteger } from "./primitives";
import type { DecisionMetadata, ModelMetadata, PolicyMetadata, SupervisorDecision } from "./mission-supervisor-queue";
import { authoritativeSnapshotSchema, snapshotJobSchema, supersessionSchema, workReceiptSchema } from "./snapshot-job-schema";
import { planningWorkstreamSchema } from "./planning-workstream-schema";

export {
  MAX_JOBS,
  MAX_RECOVERY_BATCH,
  MAX_RECOVERY_GENERATION,
  MAX_AUTONOMOUS_RECOVERIES,
  nonNegativeInteger,
  positiveInteger,
  digest,
  nullableDigest,
  boundedString,
} from "./primitives";

export type JsonRecord = Record<string, unknown>;

export type SupervisorLeaseFence = {
  missionId: string;
  leaseOwner: string;
  leaseToken: string;
  leaseVersion: number;
  expectedEpoch: number;
  expectedDecisionSequence: number;
  expectedInputRevision: number;
};

export type PreparedDecision = {
  decision: SupervisorDecision;
  rationale: string;
  metadata: DecisionMetadata;
};

export type RecoveryMode = "remediate" | "input_revision";

export type RecoveryCandidate = {
  candidateId: string;
  mode: RecoveryMode;
  jobId: string;
  label: string;
  task: string;
  repo: string | null;
  model: ModelTier;
  agentId: "paul" | "atlas" | "iris" | "maya" | "sentry";
  risk: "low" | "medium" | "high" | "consequential";
  acceptanceCriteria: string[];
  terminalCode: string;
  recoveryDisposition:
    | "retryable"
    | "remediable"
    | "needs_input"
    | "operator_stop";
  result: string | null;
  verificationNote: string | null;
  evidenceSummary: string | null;
  generation: number;
  autonomousRecoveryCount: number;
  targetedInput: string | null;
};

export type RecoveryOutput = {
  revisions: Array<{
    candidateId: string;
    mode: RecoveryMode;
    task: string;
    label: string;
    model: ModelTier;
    agentId: "paul" | "atlas" | "iris" | "maya" | "sentry";
    risk: "low" | "medium" | "high" | "consequential";
    acceptanceCriteria: string[];
  }>;
  rationale: string;
};

export class SupervisorRuntimeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SupervisorRuntimeError";
    this.code = code;
  }
}

export { workReceiptSchema } from "./snapshot-job-schema";

export type AuthoritativeSnapshot = z.infer<typeof authoritativeSnapshotSchema>;

export type SnapshotJob = z.infer<typeof snapshotJobSchema>;

export type SnapshotSupersession = z.infer<typeof supersessionSchema>;

export type RequestPayload = z.infer<typeof requestPayloadSchema>;

export type ReceiptReadyJob = SnapshotJob & {
  receipt: z.infer<typeof workReceiptSchema>;
};

export const claimSuccessSchema = z.object({
  claimed: z.literal(true),
  missionId: boundedString(160),
  epoch: positiveInteger,
  nextDecisionSequence: positiveInteger,
  inputRevision: nonNegativeInteger,
  leaseVersion: positiveInteger,
  leaseUntil: positiveInteger,
  snapshot: z.unknown(),
  snapshotDigest: digest,
}).strict();

export const planningResultSchema = z.object({
  kind: z.enum(["ready_to_commit", "no_proposals"]),
  tickId: boundedString(160),
  missionId: boundedString(160),
  proposals: z.array(planningWorkstreamSchema).max(6),
  iterations: positiveInteger.max(6),
  selectedAgents: z.array(
    z.enum(["paul", "atlas", "iris", "maya", "sentry"]),
  ).max(5),
  terminalReason: z.enum([
    "desired_proposals_reached",
    "primitive_cap_reached",
  ]),
  networkStatus: z.literal("success"),
}).strict();

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function safeBoundedText(
  value: string,
  maximumBytes: number,
  fallback: string,
): string {
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized) return fallback;
  if (utf8Bytes(normalized) <= maximumBytes) return normalized;
  let result = "";
  for (const character of normalized) {
    if (utf8Bytes(result + character) > maximumBytes) break;
    result += character;
  }
  return result || fallback;
}

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new SupervisorRuntimeError(
        "invalid_snapshot",
        "Snapshot contains a non-finite number",
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as JsonRecord;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  throw new SupervisorRuntimeError(
    "invalid_snapshot",
    "Snapshot contains an unsupported value",
  );
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function parseWithCode<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: string,
  message: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new SupervisorRuntimeError(code, message);
  return parsed.data;
}

export function policyMetadata(reason: string): PolicyMetadata {
  return {
    decisionOrigin: "policy",
    modelProvider: "deterministic-policy",
    modelTier: "luna",
    modelId: MISSION_SUPERVISOR_POLICY_MODEL_ID,
    reasoningEffort: "none",
    tierReason: safeBoundedText(reason, 500, "Deterministic supervisor policy"),
    supervisorPromptVersion: MISSION_SUPERVISOR_PROMPT_VERSION,
  };
}

export function modelMetadata(reason: string, promptVersion: string): ModelMetadata {
  const selection = codexModelFor("sol");
  return {
    decisionOrigin: "model",
    modelProvider: "codex-subscription",
    modelTier: "sol",
    modelId: selection.model,
    reasoningEffort: selection.effort,
    tierReason: safeBoundedText(reason, 500, "Subscription supervisor decision"),
    supervisorPromptVersion: promptVersion,
  };
}

export type ExactTerminalJob = SnapshotJob & {
  receipt: z.infer<typeof workReceiptSchema> & {
    protocolVersion: 2;
    receiptDigest: string;
    terminalCode: string;
    recoveryDisposition:
      | "none"
      | "retryable"
      | "remediable"
      | "needs_input"
      | "operator_stop";
    observedInputRevision: number;
    authorityDigest: string;
    schedulingBindingDigest: string;
    workOrderRevisionId: string;
    workOrderRevision: number;
    workOrderRevisionDigest: string;
    canonicalProjectId: string;
    resultDigest: string;
    evidenceDigest: string;
  };
};

export type RecoveryLineageNode = {
  rootJobId: string;
  generation: number;
  autonomousRecoveryCount: number;
};

