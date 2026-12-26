import { CloudWorkspaceError, type CloudWorkspaceProvider } from "../cloud-workspace";
import { configuredProviderAdapter } from "./cloud-workspace-cleanup-provider";

/** Live-probe authority is explicit and never available to normal execution or cleanup callers. */
export function configuredCloudWorkspaceProviderForLiveProbe(
  env: Readonly<Record<string, string | undefined>>,
): CloudWorkspaceProvider {
  const name = String(env.JARVIS_CLOUD_WORKSPACE_PROVIDER ?? "").trim().toLowerCase();
  if (env.JARVIS_CLOUD_PROVIDER_PROBE !== "live") {
    const provider = name === "e2b" || name === "sandbox0" || name === "vercel" || name === "selfhost" || name === "cloudflare" ? name : "cloudflare";
    throw new CloudWorkspaceError(provider, "provider_probe_attestation_failed", "live provider probe authority was not explicitly enabled", "blocked");
  }
  return configuredProviderAdapter(env);
}

