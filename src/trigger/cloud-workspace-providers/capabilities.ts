import { CloudWorkspaceError, DEFAULT_WORKSPACE_LIMITS, validateCredentiallessArchive, validatePortableCheckpointArchive, type CloudWorkspace, type CloudWorkspaceCapabilities, type CloudWorkspaceProvider, type CloudWorkspaceProviderName, type CredentiallessArchive, type ExecRequest, type ExecResult, type WorkspaceCheckpoint, type WorkspaceLimits } from "../cloud-workspace";
import { ROOT, checkpointThroughProvider, exportPatchThroughProvider, hydrateCommand, providerPaths } from "./root";
import { controllerGitExcludes } from "./provider-paths";
import type { ProviderPaths } from "./provider-paths";

export { CAPABILITIES, safeWorkspacePath, controllerGitExcludes } from "./provider-paths";
export type { ProviderPaths } from "./provider-paths";

export abstract class ProviderBase implements CloudWorkspaceProvider {
  abstract readonly name: CloudWorkspaceProviderName;
  abstract readonly capabilities: CloudWorkspaceCapabilities;
  abstract createWorkspace(input: { attemptKey: string; template: string; runtime: string; lockfileDigest: string; limits: WorkspaceLimits }): Promise<CloudWorkspace>;
  abstract exec(workspace: CloudWorkspace, request: ExecRequest): Promise<ExecResult>;
  abstract readFile(workspace: CloudWorkspace, path: string, maxBytes: number): Promise<Uint8Array>;
  abstract writeFile(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number): Promise<void>;
  abstract listFiles(workspace: CloudWorkspace, path: string, maxEntries: number): Promise<string[]>;
  abstract terminate(workspace: CloudWorkspace, reason: "terminal" | "orphan" | "cancelled"): Promise<void>;
  protected workspaceRoot = ROOT;
  protected get paths() { return providerPaths(this.workspaceRoot); }
  /** Providers with a stricter filesystem fence may derive control paths from
   * the attempt identity. The default preserves the legacy provider layout. */
  protected pathsFor(workspace: CloudWorkspace) { void workspace; return this.paths; }
  protected async prepareWorkspace(workspace: CloudWorkspace): Promise<void> { void workspace; }
  protected async cleanupOrBlock(workspace: CloudWorkspace, original: unknown, message: string): Promise<never> {
    try { await this.terminate(workspace, "terminal"); }
    catch { throw new CloudWorkspaceError(this.name, "cleanup_blocked", message, "blocked"); }
    throw original;
  }
  protected resetForReplay(paths: ProviderPaths): string[] {
    return [`rm -rf ${paths.root} ${paths.replayStage}`, `mkdir -p ${paths.root} ${paths.replayStage}`];
  }

  async uploadCredentiallessArchive(workspace: CloudWorkspace, archive: CredentiallessArchive): Promise<void> {
    validateCredentiallessArchive(archive, DEFAULT_WORKSPACE_LIMITS, this.name);
    await this.prepareWorkspace(workspace);
    const paths = this.pathsFor(workspace);
    await this.writeAbsolute(workspace, paths.archivePath, archive.bytes, DEFAULT_WORKSPACE_LIMITS.maxArchiveBytes);
    const result = await this.exec(workspace, {
      command: hydrateCommand(paths), cwd: workspace.root, timeoutMs: DEFAULT_WORKSPACE_LIMITS.commandTimeoutMs,
      maxOutputBytes: DEFAULT_WORKSPACE_LIMITS.maxOutputBytes,
    });
    if (result.exitCode !== 0) throw new CloudWorkspaceError(this.name, "provider_unavailable", "credentialless archive hydration failed", "deferred");
  }

  async checkpoint(workspace: CloudWorkspace, input: {
    jobId: string; attempt: number; baseSha: string; sourceArchiveSha256: string; sourceArchiveBytes: number;
    runtime: string; lockfileDigest: string; template: string; attemptKey: string; causationId: string;
  }) { return checkpointThroughProvider(this, workspace, (path, maxBytes) => this.readAbsolute(workspace, path, maxBytes), input, this.pathsFor(workspace)); }

  async recreateFromCheckpoint(input: { checkpoint: WorkspaceCheckpoint; archive: Uint8Array; limits: WorkspaceLimits; attemptKey: string }) {
    validatePortableCheckpointArchive(input.archive, input.checkpoint, input.limits);
    const workspace = await this.createWorkspace({
      attemptKey: input.attemptKey,
      template: input.checkpoint.template,
      runtime: input.checkpoint.runtime,
      lockfileDigest: input.checkpoint.lockfileDigest,
      limits: input.limits,
    });
    try {
      await this.prepareWorkspace(workspace);
      const paths = this.pathsFor(workspace);
      await this.writeAbsolute(workspace, paths.replayPath, input.archive, input.limits.maxArchiveBytes);
      const result = await this.exec(workspace, {
      command: [
        ...this.resetForReplay(paths),
        `tar --no-same-owner --no-same-permissions -xf ${paths.replayPath} -C ${paths.replayStage}`,
        `mv ${paths.replayStage}/source.tar ${paths.sourcePath}`,
        `tar --no-same-owner --no-same-permissions -xf ${paths.sourcePath} -C ${paths.root}`,
        `cd ${paths.root}`,
        "git init -q",
        "git config user.email jarvis-controller@example.invalid",
        "git config user.name 'JARVIS controller baseline'",
        `git add -A -- . ${controllerGitExcludes(paths)}`,
        "git commit -q --allow-empty -m 'credentialless controller baseline'",
        "git update-ref refs/jarvis/controller-base HEAD",
        `git apply --whitespace=nowarn ${paths.replayStage}/workspace.patch`,
        `rm -rf ${paths.replayStage} ${paths.replayPath}`,
      ].join(" && "),
      cwd: workspace.root, timeoutMs: input.limits.commandTimeoutMs, maxOutputBytes: input.limits.maxOutputBytes,
      });
      if (result.exitCode !== 0) {
        throw new CloudWorkspaceError(this.name, "provider_unavailable", "portable checkpoint replay failed", "deferred");
      }
      return workspace;
    } catch (error) {
      return await this.cleanupOrBlock(workspace, error, "could not delete the exact sandbox after checkpoint replay failure");
    }
  }

  async exportPatch(workspace: CloudWorkspace, baseSha: string, maxBytes: number) {
    return exportPatchThroughProvider(this, workspace, (path, limit) => this.readAbsolute(workspace, path, limit), baseSha, maxBytes, this.pathsFor(workspace));
  }

  protected abstract readAbsolute(workspace: CloudWorkspace, path: string, maxBytes: number): Promise<Uint8Array>;
  protected abstract writeAbsolute(workspace: CloudWorkspace, path: string, data: Uint8Array, maxBytes: number): Promise<void>;
}


