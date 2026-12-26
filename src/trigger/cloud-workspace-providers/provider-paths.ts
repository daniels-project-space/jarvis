import { validateRelativePath, type CloudWorkspace, type CloudWorkspaceCapabilities, type CloudWorkspaceProviderName } from "../cloud-workspace";

export const ROOT = "/workspace/repository";

export const CAPABILITIES: Record<CloudWorkspaceProviderName, CloudWorkspaceCapabilities> = {
  e2b: {
    credentiallessArchive: true, privateIngress: true, networkDenyByDefault: true,
    emptyEnvironment: true, boundedResources: false, boundedTtl: true,
    exactCommandCancellation: true, sameWorkspaceResume: true, portableCheckpointReplay: true,
    providerSnapshots: true, persistentVolumes: true, opaqueSecretProjection: false,
  },
  sandbox0: {
    credentiallessArchive: true, privateIngress: true, networkDenyByDefault: true,
    emptyEnvironment: true, boundedResources: true, boundedTtl: true,
    exactCommandCancellation: true, sameWorkspaceResume: true, portableCheckpointReplay: true,
    providerSnapshots: true, persistentVolumes: true, opaqueSecretProjection: true,
  },
  vercel: {
    credentiallessArchive: true, privateIngress: true, networkDenyByDefault: true,
    emptyEnvironment: true, boundedResources: true, boundedTtl: true,
    exactCommandCancellation: true, sameWorkspaceResume: false, portableCheckpointReplay: true,
    providerSnapshots: false, persistentVolumes: false, opaqueSecretProjection: false,
  },
  selfhost: {
    // This describes the pinned runner protocol, not an optimistic local
    // fallback. Construction and the live lifecycle probe both fail closed
    // until an operator supplies an HTTPS endpoint and shared bearer.
    credentiallessArchive: true, privateIngress: true, networkDenyByDefault: true,
    emptyEnvironment: true, boundedResources: true, boundedTtl: true,
    exactCommandCancellation: true, sameWorkspaceResume: true, portableCheckpointReplay: true,
    providerSnapshots: false, persistentVolumes: false, opaqueSecretProjection: false,
  },
  cloudflare: {
    // This is deliberately only a compatibility seam until a concrete client
    // is injected and probed; an absent seam must not advertise capabilities.
    credentiallessArchive: false, privateIngress: false, networkDenyByDefault: false,
    emptyEnvironment: false, boundedResources: false, boundedTtl: false,
    exactCommandCancellation: false, sameWorkspaceResume: false, portableCheckpointReplay: false,
    providerSnapshots: false, persistentVolumes: false, opaqueSecretProjection: false,
  },
};

export function safeWorkspacePath(workspace: CloudWorkspace, path: string): string {
  const relative = validateRelativePath(path, workspace.provider);
  return `${workspace.root}/${relative}`;
}

export type ProviderPaths = Readonly<{
  root: string; archivePath: string; controlDir: string; sourcePath: string;
  checkpointPatchPath: string; replayStage: string; replayPath: string; patchPath: string;
}>;

export function providerPaths(root: string): ProviderPaths {
  const parent = root.slice(0, root.lastIndexOf("/"));
  const controlDir = `${parent}/.jarvis`;
  return {
    root, archivePath: `${parent}/jarvis-source.tar`, controlDir,
    sourcePath: `${controlDir}/source.tar`, checkpointPatchPath: `${controlDir}/checkpoint.patch`,
    replayStage: `${controlDir}/replay-stage`, replayPath: `${controlDir}/replay.tar`, patchPath: `${controlDir}/output.patch`,
  };
}

/** Keep the per-attempt controller area out of every repository baseline and
 * patch.  The generic layouts keep it outside the root; Vercel deliberately
 * puts it under the root, so this must be calculated from the exact attempt. */
export function controllerGitExcludes(paths: ProviderPaths): string {
  if (!paths.controlDir.startsWith(`${paths.root}/`)) return "";
  const relative = paths.controlDir.slice(paths.root.length + 1);
  return `':(exclude)${relative}' ':(exclude)${relative}/**'`;
}
