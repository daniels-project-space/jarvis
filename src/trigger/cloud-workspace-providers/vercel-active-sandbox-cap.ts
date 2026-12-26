import { createHash, randomUUID } from "node:crypto";
import type { Sandbox as E2BSandbox } from "e2b";
import type { Client as Sandbox0Client, Sandbox as Sandbox0Sandbox } from "sandbox0";
import { CloudWorkspaceError, DEFAULT_WORKSPACE_LIMITS, assertWorkspaceIdentity, type CloudWorkspace, type CloudWorkspaceProviderName, type ExecRequest, type ExecResult, type WorkspaceLimits } from "../cloud-workspace";
import { CAPABILITIES, ProviderBase, safeWorkspacePath } from "./capabilities";
import type { ProviderPaths } from "./capabilities";

function outputLimit(value: string, maxBytes: number, provider: CloudWorkspaceProviderName): string {
  if (Buffer.byteLength(value) > maxBytes) {
    throw new CloudWorkspaceError(provider, "resource_limit", "sandbox command output exceeded its byte limit", "rejected");
  }
  return value;
}

export function shellQuote(value: string): string { return `'${value.replace(/'/g, `'"'"'`)}'`; }

export function fencedVercelPaths(workspace: CloudWorkspace): ProviderPaths {
  // The random provider name is never derived from caller-controlled source
  // content. Keeping controller artifacts under it prevents a valid source tar
  // from naming the control area while still keeping every path in-repository.
  if (!/^jarvis-[0-9a-f]{40}$/.test(workspace.providerWorkspaceId)) {
    throw new CloudWorkspaceError("vercel", "stale_attempt", "Vercel Sandbox attempt name is not an owned fenced identity", "deferred");
  }
  const root = workspace.root;
  const controlDir = `${root}/.jarvis-controller-${workspace.providerWorkspaceId}`;
  return {
    root,
    controlDir,
    archivePath: `${controlDir}/source-upload.tar`,
    sourcePath: `${controlDir}/source.tar`,
    checkpointPatchPath: `${controlDir}/checkpoint.patch`,
    replayStage: `${controlDir}/replay-stage`,
    replayPath: `${controlDir}/replay.tar`,
    patchPath: `${controlDir}/output.patch`,
  };
}

export class E2BCloudWorkspaceProvider extends ProviderBase {
  readonly name = "e2b" as const;
  readonly capabilities = CAPABILITIES.e2b;
  private readonly sandboxes = new Map<string, E2BSandbox>();

  constructor(private readonly apiKey: string) { super(); }

  async createWorkspace(input: { attemptKey: string; template: string; runtime: string; lockfileDigest: string; limits: WorkspaceLimits }) {
    if (!this.apiKey) throw new CloudWorkspaceError(this.name, "missing_configuration", "E2B_API_KEY is not configured");
    if (!this.capabilities.boundedResources) {
      throw new CloudWorkspaceError(this.name, "capability_unsupported", "E2B SDK 2.35.0 does not expose per-sandbox CPU/memory bounds", "blocked");
    }
    const { Sandbox } = await import("e2b");
    const sandbox = await Sandbox.create(input.template || "base", {
      apiKey: this.apiKey,
      secure: true,
      allowInternetAccess: false,
      envs: {},
      timeoutMs: Math.min(input.limits.ttlMs, 60 * 60_000),
      lifecycle: { onTimeout: { action: "pause", keepMemory: false }, autoResume: false },
      metadata: { owner: "jarvis", attempt: input.attemptKey.slice(0, 80), runtime: input.runtime.slice(0, 40), lockfile: input.lockfileDigest.slice(0, 64) },
    });
    const workspace: CloudWorkspace = {
      provider: this.name, providerWorkspaceId: sandbox.sandboxId,
      providerSessionId: `e2b-session-${randomUUID()}`, root: this.workspaceRoot, createdAt: Date.now(),
    };
    assertWorkspaceIdentity(workspace);
    this.sandboxes.set(workspace.providerWorkspaceId, sandbox);
    return workspace;
  }

  async exec(workspace: CloudWorkspace, request: ExecRequest): Promise<ExecResult> {
    const sandbox = await this.get(workspace);
    if (request.signal?.aborted) throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
    let stdout = "";
    let stderr = "";
    const startedAt = Date.now();
    const handle = await sandbox.commands.run(request.command, {
      background: true,
      cwd: request.cwd ?? workspace.root,
      envs: {},
      timeoutMs: request.timeoutMs,
      onStdout: (chunk) => { stdout = outputLimit(stdout + chunk, request.maxOutputBytes, this.name); },
      onStderr: (chunk) => { stderr = outputLimit(stderr + chunk, request.maxOutputBytes, this.name); },
    });
    const abort = () => { void handle.kill(); };
    request.signal?.addEventListener("abort", abort, { once: true });
    try {
      const result = await handle.wait().catch((error: unknown) => ({
        exitCode: typeof error === "object" && error && "exitCode" in error ? Number(error.exitCode) : -1,
        stdout, stderr,
      }));
      if (request.signal?.aborted) throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
      return { exitCode: result.exitCode, stdout, stderr, providerSessionId: workspace.providerSessionId, durationMs: Date.now() - startedAt };
    } finally { request.signal?.removeEventListener("abort", abort); }
  }

  async readFile(workspace: CloudWorkspace, path: string, maxBytes: number) {
    return this.readAbsolute(workspace, safeWorkspacePath(workspace, path), maxBytes);
  }
  protected async readAbsolute(workspace: CloudWorkspace, path: string, maxBytes: number) {
    const bytes = await (await this.get(workspace)).files.read(path, { format: "bytes" });
    if (bytes.byteLength > maxBytes) throw new CloudWorkspaceError(this.name, "resource_limit", "file exceeds read limit", "rejected");
    return bytes;
  }
  async writeFile(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number) {
    return this.writeAbsolute(workspace, safeWorkspacePath(workspace, path), data, maxBytes);
  }
  protected async writeAbsolute(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number) {
    if (data.byteLength > maxBytes) throw new CloudWorkspaceError(this.name, "resource_limit", "file exceeds write limit", "rejected");
    await (await this.get(workspace)).files.write(path, Uint8Array.from(data).buffer);
  }
  async listFiles(workspace: CloudWorkspace, path: string, maxEntries: number) {
    const entries = await (await this.get(workspace)).files.list(safeWorkspacePath(workspace, path));
    if (entries.length > maxEntries) throw new CloudWorkspaceError(this.name, "resource_limit", "file listing exceeds limit", "rejected");
    return entries.map((entry) => entry.name);
  }
  async terminate(workspace: CloudWorkspace) { await (await this.get(workspace)).kill(); this.sandboxes.delete(workspace.providerWorkspaceId); }
  private async get(workspace: CloudWorkspace): Promise<E2BSandbox> {
    assertWorkspaceIdentity(workspace);
    const cached = this.sandboxes.get(workspace.providerWorkspaceId);
    if (cached) return cached;
    const { Sandbox } = await import("e2b");
    const connected = await Sandbox.connect(workspace.providerWorkspaceId, { apiKey: this.apiKey, timeoutMs: DEFAULT_WORKSPACE_LIMITS.ttlMs });
    this.sandboxes.set(workspace.providerWorkspaceId, connected);
    return connected;
  }
}

export class Sandbox0CloudWorkspaceProvider extends ProviderBase {
  readonly name = "sandbox0" as const;
  readonly capabilities = CAPABILITIES.sandbox0;
  private client?: Sandbox0Client;
  private readonly sandboxes = new Map<string, Sandbox0Sandbox>();
  constructor(private readonly token: string, private readonly baseUrl?: string) { super(); }

  async createWorkspace(input: { attemptKey: string; template: string; runtime: string; lockfileDigest: string; limits: WorkspaceLimits }) {
    if (!this.token) throw new CloudWorkspaceError(this.name, "missing_configuration", "SANDBOX0_TOKEN is not configured");
    const sandbox = await (await this.getClient()).sandboxes.claim(input.template, {
      config: {
        envVars: {}, resources: { memory: `${input.limits.memoryMb}Mi` },
        ttl: Math.max(60, Math.floor(input.limits.ttlMs / 1000)),
        hardTtl: Math.max(120, Math.floor(input.limits.ttlMs / 1000) + 300),
        network: { mode: "block-all", credentialBindings: [] }, autoResume: false, services: [],
      },
    });
    const workspace = { provider: this.name, providerWorkspaceId: sandbox.id, providerSessionId: `sandbox0-context-${randomUUID()}`, root: this.workspaceRoot, createdAt: Date.now() } satisfies CloudWorkspace;
    assertWorkspaceIdentity(workspace);
    this.sandboxes.set(sandbox.id, sandbox);
    return workspace;
  }
  async exec(workspace: CloudWorkspace, request: ExecRequest): Promise<ExecResult> {
    const sandbox = await this.get(workspace);
    if (request.signal?.aborted) throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
    const startedAt = Date.now();
    const stream = await sandbox.cmdStream(request.command, {
      cwd: request.cwd ?? workspace.root, envVars: {}, wait: false,
      idleTimeoutSec: Math.max(1, Math.ceil(request.timeoutMs / 1000)), ttlSec: Math.max(1, Math.ceil(request.timeoutMs / 1000)),
    });
    let stdout = "";
    let stderr = "";
    const abort = () => stream.sendSignal("SIGKILL");
    request.signal?.addEventListener("abort", abort, { once: true });
    try {
      for await (const chunk of stream.outputs()) {
        if (chunk.source === "stderr") stderr = outputLimit(stderr + chunk.data, request.maxOutputBytes, this.name);
        else stdout = outputLimit(stdout + chunk.data, request.maxOutputBytes, this.name);
      }
      const done = await stream.wait();
      if (request.signal?.aborted) throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
      return { exitCode: done.exitCode ?? -1, stdout, stderr, providerSessionId: workspace.providerSessionId, durationMs: Date.now() - startedAt };
    } finally { request.signal?.removeEventListener("abort", abort); stream.close(); }
  }
  async readFile(workspace: CloudWorkspace, path: string, maxBytes: number) { return this.readAbsolute(workspace, safeWorkspacePath(workspace, path), maxBytes); }
  protected async readAbsolute(workspace: CloudWorkspace, path: string, maxBytes: number) { const bytes = await (await this.get(workspace)).readFile(path); if (bytes.byteLength > maxBytes) throw new CloudWorkspaceError(this.name, "resource_limit", "file exceeds read limit", "rejected"); return bytes; }
  async writeFile(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number) { return this.writeAbsolute(workspace, safeWorkspacePath(workspace, path), data, maxBytes); }
  protected async writeAbsolute(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number) { if (data.byteLength > maxBytes) throw new CloudWorkspaceError(this.name, "resource_limit", "file exceeds write limit", "rejected"); await (await this.get(workspace)).writeFile(path, data); }
  async listFiles(workspace: CloudWorkspace, path: string, maxEntries: number) { const entries = await (await this.get(workspace)).listFiles(safeWorkspacePath(workspace, path)); if (entries.length > maxEntries) throw new CloudWorkspaceError(this.name, "resource_limit", "file listing exceeds limit", "rejected"); if (entries.some((entry) => entry.isLink)) throw new CloudWorkspaceError(this.name, "unsafe_archive", "symlink encountered during bounded listing", "rejected"); return entries.map((entry) => String(entry.path ?? entry.name ?? "")); }
  async terminate(workspace: CloudWorkspace) { await (await this.getClient()).sandboxes.delete(workspace.providerWorkspaceId); this.sandboxes.delete(workspace.providerWorkspaceId); }
  private async getClient() { if (!this.client) { const { Client } = await import("sandbox0"); this.client = new Client({ token: this.token, baseUrl: this.baseUrl }); } return this.client; }
  private async get(workspace: CloudWorkspace) { assertWorkspaceIdentity(workspace); const cached = this.sandboxes.get(workspace.providerWorkspaceId); if (cached) return cached; const sandbox = (await this.getClient()).sandbox(workspace.providerWorkspaceId); this.sandboxes.set(workspace.providerWorkspaceId, sandbox); return sandbox; }
}

export const VERCEL_SAFE_TTL_MS = 44 * 60_000;

export const VERCEL_NPM_POLICY = Object.freeze({ allow: ["registry.npmjs.org"] });

/** Jarvis may use at most four of the Hobby account's ten concurrent sessions. */
export const VERCEL_ACTIVE_SANDBOX_CAP = 4;

export const VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE = Object.freeze({
  runtime: "node22",
  vcpus: 2,
  memoryMb: 4_096,
  networkPolicy: "deny-all",
  persistent: false,
  portCount: 0,
  ttlMs: VERCEL_SAFE_TTL_MS,
});

export const VERCEL_MAX_LIST_ENTRIES = 10_000;

export const VERCEL_NAME_PREFIX = "jarvis";

export const VERCEL_HISTORY_PAGE_LIMIT = 50;

export const VERCEL_HISTORY_PAGE_CEILING = 8;

export const VERCEL_HISTORY_TOTAL_CEILING = VERCEL_HISTORY_PAGE_LIMIT * VERCEL_HISTORY_PAGE_CEILING;

export const VERCEL_LIST_DEADLINE_MS = 30_000;

export const VERCEL_CREATE_DEADLINE_MS = 60_000;

export const VERCEL_CONTROL_DEADLINE_MS = 30_000;

// Cold Vercel Sessions can take longer than a short shell probe to complete
// their exact-session observation. This remains far below the attempt TTL.
export const VERCEL_GUARD_COMMAND_TIMEOUT_MS = 60_000;

export type VercelControlDeadlines = Readonly<{
  listMs: number;
  createMs: number;
  controlMs: number;
}>;

export function vercelWorkspaceName(attemptKey: string): string {
  // The exact immutable work attempt owns one provider name. A timed-out
  // create can therefore be reconciled without allocating a competitor.
  return `${VERCEL_NAME_PREFIX}-${createHash("sha256").update(attemptKey).digest("hex").slice(0, 40)}`;
}

export type VercelTeamBilling = Readonly<{ plan?: unknown; status?: unknown }>;

export function isVercelProSpendApproved(value: string | undefined): boolean {
  return value === "true";
}

