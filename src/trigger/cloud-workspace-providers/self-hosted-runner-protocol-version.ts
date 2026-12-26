import { CloudWorkspaceError } from "../cloud-workspace";

/**
 * Versioned, vendored protocol for a Daniel-controlled runner. It deliberately
 * has no discovery path: the caller must name an HTTPS endpoint and present a
 * high-entropy bearer before this adapter can make a single network request.
 * The server contract lives in docs/self-hosted-runner.md.
 */
export const SELF_HOSTED_RUNNER_PROTOCOL_VERSION = "1.0.0";

export const SELF_HOSTED_RUNNER_TOKEN = /^[A-Za-z0-9_-]{32,256}$/;

const SELF_HOSTED_RUNNER_ID = /^[A-Za-z0-9._:-]{1,240}$/;

export const SELF_HOSTED_RUNNER_CONTROL_TIMEOUT_MS = 20_000;

export const SELF_HOSTED_RUNNER_MAX_JSON_BYTES = 2 * 1024 * 1024;

export type SelfHostedRunnerFetch = typeof fetch;

export function selfHostedRunnerRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CloudWorkspaceError("selfhost", "invalid_configuration", message, "blocked");
  }
  return value as Record<string, unknown>;
}

export function selfHostedRunnerId(value: unknown, label: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!SELF_HOSTED_RUNNER_ID.test(normalized)) {
    throw new CloudWorkspaceError("selfhost", "invalid_configuration", `self-hosted runner ${label} is malformed`, "blocked");
  }
  return normalized;
}

export function selfHostedRunnerNumber(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new CloudWorkspaceError("selfhost", "invalid_configuration", `self-hosted runner ${label} is malformed`, "blocked");
  }
  return Number(value);
}

export function selfHostedRunnerEndpoint(raw: string): URL {
  let endpoint: URL;
  try { endpoint = new URL(raw); }
  catch { throw new CloudWorkspaceError("selfhost", "missing_configuration", "JARVIS_SELF_HOST_RUNNER_URL must be an HTTPS URL", "blocked"); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new CloudWorkspaceError("selfhost", "missing_configuration", "JARVIS_SELF_HOST_RUNNER_URL must be a credential-free HTTPS URL", "blocked");
  }
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/`;
  return endpoint;
}

