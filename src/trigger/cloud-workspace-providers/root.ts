import { CloudWorkspaceError, DEFAULT_WORKSPACE_LIMITS, createPortableCheckpointArchive, sha256Bytes, validatePatchManifest, validatePortableCheckpointArchive, type CloudWorkspace, type CloudWorkspaceProvider, type PatchManifest, type WorkspaceCheckpoint } from "../cloud-workspace";
import { ROOT, controllerGitExcludes } from "./provider-paths";
import type { ProviderPaths } from "./provider-paths";

export { ROOT };

const CHECKPOINT_EXCLUDES = [
  ".git", "node_modules", ".next", ".turbo", ".cache", ".npm", ".pnpm-store",
  "coverage", "dist", "build", "tmp", "temp", ".trigger", ".vercel",
];

export { providerPaths } from "./provider-paths";

export function hydrateCommand(paths: ProviderPaths): string {
  return [
    `mkdir -p ${paths.root} ${paths.controlDir}`,
    `tar --no-same-owner --no-same-permissions -xf ${paths.archivePath} -C ${paths.root}`,
    `mv ${paths.archivePath} ${paths.sourcePath}`,
    `cd ${paths.root}`,
    "git init -q",
    "git config user.email jarvis-controller@example.invalid",
    "git config user.name 'JARVIS controller baseline'",
    `git add -A -- . ${controllerGitExcludes(paths)}`,
    "git commit -q --allow-empty -m 'credentialless controller baseline'",
    "git update-ref refs/jarvis/controller-base HEAD",
  ].join(" && ");
}

export async function checkpointThroughProvider(
  provider: CloudWorkspaceProvider,
  workspace: CloudWorkspace,
  readArtifact: (path: string, maxBytes: number) => Promise<Uint8Array>,
  input: {
    jobId: string; attempt: number; baseSha: string; sourceArchiveSha256: string; sourceArchiveBytes: number;
    runtime: string; lockfileDigest: string; template: string; attemptKey: string; causationId: string;
  },
  paths: ProviderPaths,
): Promise<{ manifest: WorkspaceCheckpoint; archive: Uint8Array }> {
  const excludes = [...CHECKPOINT_EXCLUDES.map((path) => `':(exclude)${path}' ":(exclude)${path}/**"`), controllerGitExcludes(paths)].filter(Boolean).join(" ");
  const result = await provider.exec(workspace, {
    command: [
      `mkdir -p ${paths.controlDir}`,
      `rm -f ${paths.checkpointPatchPath}`,
      `cd ${paths.root}`,
      `git add -N -A -- . ${excludes}`,
      `git diff --binary --no-ext-diff --no-color --no-renames --full-index refs/jarvis/controller-base -- . ${excludes} > ${paths.checkpointPatchPath}`,
      `git reset -q HEAD -- .`,
    ].join(" && "),
    cwd: paths.root,
    timeoutMs: DEFAULT_WORKSPACE_LIMITS.commandTimeoutMs,
    maxOutputBytes: 16_384,
  });
  if (result.exitCode !== 0) throw new CloudWorkspaceError(provider.name, "provider_unavailable", "portable checkpoint export failed", "deferred");
  const sourceBytes = await readArtifact(paths.sourcePath, DEFAULT_WORKSPACE_LIMITS.maxArchiveBytes);
  if (sourceBytes.byteLength !== input.sourceArchiveBytes || sha256Bytes(sourceBytes) !== input.sourceArchiveSha256) {
    throw new CloudWorkspaceError(provider.name, "checkpoint_tampered", "sandbox source archive changed before checkpoint", "rejected");
  }
  const patch = await readArtifact(paths.checkpointPatchPath, DEFAULT_WORKSPACE_LIMITS.maxArchiveBytes);
  const archive = createPortableCheckpointArchive({
    baseSha: input.baseSha, sha256: input.sourceArchiveSha256, bytes: sourceBytes,
  }, patch);
  const manifest: WorkspaceCheckpoint = {
    version: 2,
    jobId: input.jobId,
    attempt: input.attempt,
    provider: provider.name,
    providerWorkspaceId: workspace.providerWorkspaceId,
    providerSessionId: workspace.providerSessionId,
    baseSha: input.baseSha,
    sourceArchiveSha256: input.sourceArchiveSha256,
    sourceArchiveBytes: input.sourceArchiveBytes,
    archiveSha256: sha256Bytes(archive),
    archiveBytes: archive.byteLength,
    runtime: input.runtime,
    lockfileDigest: input.lockfileDigest,
    template: input.template,
    attemptKey: input.attemptKey,
    causationId: input.causationId,
    createdAt: Date.now(),
  };
  validatePortableCheckpointArchive(archive, manifest);
  return { manifest, archive };
}

export async function exportPatchThroughProvider(
  provider: CloudWorkspaceProvider,
  workspace: CloudWorkspace,
  readArtifact: (path: string, maxBytes: number) => Promise<Uint8Array>,
  baseSha: string,
  maxBytes: number,
  paths: ProviderPaths,
): Promise<PatchManifest> {
  const result = await provider.exec(workspace, {
    command: `mkdir -p ${paths.controlDir} && rm -f ${paths.patchPath} && git add -N -- . ${controllerGitExcludes(paths)} && git diff --binary --no-ext-diff refs/jarvis/controller-base -- . ${controllerGitExcludes(paths)} > ${paths.patchPath}`,
    cwd: paths.root,
    timeoutMs: DEFAULT_WORKSPACE_LIMITS.commandTimeoutMs,
    maxOutputBytes: 16_384,
  });
  if (result.exitCode !== 0) throw new CloudWorkspaceError(provider.name, "provider_unavailable", "patch export failed", "deferred");
  const patch = await readArtifact(paths.patchPath, maxBytes);
  const manifest = { baseSha, sha256: sha256Bytes(patch), byteCount: patch.byteLength, patch };
  validatePatchManifest(manifest, baseSha, maxBytes, provider.name);
  return manifest;
}

