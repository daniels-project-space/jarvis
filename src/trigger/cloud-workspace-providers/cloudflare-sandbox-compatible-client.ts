import { CloudWorkspaceError, type CloudWorkspaceCapabilities, type CloudWorkspaceProvider } from "../cloud-workspace";
import { CAPABILITIES } from "./capabilities";

export type CloudflareSandboxCompatibleClient = CloudWorkspaceProvider;

export class CloudflareSandboxCompatibleProvider implements CloudWorkspaceProvider {
  readonly name = "cloudflare" as const;
  readonly capabilities: CloudWorkspaceCapabilities;
  constructor(private readonly client?: CloudflareSandboxCompatibleClient) {
    this.capabilities = client?.capabilities ?? CAPABILITIES.cloudflare;
  }
  private require(): CloudWorkspaceProvider { if (!this.client) throw new CloudWorkspaceError(this.name, "missing_configuration", "Cloudflare Sandbox-compatible client is not configured"); return this.client; }
  createWorkspace: CloudWorkspaceProvider["createWorkspace"] = (input) => this.require().createWorkspace(input);
  uploadCredentiallessArchive: CloudWorkspaceProvider["uploadCredentiallessArchive"] = (workspace, archive) => this.require().uploadCredentiallessArchive(workspace, archive);
  exec: CloudWorkspaceProvider["exec"] = (workspace, request) => this.require().exec(workspace, request);
  readFile: CloudWorkspaceProvider["readFile"] = (workspace, path, maxBytes) => this.require().readFile(workspace, path, maxBytes);
  writeFile: CloudWorkspaceProvider["writeFile"] = (workspace, path, data, maxBytes) => this.require().writeFile(workspace, path, data, maxBytes);
  listFiles: CloudWorkspaceProvider["listFiles"] = (workspace, path, maxEntries) => this.require().listFiles(workspace, path, maxEntries);
  checkpoint: CloudWorkspaceProvider["checkpoint"] = (workspace, input) => this.require().checkpoint(workspace, input);
  recreateFromCheckpoint: CloudWorkspaceProvider["recreateFromCheckpoint"] = (input) => this.require().recreateFromCheckpoint(input);
  exportPatch: CloudWorkspaceProvider["exportPatch"] = (workspace, baseSha, maxBytes) => this.require().exportPatch(workspace, baseSha, maxBytes);
  terminate: CloudWorkspaceProvider["terminate"] = (workspace, reason) => this.require().terminate(workspace, reason);
}

