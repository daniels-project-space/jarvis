import { isProxy } from "node:util/types";
import type { CodexImageInput } from "../../lib/codex-image-data";
import type { ToolInvocationContext } from "../../lib/tool-invocation-context";
import type { JsonObject } from "./json-object";
import { CodexPermissionAttestationError, OUTPUT_SCHEMA_MAX_BYTES, OUTPUT_SCHEMA_MAX_DEPTH, OUTPUT_SCHEMA_MAX_KEY_LENGTH, OUTPUT_SCHEMA_MAX_NODES } from "./codex-foreground-owner-tool-turn";
import type { CodexDynamicToolHostContext, CodexPermissionProfileOptions } from "./codex-foreground-owner-tool-turn";

export function verifyCodexPermissionAttestation(
  response: JsonObject,
  expected: CodexPermissionProfileOptions["expected"],
): void {
  const active = response.activePermissionProfile as JsonObject | undefined;
  const sandbox = response.sandbox as JsonObject | undefined;
  if (active?.id !== expected.activePermissionProfileId) {
    throw new CodexPermissionAttestationError("Codex thread did not activate the required permission profile");
  }
  if (sandbox?.type !== expected.sandbox.type || sandbox?.networkAccess !== expected.sandbox.networkAccess) {
    throw new CodexPermissionAttestationError("Codex thread did not attest the required read-only, network-denied sandbox");
  }
}

export function validateCodexOutputSchema(outputSchema: JsonObject): JsonObject {
  let nodes = 0;
  const ancestors = new Set<object>();
  const invalid = (): never => {
    throw new Error("Codex output schema is invalid");
  };
  if (outputSchema === null || typeof outputSchema !== "object"
    || Array.isArray(outputSchema) || isProxy(outputSchema)) invalid();
  try {
    const rootPrototype = Object.getPrototypeOf(outputSchema);
    if (rootPrototype !== Object.prototype && rootPrototype !== null) invalid();
  } catch (error) {
    if (error instanceof Error && error.message === "Codex output schema is invalid") throw error;
    invalid();
  }
  const visit = (value: unknown, depth: number): void => {
    nodes += 1;
    if (nodes > OUTPUT_SCHEMA_MAX_NODES || depth > OUTPUT_SCHEMA_MAX_DEPTH) invalid();
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) invalid();
      return;
    }
    if (typeof value !== "object") return invalid();
    const objectValue = value;

    if (ancestors.has(objectValue)) return invalid();
    if (isProxy(objectValue)) return invalid();
    ancestors.add(objectValue);
    try {
      if (Object.getOwnPropertySymbols(objectValue).length) return invalid();
      if (Array.isArray(objectValue)) {
        if (Object.getPrototypeOf(objectValue) !== Array.prototype) return invalid();
        const names = Object.getOwnPropertyNames(objectValue);
        const remainingNodes = OUTPUT_SCHEMA_MAX_NODES - nodes;
        if (objectValue.length > remainingNodes || names.length > remainingNodes) return invalid();
        if (names.length !== objectValue.length + 1 || !names.includes("length")) return invalid();
        for (let index = 0; index < objectValue.length; index += 1) {
          const key = String(index);
          const descriptor = Object.getOwnPropertyDescriptor(objectValue, key);
          if (!descriptor || !("value" in descriptor)) return invalid();
          const descriptorValue = descriptor.value;
          visit(descriptorValue, depth + 1);
        }
        return;
      }

      const prototype = Object.getPrototypeOf(objectValue);
      if (prototype !== Object.prototype && prototype !== null) return invalid();
      const names = Object.getOwnPropertyNames(objectValue);
      if (names.length > OUTPUT_SCHEMA_MAX_NODES - nodes) return invalid();
      for (const key of names) {
        if (key.length > OUTPUT_SCHEMA_MAX_KEY_LENGTH
          || key === "__proto__" || key === "prototype" || key === "constructor") return invalid();
        const descriptor = Object.getOwnPropertyDescriptor(objectValue, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return invalid();
        const descriptorValue = descriptor.value;
        visit(descriptorValue, depth + 1);
      }
    } catch (error) {
      if (error instanceof Error && error.message === "Codex output schema is invalid") throw error;
      invalid();
    } finally {
      ancestors.delete(objectValue);
    }
  };

  visit(outputSchema, 1);
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(outputSchema);
  } catch {
    return invalid();
  }
  if (typeof encoded !== "string") return invalid();
  if (Buffer.byteLength(encoded, "utf8") > OUTPUT_SCHEMA_MAX_BYTES) invalid();
  return outputSchema;
}

export function normalizeDynamicToolHostContext(value: unknown): CodexDynamicToolHostContext | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("dynamic tool host context must be an object");
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "foregroundOwnerToolTurn")) {
    throw new Error("dynamic tool host context contains unknown fields");
  }
  const turn = input.foregroundOwnerToolTurn;
  if (turn === undefined) return undefined;
  if (!turn || typeof turn !== "object" || Array.isArray(turn)) {
    throw new Error("foreground owner tool turn is invalid");
  }
  const fields = turn as Record<string, unknown>;
  if (Object.keys(fields).some((key) =>
    key !== "messageId"
    && key !== "assistantId"
    && key !== "claimToken"
    && key !== "toolNames"
    && key !== "calendarAndHubTodo"
  )) {
    throw new Error("foreground owner tool turn contains unknown fields");
  }
  const valid = (candidate: unknown): candidate is string => typeof candidate === "string"
    && /^[A-Za-z0-9_.:-]{1,256}$/.test(candidate);
  if (!valid(fields.messageId) || !valid(fields.assistantId) || !valid(fields.claimToken)) {
    throw new Error("foreground owner tool turn identifiers are invalid");
  }
  const toolNames = fields.toolNames;
  if (
    toolNames !== undefined
    && (!Array.isArray(toolNames)
      || toolNames.length > 16
      || toolNames.some((name) => typeof name !== "string" || !/^[a-z][a-z0-9_]{0,95}$/.test(name))
      || new Set(toolNames).size !== toolNames.length)
  ) {
    throw new Error("foreground owner tool scope is invalid");
  }
  if (fields.calendarAndHubTodo !== undefined && fields.calendarAndHubTodo !== true) {
    throw new Error("foreground owner tool companion scope is invalid");
  }
  return Object.freeze({
    foregroundOwnerToolTurn: Object.freeze({
      messageId: fields.messageId,
      assistantId: fields.assistantId,
      claimToken: fields.claimToken,
      ...(toolNames ? { toolNames: Object.freeze([...toolNames]) } : {}),
      ...(fields.calendarAndHubTodo === true ? { calendarAndHubTodo: true as const } : {}),
    }),
  });
}

export type CodexTurnInput = {
  conversationId: string;
  userText: string;
  history: Array<{ role: string; text: string }>;
  /** May resolve while thread/start is in flight; no user bytes are sent until it is ready. */
  contextBlock: string | Promise<string>;
  /** Ephemeral, bounded inline image inputs. Never persist or log. */
  imageInputs?: CodexImageInput[] | Promise<CodexImageInput[]>;
  preamble: string;
  modelTier: string;
  reasoningEffort?: unknown;
  allowTools?: boolean;
  invocationContext?: ToolInvocationContext;
  toolHostContext?: CodexDynamicToolHostContext;
  outputSchema?: JsonObject;
  onDelta: (delta: string) => void;
  /** Cancels an admitted turn and interrupts the exact app-server turn id. */
  signal?: AbortSignal;
  /** Durable receipt written before turn/start may cross the protocol. */
  beforeTurn?: () => Promise<void>;
  onTurnRequestWritten?: () => void;
  onTurnAccepted?: () => Promise<void>;
  onTurnStarted?: () => void;
};

