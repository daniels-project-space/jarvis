import { createHash } from "node:crypto";
import type { Command as VercelCommand, Sandbox as VercelSandbox, Session as VercelSession } from "@vercel/sandbox";
import { runWithDeadline } from "../../lib/bounded-json";
import { CloudWorkspaceError, DEFAULT_WORKSPACE_LIMITS, assertWorkspaceIdentity, type CloudWorkspace, type CloudWorkspaceProvider, type CredentiallessArchive, type ExecRequest, type ExecResult } from "../cloud-workspace";
import { CAPABILITIES, ProviderBase, safeWorkspacePath } from "./capabilities";
import type { ProviderPaths } from "./capabilities";
import { VERCEL_ACTIVE_SANDBOX_CAP, VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE, VERCEL_CONTROL_DEADLINE_MS, VERCEL_CREATE_DEADLINE_MS, VERCEL_GUARD_COMMAND_TIMEOUT_MS, VERCEL_HISTORY_PAGE_CEILING, VERCEL_HISTORY_PAGE_LIMIT, VERCEL_HISTORY_TOTAL_CEILING, VERCEL_LIST_DEADLINE_MS, VERCEL_MAX_LIST_ENTRIES, VERCEL_NAME_PREFIX, VERCEL_NPM_POLICY, fencedVercelPaths, shellQuote, vercelWorkspaceName } from "./vercel-active-sandbox-cap";
import type { VercelControlDeadlines } from "./vercel-active-sandbox-cap";
import { assertVercelArtifactBound, assertVercelCommandBounds, assertVercelFileBound, assertVercelPlanAuthorized, assertVercelWriteBound, boundedUtf8Prefix, buildVercelListingCommand, decodeOutput, decodeVercelListing, packageLockUsesOnlyNpmRegistry, vercelAbsolutePath, vercelCommandAlreadyTerminal, vercelCwd } from "./assert-vercel-plan-authorized";

/**
 * Vercel Sandbox adapter. Credentials are passed only to SDK control-plane
 * calls; neither Sandbox nor command environments receive them.
 */
export class VercelCloudWorkspaceProvider extends ProviderBase {
  readonly name = "vercel" as const;
  readonly capabilities = CAPABILITIES.vercel;
  protected override workspaceRoot = "/vercel/sandbox/repository";

  constructor(
    private readonly token: string,
    private readonly teamId: string,
    private readonly projectId: string,
    private readonly deadlines: VercelControlDeadlines = {
      listMs: VERCEL_LIST_DEADLINE_MS,
      createMs: VERCEL_CREATE_DEADLINE_MS,
      controlMs: VERCEL_CONTROL_DEADLINE_MS,
    },
    private readonly proSpendApproved = false,
  ) {
    super();
    if (Object.values(deadlines).some((value) => !Number.isSafeInteger(value) || value < 1 || value > 10 * 60_000)) {
      throw new CloudWorkspaceError("vercel", "invalid_configuration", "Vercel Sandbox control-plane deadlines are invalid", "blocked");
    }
  }

  protected override pathsFor(workspace: CloudWorkspace) { return fencedVercelPaths(workspace); }
  protected override resetForReplay(paths: ProviderPaths): string[] {
    // Do not remove the replay artifact/control directory which is deliberately
    // below the fenced repository root. Only its siblings are source content.
    return [
      `find -P -- ${shellQuote(paths.root)} -mindepth 1 -maxdepth 1 ! -path ${shellQuote(paths.controlDir)} -exec rm -rf -- {} +`,
      `rm -rf -- ${shellQuote(paths.replayStage)}`,
      `mkdir -p -- ${shellQuote(paths.root)} ${shellQuote(paths.replayStage)}`,
    ];
  }
  protected override async prepareWorkspace(workspace: CloudWorkspace): Promise<void> {
    let observed = await this.observeFreshSession(workspace);
    const paths = this.pathsFor(workspace);
    // These are direct session calls: neither can resume a stopped Sandbox.
    // The root is established before it becomes a command cwd, and every
    // subsequent data-plane path is realpath/lstat checked below it.
    await this.controlCall(
      "workspace root creation",
      (signal) => observed.session.mkDir(workspace.root, { signal }),
    );
    observed = await this.observeFreshSession(workspace);
    observed = await this.assertNoSymlink(workspace, observed.sandbox, observed.session, workspace.root, false);
    const result = await this.runSessionCommand(workspace, observed.sandbox, observed.session, {
      command: `mkdir -- ${shellQuote(paths.controlDir)} && [ "$(realpath -e -- ${shellQuote(paths.controlDir)})" = ${shellQuote(paths.controlDir)} ] && [ ! -L ${shellQuote(paths.controlDir)} ]`,
      cwd: workspace.root, timeoutMs: VERCEL_GUARD_COMMAND_TIMEOUT_MS, maxOutputBytes: 4_000,
    });
    if (result.exitCode !== 0) throw new CloudWorkspaceError(this.name, "unsafe_archive", "could not establish a fenced sandbox control directory", "rejected");
    await this.observeFreshSession(workspace);
  }

  private credentials() { return { token: this.token, teamId: this.teamId, projectId: this.projectId }; }

  private providerFailure(operation: string, error: unknown): CloudWorkspaceError {
    if (error instanceof CloudWorkspaceError) return error;
    const message = String((error as Error | undefined)?.message ?? error);
    if (/(?:not[_ -]?found|404|already deleted)/i.test(message)) {
      return new CloudWorkspaceError(this.name, "stale_attempt", "Vercel Sandbox named attempt is absent", "deferred");
    }
    const timedOut = /operation deadline exceeded|aborterror|aborted/i.test(message);
    return new CloudWorkspaceError(
      this.name,
      timedOut ? "timeout" : "provider_unavailable",
      `Vercel Sandbox ${operation} ${timedOut ? "exceeded its controller deadline" : "failed"}`,
      "deferred",
    );
  }

  private async controlCall<T>(
    operation: string,
    call: (signal: AbortSignal) => Promise<T>,
    timeoutMs = this.deadlines.controlMs,
  ): Promise<T> {
    try {
      return await runWithDeadline(timeoutMs, call);
    } catch (error) {
      throw this.providerFailure(operation, error);
    }
  }

  private async cleanupExactName(
    Sandbox: typeof import("@vercel/sandbox").Sandbox,
    name: string,
  ): Promise<boolean> {
    let sandbox: VercelSandbox;
    try {
      sandbox = await this.controlCall(
        "uncertain-create observation",
        (signal) => Sandbox.get({ ...this.credentials(), name, resume: false, signal }),
      );
    } catch (error) {
      if (this.absent(error)) return false;
      throw new CloudWorkspaceError(this.name, "cleanup_blocked", "could not reconcile the exact timed-out sandbox name", "blocked");
    }
    try {
      await this.controlCall("uncertain-create cleanup", (signal) => sandbox.delete({ signal }));
      return true;
    } catch {
      throw new CloudWorkspaceError(this.name, "cleanup_blocked", "could not delete the exact timed-out sandbox attempt", "blocked");
    }
  }

  private workspaceFromSandbox(sandbox: VercelSandbox): CloudWorkspace {
    const session = sandbox.currentSession();
    if (session.status !== "running" || sandbox.routes.length || sandbox.runtime !== "node22" || sandbox.vcpus !== 2 || sandbox.memory !== 4096
      || sandbox.networkPolicy !== "deny-all" || session.networkPolicy !== "deny-all") {
      throw new CloudWorkspaceError(this.name, "provider_unavailable", "Vercel Sandbox creation did not preserve private bounded deny-all configuration", "blocked");
    }
    const workspace = {
      provider: this.name,
      providerWorkspaceId: sandbox.name,
      providerSessionId: session.sessionId,
      root: this.workspaceRoot,
      createdAt: Date.now(),
    } satisfies CloudWorkspace;
    assertWorkspaceIdentity(workspace);
    return workspace;
  }

  async createWorkspace(input: Parameters<CloudWorkspaceProvider["createWorkspace"]>[0]) {
    if (![this.token, this.teamId, this.projectId].every((value) => value.trim().length > 0)) {
      throw new CloudWorkspaceError(this.name, "missing_configuration", "Vercel Sandbox requires controller token, team, and project identifiers", "blocked");
    }
    if (!Number.isSafeInteger(input.limits.ttlMs) || input.limits.ttlMs < 1) {
      throw new CloudWorkspaceError(this.name, "resource_limit", "Vercel Sandbox attempt TTL must be a positive safe integer", "rejected");
    }
    await this.controlCall(
      "plan authorization observation",
      (signal) => assertVercelPlanAuthorized(this.token, this.teamId, this.proSpendApproved, signal),
    );
    const { Sandbox } = await import("@vercel/sandbox");
    const exactName = vercelWorkspaceName(input.attemptKey);
    let active = 0;
    let pages = 0;
    let total = 0;
    let complete = false;
    let exact: { name: string; status: string } | undefined;
    await input.onStage?.("provider_list");
    try {
      await runWithDeadline(this.deadlines.listMs, async (signal) => {
        const listed = await Sandbox.list({
          ...this.credentials(),
          namePrefix: VERCEL_NAME_PREFIX,
          sortBy: "name",
          sortOrder: "asc",
          tags: { owner: "jarvis" },
          limit: VERCEL_HISTORY_PAGE_LIMIT,
          signal,
        });
        // Page metadata proves the complete project-scoped active count under
        // one abort deadline and the hard history ceiling.
        for await (const page of listed.pages()) {
          pages += 1;
          total += page.sandboxes.length;
          if (pages > VERCEL_HISTORY_PAGE_CEILING || total > VERCEL_HISTORY_TOTAL_CEILING) {
            throw new CloudWorkspaceError(this.name, "resource_limit", "Vercel Sandbox history exceeds the bounded controller enumeration ceiling", "deferred");
          }
          for (const item of page.sandboxes) {
            if (item.name === exactName) exact = item;
            if (["pending", "running", "snapshotting", "stopping"].includes(item.status)) active += 1;
          }
          if (page.pagination.next === null) {
            complete = true;
            break;
          }
          if (pages === VERCEL_HISTORY_PAGE_CEILING) {
            throw new CloudWorkspaceError(this.name, "resource_limit", "Vercel Sandbox history completeness cannot be proved within the controller page ceiling", "deferred");
          }
        }
      });
    } catch (error) {
      throw this.providerFailure("bounded history enumeration", error);
    }
    // A paginator which simply stops while advertising another cursor is not
    // proof that active attempts were fully counted. Creation is allowed only
    // after observing the terminal page metadata itself.
    if (!complete) {
      throw new CloudWorkspaceError(this.name, "provider_unavailable", "Vercel Sandbox history paginator ended before its advertised terminal page", "deferred");
    }
    if (exact) {
      if (exact.status === "running") {
        const reconciled = await this.controlCall(
          "exact attempt reconciliation",
          (signal) => Sandbox.get({ ...this.credentials(), name: exactName, resume: false, signal }),
        );
        try {
          return this.workspaceFromSandbox(reconciled);
        } catch (error) {
          await this.cleanupExactName(Sandbox, exactName);
          throw error;
        }
      }
      await this.cleanupExactName(Sandbox, exactName);
      throw new CloudWorkspaceError(this.name, "provider_unavailable", "prior exact sandbox attempt was reconciled; retry creation after durable requeue", "deferred");
    }
    if (active >= VERCEL_ACTIVE_SANDBOX_CAP) {
      throw new CloudWorkspaceError(this.name, "resource_limit", "Vercel Sandbox controller active-attempt cap is reached", "deferred");
    }
    await input.onStage?.("provider_create");
    let sandbox: VercelSandbox;
    try {
      sandbox = await this.controlCall(
        "creation",
        (signal) => Sandbox.create({
          ...this.credentials(),
          name: exactName,
          runtime: VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE.runtime,
          // Deliberately no source, ports, or authority-shaped environment.
          env: {}, ports: [], networkPolicy: VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE.networkPolicy,
          resources: { vcpus: VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE.vcpus },
          timeout: Math.min(input.limits.ttlMs, VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE.ttlMs),
          persistent: VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE.persistent,
          tags: {
            owner: "jarvis",
            attempt: createHash("sha256").update(input.attemptKey).digest("hex").slice(0, 32),
            runtime: VERCEL_CLOUD_WORKSPACE_TEMPLATE_PROVENANCE.runtime,
          },
          signal,
        }),
        this.deadlines.createMs,
      );
    } catch (error) {
      await this.cleanupExactName(Sandbox, exactName);
      throw this.providerFailure("creation", error);
    }
    try {
      return this.workspaceFromSandbox(sandbox);
    } catch (error) {
      try { await this.controlCall("misconfigured-attempt cleanup", (signal) => sandbox.delete({ signal })); }
      catch { throw new CloudWorkspaceError(this.name, "cleanup_blocked", "could not delete the exact misconfigured sandbox attempt", "blocked"); }
      throw error;
    }
  }

  override async uploadCredentiallessArchive(workspace: CloudWorkspace, archive: CredentiallessArchive): Promise<void> {
    // The controller normally performs the same cleanup, but source upload is
    // itself an agent boundary. Keep this adapter independently fail-closed so
    // a direct caller cannot leave a session with partially hydrated source.
    try {
      await super.uploadCredentiallessArchive(workspace, archive);
    } catch (error) {
      await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after source upload failure");
    }
  }

  override async checkpoint(workspace: CloudWorkspace, input: Parameters<CloudWorkspaceProvider["checkpoint"]>[1]) {
    try { return await super.checkpoint(workspace, input); }
    catch (error) { return await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after checkpoint failure"); }
  }

  override async exportPatch(workspace: CloudWorkspace, baseSha: string, maxBytes: number) {
    try { return await super.exportPatch(workspace, baseSha, maxBytes); }
    catch (error) { return await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after patch export failure"); }
  }

  async exec(workspace: CloudWorkspace, request: ExecRequest): Promise<ExecResult> {
    const sandbox = await this.get(workspace);
    const session = this.assertSession(workspace, sandbox);
    const result = await this.runSessionCommand(workspace, sandbox, session, {
      command: request.command, cwd: vercelCwd(workspace, request.cwd), timeoutMs: request.timeoutMs,
      maxOutputBytes: request.maxOutputBytes, signal: request.signal,
    });
    return { exitCode: result.exitCode, stdout: decodeOutput(result.stdout), stderr: decodeOutput(result.stderr), providerSessionId: workspace.providerSessionId, durationMs: result.durationMs };
  }

  async readFile(workspace: CloudWorkspace, path: string, maxBytes: number) {
    assertVercelFileBound(maxBytes);
    return this.readAbsolute(workspace, safeWorkspacePath(workspace, path), maxBytes);
  }
  protected async readAbsolute(workspace: CloudWorkspace, path: string, maxBytes: number) {
    assertVercelArtifactBound(maxBytes);
    let observed = await this.observeFreshSession(workspace);
    const absolute = vercelAbsolutePath(workspace, path);
    observed = await this.assertNoSymlink(workspace, observed.sandbox, observed.session, absolute, false);
    // Never read through the pre-lstat Session snapshot. The lstat command is
    // itself a substitution boundary and returns this freshly observed one.
    // One deadline owns both stream acquisition and complete iteration. The
    // explicit abort listener also closes a stream whose iterator ignores its
    // SDK signal, so a stalled body cannot outlive the controller boundary.
    const bytes = await this.controlCall("sandbox file read", async (signal) => {
      let stream: (NodeJS.ReadableStream & { destroy?: () => void; close?: () => void }) | null = null;
      const destroy = () => {
        if (stream?.destroy) stream.destroy();
        else stream?.close?.();
      };
      try {
        stream = await observed.session.readFile({ path: absolute }, { signal });
        if (!stream) throw new CloudWorkspaceError(this.name, "provider_unavailable", "sandbox file is missing", "deferred");
        if (signal.aborted) {
          destroy();
          throw new DOMException("sandbox file read aborted", "AbortError");
        }
        signal.addEventListener("abort", destroy, { once: true });
        const chunks: Buffer[] = [];
        let used = 0;
        for await (const value of stream) {
          const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
          if (chunk.byteLength > maxBytes - used) {
            throw new CloudWorkspaceError(this.name, "resource_limit", "file exceeds read limit", "rejected");
          }
          chunks.push(chunk);
          used += chunk.byteLength;
        }
        return new Uint8Array(Buffer.concat(chunks, used));
      } finally {
        signal.removeEventListener("abort", destroy);
        destroy();
      }
    });
    await this.observeFreshSession(workspace);
    return bytes;
  }
  async writeFile(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number) { return this.writeAbsolute(workspace, safeWorkspacePath(workspace, path), data, maxBytes); }
  protected async writeAbsolute(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number) {
    assertVercelWriteBound(maxBytes);
    if (data.byteLength > maxBytes) throw new CloudWorkspaceError(this.name, "resource_limit", "file exceeds write limit", "rejected");
    let observed = await this.observeFreshSession(workspace);
    const absolute = vercelAbsolutePath(workspace, path);
    observed = await this.assertNoSymlink(workspace, observed.sandbox, observed.session, absolute, true);
    try {
      // The write must use the Session returned by the realpath observation.
      await this.controlCall(
        "sandbox file write",
        (signal) => observed.session.writeFiles([{ path: absolute, content: data }], { signal }),
      );
      await this.observeFreshSession(workspace);
    } catch (error) {
      if (error instanceof CloudWorkspaceError && error.code === "stale_attempt") {
        await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after a substituted file write");
      }
      throw error;
    }
  }
  async listFiles(workspace: CloudWorkspace, path: string, maxEntries: number) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || maxEntries > VERCEL_MAX_LIST_ENTRIES) throw new CloudWorkspaceError(this.name, "resource_limit", "file listing limit is invalid", "rejected");
    let observed = await this.observeFreshSession(workspace);
    const base = vercelAbsolutePath(workspace, path);
    observed = await this.assertNoSymlink(workspace, observed.sandbox, observed.session, base, false);
    const command = buildVercelListingCommand(base, maxEntries);
    const result = await this.runSessionCommand(workspace, observed.sandbox, observed.session, { command, cwd: workspace.root, timeoutMs: DEFAULT_WORKSPACE_LIMITS.commandTimeoutMs, maxOutputBytes: Math.max(1_024, Math.min(DEFAULT_WORKSPACE_LIMITS.maxOutputBytes, maxEntries * 512)) });
    if (result.exitCode === 42) throw new CloudWorkspaceError(this.name, "resource_limit", "file listing exceeds limit", "rejected");
    if (result.exitCode === 43) throw new CloudWorkspaceError(this.name, "unsafe_archive", "symlink encountered during bounded listing", "rejected");
    if (result.exitCode !== 0) throw new CloudWorkspaceError(this.name, "provider_unavailable", "sandbox file listing failed", "deferred");
    const names = decodeVercelListing(result.stdout, maxEntries);
    await this.observeFreshSession(workspace); return names;
  }

  async hydrateDependencies(workspace: CloudWorkspace): Promise<void> {
    // Source has already been validated and uploaded. This parses only the
    // committed lockfile, opens one registry for one command, then relocks.
    try {
      let observed = await this.observeFreshSession(workspace);
      try {
        const lockPath = `${this.workspaceRoot}/package-lock.json`;
        const paths = this.pathsFor(workspace);
        const cachePath = `${paths.controlDir}/npm-cache`;
        const controlRelative = paths.controlDir.slice(this.workspaceRoot.length + 1);
        // Exclude both the control directory itself and its descendants. Git
        // clean otherwise removes the untracked directory as a whole before
        // its descendant exclusions can preserve controller artifacts.
        const controlCleanExcludes = `-e ${shellQuote(controlRelative)} -e ${shellQuote(`${controlRelative}/`)} -e ${shellQuote(`${controlRelative}/**`)}`;
        // A missing lock means no egress. It still proceeds through the
        // tracked deny-all update and behavioral probe below; an early return
        // here could accidentally make a future policy regression invisible.
        observed = await this.assertNoSymlink(workspace, observed.sandbox, observed.session, lockPath, true);
        const exists = await this.runSessionCommand(workspace, observed.sandbox, observed.session, { command: `test -f ${shellQuote(lockPath)}`, cwd: this.workspaceRoot, timeoutMs: VERCEL_GUARD_COMMAND_TIMEOUT_MS, maxOutputBytes: 4_000 });
        if (exists.exitCode !== 1) {
          if (exists.exitCode !== 0) throw new CloudWorkspaceError(this.name, "provider_unavailable", "could not inspect committed package lock", "deferred");
          // The source working tree must be byte-for-byte the controller base
          // before its lock is parsed. This makes the streamed read below an
          // observation of refs/jarvis/controller-base, not a mutable file a
          // prior sandbox action could have substituted.
          observed = await this.observeFreshSession(workspace);
          const committed = await this.runSessionCommand(workspace, observed.sandbox, observed.session, {
            command: "git ls-files --error-unmatch -- package-lock.json >/dev/null && git diff --quiet refs/jarvis/controller-base -- package-lock.json && git diff --cached --quiet refs/jarvis/controller-base -- package-lock.json",
            cwd: this.workspaceRoot, timeoutMs: VERCEL_GUARD_COMMAND_TIMEOUT_MS, maxOutputBytes: 4_000,
          });
          if (committed.exitCode !== 0) throw new CloudWorkspaceError(this.name, "unsafe_archive", "package lock is not the committed controller baseline", "rejected");
          const lock = await this.readAbsolute(workspace, lockPath, DEFAULT_WORKSPACE_LIMITS.maxFileBytes);
          if (!packageLockUsesOnlyNpmRegistry(lock)) throw new CloudWorkspaceError(this.name, "unsafe_archive", "package lock contains a non-npm-registry dependency", "rejected");
          // Do not invoke update on the snapshot which preceded the lock read.
          // A fresh no-resume observation is the policy-transition capability.
          await this.transitionNetworkPolicy(workspace, VERCEL_NPM_POLICY);
          observed = await this.observeFreshSession(workspace);
          const installed = await this.runSessionCommand(workspace, observed.sandbox, observed.session, {
            command: [
              `npm ci --ignore-scripts --no-audit --no-fund --cache ${shellQuote(cachePath)}`,
              "git reset --hard refs/jarvis/controller-base",
              // `-X` is deliberately forbidden: a valid repository can
              // ignore dot-directories, which would make it delete our
              // controller-owned source archive before checkpointing.
              // npm ci is scriptless and writes only node_modules plus the
              // fenced cache, so reset plus ordinary untracked cleanup is the
              // bounded cleanup required here.
              `git clean -ffd -e node_modules ${controlCleanExcludes}`,
              `rm -rf -- ${shellQuote(cachePath)}`,
            ].join(" && "),
            cwd: this.workspaceRoot, timeoutMs: DEFAULT_WORKSPACE_LIMITS.commandTimeoutMs, maxOutputBytes: DEFAULT_WORKSPACE_LIMITS.maxOutputBytes,
          });
          if (installed.exitCode !== 0) throw new CloudWorkspaceError(this.name, "provider_unavailable", "deterministic dependency hydration failed", "deferred");
        }
      } finally {
        await this.transitionNetworkPolicy(workspace, "deny-all");
      }
      const relocked = await this.assertFreshSession(workspace);
      if (relocked.networkPolicy !== "deny-all") throw new CloudWorkspaceError(this.name, "provider_unavailable", "dependency hydration did not relock deny-all egress", "blocked");
      const denied = await this.exec(workspace, { command: "node -e 'fetch(\"https://example.com\",{signal:AbortSignal.timeout(3000)}).then(()=>process.exit(9),()=>process.exit(0))'", cwd: this.workspaceRoot, timeoutMs: 8_000, maxOutputBytes: 4_000 });
      if (denied.exitCode !== 0) throw new CloudWorkspaceError(this.name, "provider_unavailable", "deny-all network verification failed after dependency hydration", "blocked");
    } catch (error) {
      await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after dependency hydration failure");
    }
  }

  async terminate(workspace: CloudWorkspace, reason: "terminal" | "orphan" | "cancelled" = "terminal") {
    void reason;
    // Termination is authorized only for the random, attempt-owned name. It
    // deliberately does not read or resume a session, so a stopped/replaced
    // session cannot make cleanup start compute or skip deletion.
    this.pathsFor(workspace);
    try {
      const sandbox = await this.get(workspace);
      // Cleanup owns only the immutable exact-attempt name. It must never start a
      // session, and a substituted/stopped session cannot block deletion.
      await this.controlCall("sandbox deletion", (signal) => sandbox.delete({ signal }));
    } catch (error) {
      if ((error instanceof CloudWorkspaceError && error.code === "stale_attempt") || this.absent(error)) return;
      throw error;
    } finally { /* deletion is name-scoped; no session cache is retained */ }
  }

  private absent(error: unknown): boolean {
    return (error instanceof CloudWorkspaceError && error.code === "stale_attempt")
      || /(?:not[_ -]?found|404|already deleted)/i.test(String(error));
  }
  protected override async cleanupOrBlock(workspace: CloudWorkspace, original: unknown, message: string): Promise<never> {
    try { await this.terminate(workspace, "terminal"); }
    catch { throw new CloudWorkspaceError(this.name, "cleanup_blocked", message, "blocked"); }
    throw original;
  }
  private async get(workspace: CloudWorkspace): Promise<VercelSandbox> {
    assertWorkspaceIdentity(workspace);
    this.pathsFor(workspace);
    const { Sandbox } = await import("@vercel/sandbox");
    // Never trust a stale SDK object here. This is a control-plane read with
    // resume:false, followed by a fence on its freshly observed Session.
    try {
      return await this.controlCall(
        "sandbox observation",
        (signal) => Sandbox.get({ ...this.credentials(), name: workspace.providerWorkspaceId, resume: false, signal }),
      );
    } catch (error) {
      // A missing named attempt is not an invitation to create or resume one.
      // Classify it exactly like a stopped or substituted session before any
      // data-plane action can be attempted.
      if (this.absent(error)) {
        throw new CloudWorkspaceError(this.name, "stale_attempt", "Vercel Sandbox attempt is missing for this session fence", "deferred");
      }
      throw error;
    }
  }
  private assertSession(workspace: CloudWorkspace, sandbox: VercelSandbox) {
    const session = sandbox.currentSession();
    if (session.sessionId !== workspace.providerSessionId || session.status !== "running") {
      throw new CloudWorkspaceError(this.name, "stale_attempt", "Vercel Sandbox session changed or stopped for this attempt", "deferred");
    }
    return session;
  }

  /**
   * A Session object is a snapshot. Re-reading the named sandbox without
   * resume is the only post-operation identity check that can observe a
   * provider-side stop or replacement; inspecting the object used for the
   * data-plane call again would merely repeat stale local metadata.
   */
  private async assertFreshSession(workspace: CloudWorkspace): Promise<VercelSession> {
    return this.assertSession(workspace, await this.get(workspace));
  }

  private async observeFreshSession(workspace: CloudWorkspace): Promise<{ sandbox: VercelSandbox; session: VercelSession }> {
    const sandbox = await this.get(workspace);
    return { sandbox, session: this.assertSession(workspace, sandbox) };
  }

  private async transitionNetworkPolicy(workspace: CloudWorkspace, networkPolicy: "deny-all" | typeof VERCEL_NPM_POLICY): Promise<{ sandbox: VercelSandbox; session: VercelSession }> {
    const observed = await this.observeFreshSession(workspace);
    await this.controlCall(
      "sandbox network policy update",
      (signal) => observed.session.update({ networkPolicy }, { signal }),
    );
    // update is a provider-side transition, so preserve a fresh post-boundary
    // observation rather than trusting the object that submitted it.
    return this.observeFreshSession(workspace);
  }

  private async assertNoSymlink(workspace: CloudWorkspace, sandbox: VercelSandbox, session: VercelSession, path: string, writing: boolean): Promise<{ sandbox: VercelSandbox; session: VercelSession }> {
    if (path !== workspace.root && !path.startsWith(`${workspace.root}/`)) throw new CloudWorkspaceError(this.name, "unsafe_archive", "sandbox path escapes the workspace root", "rejected");
    const parent = path.slice(0, path.lastIndexOf("/")) || "/";
    const check = writing
      ? `[ "$(realpath -e -- ${shellQuote(parent)})" = ${shellQuote(parent)} ] && { [ ! -e ${shellQuote(path)} ] || [ ! -L ${shellQuote(path)} ]; }`
      : `[ "$(realpath -e -- ${shellQuote(path)})" = ${shellQuote(path)} ] && [ ! -L ${shellQuote(path)} ]`;
    const result = await this.runSessionCommand(workspace, sandbox, session, { command: check, cwd: workspace.root, timeoutMs: VERCEL_GUARD_COMMAND_TIMEOUT_MS, maxOutputBytes: 4_000 });
    if (result.exitCode !== 0) throw new CloudWorkspaceError(this.name, "unsafe_archive", "sandbox path is missing, symlinked, or escapes the workspace root", "rejected");
    return this.observeFreshSession(workspace);
  }

  /** A lexical prefix is never a cwd fence. Re-observe the exact named
   * Session, then ask that fresh Session to resolve every path component
   * before the caller's command is created. */
  private async assertSafeCommandCwd(workspace: CloudWorkspace, cwd: string): Promise<{ sandbox: VercelSandbox; session: VercelSession }> {
    const sandbox = await this.get(workspace);
    const session = this.assertSession(workspace, sandbox);
    // The fence is a provider command too.  It must not be allowed to retain
    // an unowned wait if a provider stalls it, so run it through the same
    // single wait/kill/iterator lifecycle as caller commands.  `skipCwdFence`
    // is safe only here: this exact fresh Session is establishing the fence.
    const observed = await this.runSessionCommand(workspace, sandbox, session, {
      command: `[ "$(realpath -e -- ${shellQuote(cwd)})" = ${shellQuote(cwd)} ] && [ ! -L ${shellQuote(cwd)} ]`,
      cwd: workspace.root, timeoutMs: VERCEL_GUARD_COMMAND_TIMEOUT_MS, maxOutputBytes: 4_000,
    }, true);
    if (observed.exitCode !== 0) throw new CloudWorkspaceError(this.name, "unsafe_archive", "command cwd is missing, symlinked, or escapes the workspace root", "rejected");
    const freshSandbox = await this.get(workspace);
    return { sandbox: freshSandbox, session: this.assertSession(workspace, freshSandbox) };
  }

  private async runSessionCommand(
    workspace: CloudWorkspace, sandbox: VercelSandbox, session: VercelSession,
    request: { command: string; cwd: string; timeoutMs: number; maxOutputBytes: number; signal?: AbortSignal },
    skipCwdFence = false,
  ): Promise<{ exitCode: number; stdout: Buffer; stderr: Buffer; durationMs: number }> {
    assertVercelCommandBounds(request.timeoutMs, request.maxOutputBytes);
    if (!skipCwdFence) ({ sandbox, session } = await this.assertSafeCommandCwd(workspace, request.cwd));
    if (request.signal?.aborted) throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
    const startedAt = Date.now();
    let command: VercelCommand | undefined;
    let waitPromise: Promise<{ exitCode: number }> | undefined;
    let logPromise: Promise<void> | undefined;
    let reason: "cancelled" | "timeout" | "resource_limit" | undefined;
    let termination: Promise<void> | undefined;
    let closeLogs: (() => Promise<void>) | undefined;
    const closeLogsSafely = () => { void closeLogs?.().catch(() => undefined); };
    const stdout: Buffer[] = []; const stderr: Buffer[] = []; let bytes = 0; let stdoutBytes = 0; let stderrBytes = 0;
    const append = (stream: "stdout" | "stderr", data: string) => {
      const chunkBytes = Buffer.byteLength(data); const remaining = request.maxOutputBytes - bytes;
      if (chunkBytes > remaining) {
        if (remaining > 0) {
          const prefix = boundedUtf8Prefix(data, remaining);
          (stream === "stdout" ? stdout : stderr).push(prefix);
          if (stream === "stdout") stdoutBytes += prefix.byteLength; else stderrBytes += prefix.byteLength;
        }
        bytes += Math.max(remaining, 0); reason = "resource_limit"; return;
      }
      const chunk = Buffer.from(data);
      (stream === "stdout" ? stdout : stderr).push(chunk);
      if (stream === "stdout") stdoutBytes += chunk.byteLength; else stderrBytes += chunk.byteLength;
      bytes += chunk.byteLength;
    };
    const killAndObserve = (): Promise<void> => {
      if (!command || !waitPromise) return Promise.resolve();
      termination ??= (async () => {
        try { await command!.kill("SIGKILL"); }
        catch (error) {
          // A terminal response cannot leave this exact command running. Its
          // owned wait remains mandatory before the cancellation is reported.
          if (!vercelCommandAlreadyTerminal(error)) throw error;
        }
        await waitPromise!;
      })();
      return termination;
    };
    let interruptCreation: (() => void) | undefined;
    const creationInterrupted = new Promise<"interrupted">((resolve) => { interruptCreation = () => resolve("interrupted"); });
    const cancel = () => {
      if (!reason) reason = "cancelled";
      closeLogsSafely();
      interruptCreation?.();
      if (command) termination = killAndObserve();
    };
    request.signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(() => {
      if (!reason) reason = "timeout";
      closeLogsSafely();
      interruptCreation?.();
      if (command) termination = killAndObserve();
    }, Math.max(1, request.timeoutMs));
    try {
      // Do not pass stdout/stderr: SDK 2.8 starts an unowned log iterator for
      // detached commands when those conveniences are supplied.
      this.assertSession(workspace, sandbox);
      // Stay on the already-attested exact Session: Sandbox.runCommand may
      // auto-resume a stopped workspace, while Session.runCommand preserves
      // the no-resume fence. The v3 SDK still receives cancellation directly.
      const creating = session.runCommand({
        cmd: "sh", args: ["-lc", request.command], cwd: request.cwd, env: {},
        detached: true, timeoutMs: request.timeoutMs, signal: request.signal,
      });
      const first = await Promise.race([creating.then((value) => ({ value })), creationInterrupted]);
      if (first === "interrupted") {
        // A create request may have crossed the provider boundary. Delete the
        // exact random name before returning; if it later resolves, deletion
        // has already removed any possible remote process.
        try { await this.terminate(workspace, "cancelled"); }
        catch { throw new CloudWorkspaceError(this.name, "cleanup_blocked", "could not delete the exact sandbox after interrupted command creation", "blocked"); }
        // Creation can settle after cancellation. Own its one wait and one
        // kill/observe chain so it cannot become an unobserved remote process.
        void creating.then(async (late) => {
          const lateWait = late.wait();
          try { await late.kill("SIGKILL"); await lateWait; } catch { /* exact attempt was already deleted above */ }
        }).catch(() => undefined);
        if (reason === "timeout") {
          throw new CloudWorkspaceError(this.name, "timeout", "sandbox command timed out while creation was in flight", "deferred");
        }
        throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled while creation was in flight", "deferred");
      }
      command = first.value;
      waitPromise = command.wait();
      // Command creation is a provider-side session-substitution boundary.
      // Do not consume logs or regard a created command as authoritative until
      // the exact name has been re-read with resume:false and its Session is
      // still the identity recorded in the workspace.
      ({ sandbox, session } = await this.observeFreshSession(workspace));
      if (reason) {
        termination = killAndObserve();
        await termination;
        if (reason === "timeout") throw new CloudWorkspaceError(this.name, "timeout", "sandbox command timed out", "deferred");
        if (reason === "resource_limit") throw new CloudWorkspaceError(this.name, "resource_limit", "sandbox command output exceeded its byte limit", "rejected");
        throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
      }
      // The SDK's merged external log signal can self-abort while a command
      // is completing. Own the iterator's close method instead; it closes the
      // exact stream on every terminal path without sharing abort state.
      const iterator = command.logs();
      let closePromise: Promise<void> | undefined;
      closeLogs = () => closePromise ??= Promise.resolve()
        .then(() => iterator.close())
        .then(() => undefined);
      logPromise = (async () => {
        try {
          for await (const log of iterator) {
            append(log.stream, log.data);
            if (reason === "resource_limit") { closeLogsSafely(); termination = killAndObserve(); await termination; break; }
          }
        } catch (error) { throw error; }
        finally { await closeLogs(); closeLogs = undefined; }
      })();
      const raced = await Promise.race([
        waitPromise.then((value) => ({ kind: "wait" as const, value })),
        logPromise.then(() => ({ kind: "logs" as const }), (error) => Promise.reject(error)),
      ]);
      if (raced.kind === "logs") await waitPromise;
      else await logPromise;
      const finished = raced.kind === "wait" ? raced.value : await waitPromise;
      if (reason) { termination = killAndObserve(); await termination; throw new CloudWorkspaceError(this.name, reason, reason === "timeout" ? "sandbox command timed out" : reason === "resource_limit" ? "sandbox command output exceeded its byte limit" : "command cancelled", reason === "resource_limit" ? "rejected" : "deferred"); }
      await this.assertFreshSession(workspace);
      return { exitCode: finished.exitCode, stdout: Buffer.concat(stdout, stdoutBytes), stderr: Buffer.concat(stderr, stderrBytes), durationMs: Date.now() - startedAt };
    } catch (error) {
      if (command) {
        closeLogsSafely();
        try {
          await logPromise?.catch(() => undefined);
          await killAndObserve();
          // A failed fresh observation after command creation means the
          // command belonged to an uncertain/substituted provider session.
          // It has one wait promise and one kill; now exact-name deletion is
          // mandatory so no later command or Codex boundary can be reached.
          if (error instanceof CloudWorkspaceError && error.code === "stale_attempt") {
            await this.terminate(workspace, "terminal");
          }
        }
        catch {
          await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after uncertain command termination");
        }
      }
      if (reason === "timeout" && !(error instanceof CloudWorkspaceError)) {
        throw new CloudWorkspaceError(this.name, "timeout", "sandbox command timed out", "deferred");
      }
      if (reason === "resource_limit" && !(error instanceof CloudWorkspaceError)) {
        throw new CloudWorkspaceError(this.name, "resource_limit", "sandbox command output exceeded its byte limit", "rejected");
      }
      if (reason === "cancelled" && !(error instanceof CloudWorkspaceError)) {
        throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
      }
      if (request.signal?.aborted && !(error instanceof CloudWorkspaceError)) throw new CloudWorkspaceError(this.name, "cancelled", "command cancelled", "deferred");
      throw error;
    } finally {
      clearTimeout(timeout); interruptCreation = undefined; closeLogsSafely(); request.signal?.removeEventListener("abort", cancel);
    }
  }
}

