import { resolve } from "node:path";
import { hasExactKeys, isJsonRecord } from "../../lib/bounded-json";
import type { ToolInvocationContext } from "../../lib/tool-invocation-context";
import type { JsonObject } from "./json-object";

export type PendingRequest = {
  method: string;
  written: boolean;
  resolve: (value: JsonObject) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  abortCleanup?: () => void;
};

export type CodexForegroundOwnerToolTurn = Readonly<{
  messageId: string;
  assistantId: string;
  claimToken: string;
  // Immutable, admission-derived owner scope. This host-only context never
  // crosses the app-server protocol or becomes model-visible tool input.
  toolNames?: readonly string[];
  calendarAndHubTodo?: true;
}>;

// Host-only authority is intentionally distinct from ToolInvocationContext.
// The latter is validated and carried as user-message provenance; this one is
// never serialized into the Codex app-server protocol or model-visible tool
// arguments.
export type CodexDynamicToolHostContext = Readonly<{
  foregroundOwnerToolTurn?: CodexForegroundOwnerToolTurn;
}>;

export type ActiveTurn = {
  turnId: string;
  threadId: string;
  conversationId: string;
  invocationContext?: ToolInvocationContext;
  toolHostContext?: CodexDynamicToolHostContext;
  toolAbortController: AbortController;
  toolCallCount: number;
  toolOutputBytes: number;
  inFlightTools: Set<string>;
  text: string;
  deltaCount: number;
  itemId?: string;
  onDelta: (delta: string) => void;
  resolve: (result: CodexTurnResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  abortCleanup?: () => void;
};

export type CodexTurnResult = { finalText: string; threadId: string; code: number; stderr: string };

export type CodexDynamicToolSpec = {
  type: "function";
  name: string;
  description: string;
  inputSchema: JsonObject;
};

export type CodexDynamicToolCall = {
  threadId: string;
  turnId: string;
  callId: string;
  invocationContext?: ToolInvocationContext;
  toolHostContext?: CodexDynamicToolHostContext;
  /** Aborts when the exact admitted turn is cancelled or retired. */
  signal?: AbortSignal;
  namespace: string | null;
  tool: string;
  arguments: unknown;
};

export type CodexDynamicToolResult = {
  contentItems: Array<{ type: "inputText"; text: string } | { type: "inputImage"; imageUrl: string }>;
  success: boolean;
};

export type CodexPermissionProfileOptions = {
  id: string;
  config: JsonObject;
  environments: [];
  runtimeWorkspaceRoots: string[];
  expected: {
    activePermissionProfileId: string;
    sandbox: { type: "readOnly"; networkAccess: false };
  };
};

export type CodexAppServerOptions = {
  dynamicTools?: CodexDynamicToolSpec[];
  onDynamicToolCall?: (call: CodexDynamicToolCall) => Promise<CodexDynamicToolResult>;
  controllerCwd?: string;
  threadSandbox?: "danger-full-access" | "read-only" | "workspace-write";
  permissionProfile?: CodexPermissionProfileOptions;
  developerInstructions?: string;
  ephemeral?: boolean;
  onAuthConsumed?: () => void;
  dynamicToolsOnly?: boolean;
  protocolLimits?: Partial<CodexAppServerProtocolLimits>;
};

export const APP_SERVER_MAX_LINE_BYTES = 2 * 1_024 * 1_024;

export const APP_SERVER_STDERR_MAX_BYTES = 1_200;

export type CodexAppServerProtocolLimits = {
  stdoutBytes: number;
  stderrBytes: number;
  messages: number;
  pendingRequests: number;
  threads: number;
  activeTurns: number;
  assistantBytesPerTurn: number;
  deltasPerTurn: number;
  toolCalls: number;
  inFlightTools: number;
  toolOutputBytes: number;
};

export const CODEX_APP_SERVER_PROTOCOL_LIMITS: Readonly<CodexAppServerProtocolLimits> = Object.freeze({
  stdoutBytes: 64 * 1_024 * 1_024,
  stderrBytes: 4 * 1_024 * 1_024,
  messages: 200_000,
  pendingRequests: 32,
  threads: 256,
  activeTurns: 4,
  assistantBytesPerTurn: 2 * 1_024 * 1_024,
  deltasPerTurn: 16_384,
  toolCalls: 2_048,
  inFlightTools: 32,
  toolOutputBytes: 16 * 1_024 * 1_024,
});

/**
 * Process-lifetime ceilings remain deliberately non-configurable. Per-turn
 * limits reset with each ActiveTurn; these larger bounds still stop a hostile
 * or corrupted warm app-server from consuming resources indefinitely.
 */
export const CODEX_APP_SERVER_GLOBAL_DYNAMIC_TOOL_LIMITS = Object.freeze({
  toolCalls: CODEX_APP_SERVER_PROTOCOL_LIMITS.messages,
  inFlightTools: CODEX_APP_SERVER_PROTOCOL_LIMITS.activeTurns
    * CODEX_APP_SERVER_PROTOCOL_LIMITS.inFlightTools,
  toolOutputBytes: CODEX_APP_SERVER_PROTOCOL_LIMITS.stdoutBytes,
});

const CHATGPT_PLAN_TYPES = new Set([
  "free", "go", "plus", "pro", "prolite", "team",
  "self_serve_business_usage_based", "business",
  "enterprise_cbp_usage_based", "enterprise", "edu", "unknown",
]);

export const OUTPUT_SCHEMA_MAX_BYTES = 32 * 1_024;

export const OUTPUT_SCHEMA_MAX_DEPTH = 16;

export const OUTPUT_SCHEMA_MAX_NODES = 512;

export const OUTPUT_SCHEMA_MAX_KEY_LENGTH = 256;

export class CodexRequestRejectedError extends Error {
  readonly code = "codex_request_rejected";
  readonly provenPreStartRejection = true;
  constructor(readonly method: string, detail: string) {
    super(`${method} rejected${detail ? `: ${detail}` : ""}`);
    this.name = "CodexRequestRejectedError";
  }
}

export class CodexRequestOutcomeUnknownError extends Error {
  readonly code = "codex_request_outcome_unknown";
  readonly replaySafe = false;
  constructor(readonly method: string) {
    super(`${method} outcome is unknown after protocol write`);
    this.name = "CodexRequestOutcomeUnknownError";
  }
}

export function verifyCodexInitializeResult(value: unknown, expectedCodexHome: string): void {
  if (!isJsonRecord(value)
    || !hasExactKeys(value, ["codexHome", "platformFamily", "platformOs", "userAgent"])
    || typeof value.codexHome !== "string" || resolve(value.codexHome) !== resolve(expectedCodexHome)
    || value.platformFamily !== "unix" || value.platformOs !== "linux"
    || typeof value.userAgent !== "string" || value.userAgent.length > 512
    || !/0\.144\.5(?:\D|$)/.test(value.userAgent)) {
    throw new Error("Codex app-server initialize attestation failed");
  }
}

export function verifyCodexAccountReadResult(value: unknown): void {
  if (!isJsonRecord(value)
    || !hasExactKeys(value, ["account", "requiresOpenaiAuth"])
    || value.requiresOpenaiAuth !== true || !isJsonRecord(value.account)
    || !hasExactKeys(value.account, ["type", "email", "planType"])
    || value.account.type !== "chatgpt"
    || !(value.account.email === null
      || (typeof value.account.email === "string" && value.account.email.length <= 320))
    || typeof value.account.planType !== "string" || !CHATGPT_PLAN_TYPES.has(value.account.planType)) {
    throw new Error("Codex app-server ChatGPT account attestation failed");
  }
}

export function validProtocolError(value: unknown): boolean {
  return isJsonRecord(value)
    && hasExactKeys(value, ["code", "message"], ["data"])
    && Number.isSafeInteger(value.code)
    && typeof value.message === "string"
    && value.message.length <= 1_024;
}

export function boundedProtocolLimits(
  overrides: Partial<CodexAppServerProtocolLimits> | undefined,
): CodexAppServerProtocolLimits {
  const limits = { ...CODEX_APP_SERVER_PROTOCOL_LIMITS };
  if (!overrides) return limits;
  for (const key of Object.keys(limits) as Array<keyof CodexAppServerProtocolLimits>) {
    const requested = overrides[key];
    if (requested === undefined) continue;
    if (!Number.isSafeInteger(requested) || requested < 1) throw new Error(`invalid Codex ${key} limit`);
    limits[key] = Math.min(limits[key], requested);
  }
  return limits;
}

export async function boundedCallback(
  callback: (() => Promise<void>) | undefined,
  timeoutMs = 10_000,
): Promise<void> {
  if (!callback) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      callback(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Codex durable callback deadline exceeded")), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function validDynamicToolResult(value: unknown): value is CodexDynamicToolResult {
  if (!isJsonRecord(value)
    || !hasExactKeys(value, ["contentItems", "success"])
    || typeof value.success !== "boolean"
    || !Array.isArray(value.contentItems)
    || value.contentItems.length > 32) return false;
  return value.contentItems.every((item) => {
    if (!isJsonRecord(item) || typeof item.type !== "string") return false;
    if (item.type === "inputText") {
      return hasExactKeys(item, ["type", "text"])
        && typeof item.text === "string"
        && Buffer.byteLength(item.text, "utf8") <= 256 * 1_024;
    }
    if (item.type === "inputImage") {
      return hasExactKeys(item, ["type", "imageUrl"])
        && typeof item.imageUrl === "string"
        && Buffer.byteLength(item.imageUrl, "utf8") <= 512 * 1_024;
    }
    return false;
  });
}

export class CodexPermissionAttestationError extends Error {
  readonly code = "permission_attestation_failed";
  readonly disposition = "blocked";

  constructor(message: string) {
    super(message);
    this.name = "CodexPermissionAttestationError";
  }
}

