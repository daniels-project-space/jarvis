import { posix as pathPosix } from "node:path";
import { CloudWorkspaceError, DEFAULT_WORKSPACE_LIMITS, validateRelativePath, type CloudWorkspace } from "../cloud-workspace";
import { VERCEL_SAFE_TTL_MS, shellQuote } from "./vercel-active-sandbox-cap";
import type { VercelTeamBilling } from "./vercel-active-sandbox-cap";
import { safeWorkspacePath } from "./capabilities";

/**
 * Proves that the configured Vercel team is active and that paid usage has
 * been deliberately approved. Hobby has no paid overage; Pro remains blocked
 * unless the deployment carries an explicit production approval.
 */
export async function assertVercelPlanAuthorized(
  token: string,
  teamId: string,
  proSpendApproved: boolean,
  signal?: AbortSignal,
): Promise<Readonly<{ teamId: string; plan: "hobby" | "pro"; status: "active" }>> {
  let response: Response;
  try {
    response = await fetch(`https://api.vercel.com/v2/teams/${encodeURIComponent(teamId)}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal,
    });
  } catch {
    throw new CloudWorkspaceError("vercel", "provider_unavailable", "Vercel plan observation failed", "deferred");
  }
  if (!response.ok) {
    throw new CloudWorkspaceError("vercel", "provider_unavailable", "Vercel plan observation was unavailable", "deferred");
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new CloudWorkspaceError("vercel", "provider_unavailable", "Vercel plan response was malformed", "deferred");
  }
  const team = body && typeof body === "object" && !Array.isArray(body)
    ? body as { id?: unknown; billing?: VercelTeamBilling }
    : undefined;
  if (team?.id !== teamId) {
    throw new CloudWorkspaceError("vercel", "invalid_configuration", "Vercel plan observation did not match the configured team", "blocked");
  }
  if (team.billing?.status !== "active" || (team.billing.plan !== "hobby" && team.billing.plan !== "pro")) {
    throw new CloudWorkspaceError(
      "vercel",
      "invalid_configuration",
      "Vercel cloud work requires an active Hobby or Pro plan",
      "blocked",
    );
  }
  if (team.billing.plan === "pro" && !proSpendApproved) {
    throw new CloudWorkspaceError(
      "vercel",
      "invalid_configuration",
      "Vercel Pro sandbox usage requires JARVIS_VERCEL_PRO_SPEND_APPROVED=true",
      "blocked",
    );
  }
  return { teamId, plan: team.billing.plan, status: "active" };
}

export function vercelCwd(workspace: CloudWorkspace, cwd: string | undefined): string {
  const value = pathPosix.normalize(cwd ?? workspace.root);
  if (value !== workspace.root && !value.startsWith(`${workspace.root}/`)) {
    throw new CloudWorkspaceError("vercel", "unsafe_archive", "command cwd escapes the workspace root", "rejected");
  }
  return value;
}

export function vercelAbsolutePath(workspace: CloudWorkspace, value: string): string {
  const absolute = value.startsWith("/") ? value : safeWorkspacePath(workspace, value);
  const normalized = pathPosix.normalize(absolute);
  if (normalized === workspace.root || normalized.startsWith(`${workspace.root}/`)) return normalized;
  throw new CloudWorkspaceError("vercel", "unsafe_archive", "sandbox path escapes the workspace root", "rejected");
}

export function decodeOutput(value: Buffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(value); }
  catch { throw new CloudWorkspaceError("vercel", "unsafe_patch", "sandbox emitted invalid UTF-8 output", "rejected"); }
}

/** The command log transport is text, while POSIX names are bytes.  Keep the
 * on-sandbox frame as canonical standard base64 and validate every property
 * before converting an individual name to text. */
export function decodeVercelListing(value: Buffer, maxEntries: number): string[] {
  const encoded = decodeOutput(value);
  if (encoded === "") return [];
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new CloudWorkspaceError("vercel", "unsafe_archive", "sandbox listing encoding is malformed or non-canonical", "rejected");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded || bytes.length === 0 || bytes[bytes.length - 1] !== 0) {
    throw new CloudWorkspaceError("vercel", "unsafe_archive", "sandbox listing frame is malformed or unterminated", "rejected");
  }
  const names: string[] = [];
  let start = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) continue;
    // A NUL is a frame delimiter, never data. Empty fields cover an initial,
    // repeated, or otherwise fabricated terminal delimiter.
    if (index === start) throw new CloudWorkspaceError("vercel", "unsafe_archive", "sandbox listing contains an empty NUL field", "rejected");
    const name = decodeOutput(bytes.subarray(start, index));
    if (validateRelativePath(name, "vercel") !== name) {
      throw new CloudWorkspaceError("vercel", "unsafe_archive", "sandbox listing contains an unsafe entry", "rejected");
    }
    names.push(name);
    if (names.length > maxEntries) throw new CloudWorkspaceError("vercel", "resource_limit", "sandbox listing exceeds limit", "rejected");
    start = index + 1;
  }
  // The terminal NUL must be the sole trailing delimiter; the loop ends with
  // start exactly at the byte length only for a complete canonical frame.
  if (start !== bytes.length) throw new CloudWorkspaceError("vercel", "unsafe_archive", "sandbox listing frame is unterminated", "rejected");
  return names;
}

/**
 * The Sandbox command transport turns stdout into text, but POSIX directory
 * names are bytes.  This is deliberately one Node process rather than a shell
 * sequence: it completes every observation and lstat before it writes the
 * base64 frame, so a later encoder can never hide an earlier safety failure.
 */
const VERCEL_LISTING_PROGRAM = String.raw`
"use strict";
const fs = require("node:fs");
const base = process.argv[1];
const maxEntries = Number(process.argv[2]);
const failure = (exitCode) => { const error = new Error("listing rejected"); error.exitCode = exitCode; throw error; };
try {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 0) failure(1);
  const resolvedBase = fs.realpathSync.native(base);
  const baseStat = fs.lstatSync(base);
  if (resolvedBase !== base || baseStat.isSymbolicLink() || !baseStat.isDirectory()) failure(43);
  const names = fs.readdirSync(base, { encoding: "buffer" });
  if (names.length > maxEntries) failure(42);
  const baseBytes = Buffer.from(resolvedBase);
  for (const name of names) {
    if (!Buffer.isBuffer(name) || name.length === 0 || name.includes(0) || name.includes(47)) failure(1);
    const child = Buffer.concat([baseBytes, Buffer.from("/"), name]);
    if (fs.lstatSync(child).isSymbolicLink()) failure(43);
  }
  const frame = names.length === 0 ? Buffer.alloc(0) : Buffer.concat(names.flatMap((name) => [name, Buffer.from([0])]));
  process.stdout.write(frame.toString("base64"));
} catch (error) {
  process.exitCode = error && (error.exitCode === 42 || error.exitCode === 43) ? error.exitCode : 1;
}
`;

/** Exported so the behavioral test runs the exact command transported to a
 * Sandbox, rather than a synthetic exit-code hook. */
export function buildVercelListingCommand(base: string, maxEntries: number): string {
  return `node -e ${shellQuote(VERCEL_LISTING_PROGRAM)} -- ${shellQuote(base)} ${maxEntries}`;
}

export function boundedUtf8Prefix(value: string, maxBytes: number): Buffer {
  if (maxBytes <= 0) return Buffer.alloc(0);
  if (Buffer.byteLength(value) <= maxBytes) return Buffer.from(value);
  // Do not copy a provider-controlled giant log chunk just to truncate it.
  // Advance over complete Unicode code points so the retained bytes are valid
  // UTF-8 and at most the caller's cumulative byte budget.
  let chars = 0;
  let bytes = 0;
  for (const codePoint of value) {
    const next = Buffer.byteLength(codePoint);
    if (bytes + next > maxBytes) break;
    bytes += next;
    chars += codePoint.length;
  }
  return Buffer.from(value.slice(0, chars));
}

export function assertVercelCommandBounds(timeoutMs: number, maxOutputBytes: number): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > VERCEL_SAFE_TTL_MS) {
    throw new CloudWorkspaceError("vercel", "resource_limit", "command timeout is outside the bounded Vercel attempt lifetime", "rejected");
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0 || maxOutputBytes > DEFAULT_WORKSPACE_LIMITS.maxOutputBytes) {
    throw new CloudWorkspaceError("vercel", "resource_limit", "command output limit is outside the controller byte bound", "rejected");
  }
}

/** Vercel returns this explicit code when a racing kill reaches an already-terminal command. */
export function vercelCommandAlreadyTerminal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const payload = (error as { json?: unknown }).json;
  if (!payload || typeof payload !== "object") return false;
  const detail = (payload as { error?: unknown }).error;
  return Boolean(detail && typeof detail === "object" && (detail as { code?: unknown }).code === "command_not_found_or_exited");
}

export function assertVercelFileBound(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > DEFAULT_WORKSPACE_LIMITS.maxFileBytes) {
    throw new CloudWorkspaceError("vercel", "resource_limit", "file byte limit is outside the controller bound", "rejected");
  }
}

/** Controller-owned source, checkpoint, and patch artifacts are separately
 * bounded by the archive limit. Public tool reads never use this path. */
export function assertVercelArtifactBound(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > DEFAULT_WORKSPACE_LIMITS.maxArchiveBytes) {
    throw new CloudWorkspaceError("vercel", "resource_limit", "artifact byte limit is outside the controller archive bound", "rejected");
  }
}

export function assertVercelWriteBound(maxBytes: number): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > DEFAULT_WORKSPACE_LIMITS.maxArchiveBytes) {
    throw new CloudWorkspaceError("vercel", "resource_limit", "write byte limit is outside the controller archive bound", "rejected");
  }
}

export function packageLockUsesOnlyNpmRegistry(bytes: Uint8Array): boolean {
  let lock: unknown;
  try { lock = JSON.parse(new TextDecoder().decode(bytes)); } catch { return false; }
  const urls: string[] = [];
  const collect = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(collect); return; }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === "resolved" && typeof item === "string") urls.push(item);
      else collect(item);
    }
  };
  collect(lock);
  return urls.every((url) => {
    try {
      const parsed = new URL(url);
      // `origin` normalizes an explicit default port. Keep the authority
      // check deliberately narrow nonetheless: npm ci must not gain egress
      // to a look-alike host, a credential-bearing URL, or a non-HTTPS URL.
      return parsed.protocol === "https:" && parsed.hostname === "registry.npmjs.org"
        && (parsed.port === "" || parsed.port === "443") && !parsed.username && !parsed.password;
    } catch { return false; }
  });
}

