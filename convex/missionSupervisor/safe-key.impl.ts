import { query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { canonicalizeRepository } from "../../src/lib/workflow-contract";
import type { PermanentAgent, ReasoningEffort, RecoveryInput } from "./mission-supervisor-lease-ms.impl";

export const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/;

export const TERMINAL_JOB_STATUSES = new Set([
  "done",
  "error",
  "cancelled",
  "needs_input",
]);

export const modelTierValidator = v.union(
  v.literal("luna"),
  v.literal("terra"),
  v.literal("sol"),
);

export const agentValidator = v.union(
  v.literal("paul"),
  v.literal("atlas"),
  v.literal("iris"),
  v.literal("maya"),
  v.literal("sentry"),
);

export const riskValidator = v.union(
  v.literal("low"),
  v.literal("medium"),
  v.literal("high"),
  v.literal("consequential"),
);

export type MissionSupervisorState = Doc<"missionSupervisorState">;

export type MissionSupervisorControl = Doc<"missionSupervisorControls">;

export type Mission = Doc<"missions">;

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ModelTier = "luna" | "terra" | "sol";

export type WorkRisk = "low" | "medium" | "high" | "consequential";

export type WorkerReasoningEffort = Exclude<ReasoningEffort, "none">;

export type SupervisorWakeTicket = {
  protocolVersion: 1;
  missionId: Id<"missions">;
  expectedLeaseVersion: number;
  expectedEpoch: number;
  expectedDecisionSequence: number;
  expectedInputRevision: number;
};

export type DelegatedWorkstreamInput = {
  task: string;
  label: string;
  repo?: string;
  model: ModelTier;
  reasoningEffort: WorkerReasoningEffort;
  modelReason: string;
  agentId: PermanentAgent;
  readonly: boolean;
  approvalRequired: boolean;
  risk: WorkRisk;
  acceptanceCriteria: string[];
};

export type SupervisorDecisionInput =
  | { kind: "delegate"; workstreams: DelegatedWorkstreamInput[] }
  | { kind: "recover"; recoveries: RecoveryInput[] }
  | { kind: "wait"; delayMs: number; reason: string }
  | {
      kind: "request_input";
      question: string;
      reason: string;
      target?: {
        predecessorJobId: Id<"jobs">;
        predecessorReceiptDigest: string;
      };
    }
  | { kind: "replan"; reason: string }
  | { kind: "synthesize"; summary: string }
  | { kind: "fail"; reason: string };

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function truncateUtf8(value: string, maximumBytes: number): string {
  if (utf8Bytes(value) <= maximumBytes) return value;
  let result = "";
  let bytes = 0;
  for (const character of value) {
    const size = utf8Bytes(character);
    if (bytes + size > maximumBytes) break;
    result += character;
    bytes += size;
  }
  return result;
}

export function boundedText(
  value: string,
  field: string,
  minimumBytes: number,
  maximumBytes: number,
): string {
  const normalized = value.trim();
  const bytes = utf8Bytes(normalized);
  if (bytes < minimumBytes || bytes > maximumBytes) {
    throw new Error(`${field} must be between ${minimumBytes} and ${maximumBytes} UTF-8 bytes`);
  }
  return normalized;
}

export function redactedBoundedText(
  value: string,
  field: string,
  minimumBytes: number,
  maximumBytes: number,
): string {
  const bounded = boundedText(value, field, minimumBytes, maximumBytes);
  return boundedText(
    redactSensitiveText(bounded),
    field,
    minimumBytes,
    maximumBytes,
  );
}

export function optionalBoundedText(
  value: string | undefined,
  field: string,
  maximumBytes: number,
  minimumBytes = 1,
): string | undefined {
  if (value === undefined) return undefined;
  return boundedText(value, field, minimumBytes, maximumBytes);
}

export function boundedInteger(
  value: number | undefined,
  field: string,
  minimum: number,
  maximum: number,
  fallback: number,
): number {
  const normalized = value ?? fallback;
  if (!Number.isSafeInteger(normalized) || normalized < minimum || normalized > maximum) {
    throw new Error(`${field} must be an integer between ${minimum} and ${maximum}`);
  }
  return normalized;
}

export function boundedCriteria(
  value: readonly string[] | undefined,
  field: string,
  maximumItems: number,
): string[] {
  if (value === undefined) return [];
  if (value.length > maximumItems) {
    throw new Error(`${field} may contain at most ${maximumItems} items`);
  }
  const normalized = value.map((item, index) =>
    boundedText(item, `${field}[${index}]`, 1, 500)
  );
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`${field} contains duplicate items`);
  }
  return normalized;
}

export function canonicalRepository(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, field, 1, 120);
  const repository = canonicalizeRepository(bounded, { allowShortName: true }) ?? undefined;
  if (!repository) throw new Error(`${field} must be a canonical admitted repository`);
  return repository;
}

export function canonicalJson(value: unknown): string {
  const counter = { nodes: 0 };
  const encode = (item: unknown, depth: number): string => {
    counter.nodes += 1;
    if (counter.nodes > 4_096 || depth > 16) {
      throw new Error("Canonical payload exceeds structural bounds");
    }
    if (item === null) return "null";
    if (typeof item === "string" || typeof item === "boolean") {
      return JSON.stringify(item);
    }
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new Error("Canonical payload contains a non-finite number");
      return JSON.stringify(item);
    }
    if (Array.isArray(item)) {
      return `[${item.map((entry) => {
        if (entry === undefined) throw new Error("Canonical arrays may not contain undefined");
        return encode(entry, depth + 1);
      }).join(",")}]`;
    }
    if (typeof item === "object") {
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error("Canonical payload must contain plain objects only");
      }
      const record = item as Record<string, unknown>;
      const members = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${encode(record[key], depth + 1)}`);
      return `{${members.join(",")}}`;
    }
    throw new Error("Canonical payload contains an unsupported value");
  };
  return encode(value, 0);
}

export async function stateForMission(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
): Promise<MissionSupervisorState | null> {
  const rows = await ctx.db
    .query("missionSupervisorState")
    .withIndex("by_mission", (q) => q.eq("missionId", missionId))
    .take(2);
  if (rows.length > 1) throw new Error("Mission supervisor state is not unique");
  return rows[0] ?? null;
}

export function validFenceInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative safe integer`);
  }
}

export function clearLease() {
  return {
    leaseOwner: undefined,
    leaseToken: undefined,
    leaseHeartbeatAt: undefined,
    leaseUntil: undefined,
  };
}

