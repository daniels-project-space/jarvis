import { configuredCloudWorkspaceProviderName } from "../../lib/cloud-provider-selection";
import { CloudWorkspaceError, type CloudWorkspaceProvider, type CloudWorkspaceProviderName, type HistoricalCloudWorkspaceProviderName } from "../cloud-workspace";
import { E2BCloudWorkspaceProvider, Sandbox0CloudWorkspaceProvider, isVercelProSpendApproved } from "./vercel-active-sandbox-cap";
import { VercelCloudWorkspaceProvider } from "./vercel-cloud-workspace-provider";
import { SelfHostedRunnerCloudWorkspaceProvider } from "./self-hosted-runner-cloud-workspace-provider";

export function configuredProviderAdapter(env: Readonly<Record<string, string | undefined>>): CloudWorkspaceProvider {
  const name = configuredCloudWorkspaceProviderName(env);
  if (!name) {
    throw new CloudWorkspaceError("cloudflare", "missing_configuration", "No complete managed cloud workspace configuration is available");
  }
  return configuredProviderAdapterForName(env, name);
}

export type CloudWorkspaceCleanupProvider = Readonly<{
  name: CloudWorkspaceProviderName;
  terminate: CloudWorkspaceProvider["terminate"];
}>;

export function configuredProviderAdapterForName(
  env: Readonly<Record<string, string | undefined>>,
  name: CloudWorkspaceProviderName,
): CloudWorkspaceProvider {
  if (name === "e2b") {
    if (!env.E2B_API_KEY) throw new CloudWorkspaceError("e2b", "missing_configuration", "E2B_API_KEY is not configured");
    return new E2BCloudWorkspaceProvider(env.E2B_API_KEY);
  }
  if (name === "sandbox0") {
    if (!env.SANDBOX0_TOKEN) throw new CloudWorkspaceError("sandbox0", "missing_configuration", "SANDBOX0_TOKEN is not configured");
    return new Sandbox0CloudWorkspaceProvider(env.SANDBOX0_TOKEN, env.SANDBOX0_BASE_URL);
  }
  if (name === "vercel") {
    if (!env.VERCEL_TOKEN || !env.VERCEL_TEAM_ID || !env.VERCEL_PROJECT_ID) {
      throw new CloudWorkspaceError("vercel", "missing_configuration", "VERCEL_TOKEN, VERCEL_TEAM_ID, and VERCEL_PROJECT_ID are all required");
    }
    return new VercelCloudWorkspaceProvider(
      env.VERCEL_TOKEN,
      env.VERCEL_TEAM_ID,
      env.VERCEL_PROJECT_ID,
      undefined,
      isVercelProSpendApproved(env.JARVIS_VERCEL_PRO_SPEND_APPROVED),
    );
  }
  if (name === "selfhost") {
    return new SelfHostedRunnerCloudWorkspaceProvider(
      String(env.JARVIS_SELF_HOST_RUNNER_URL ?? ""),
      String(env.JARVIS_SELF_HOST_RUNNER_TOKEN ?? ""),
    );
  }
  if (name === "cloudflare") {
    throw new CloudWorkspaceError("cloudflare", "missing_configuration", "Cloudflare Sandbox-compatible client is not configured");
  }
  throw new CloudWorkspaceError("cloudflare", "invalid_configuration", "unknown persisted cloud workspace provider");
}

/** Orphan cleanup never receives execution authority or exposes execution methods. */
export function configuredCloudWorkspaceCleanupProvider(
  env: Readonly<Record<string, string | undefined>>,
  persistedProviderName?: HistoricalCloudWorkspaceProviderName,
): CloudWorkspaceCleanupProvider {
  if (persistedProviderName === "daytona") {
    throw new CloudWorkspaceError(
      "daytona",
      "cleanup_blocked",
      "Historical Daytona workspace cleanup is blocked because the retired provider adapter is not executable; provider-side attention is required",
      "blocked",
    );
  }
  const provider = persistedProviderName
    ? configuredProviderAdapterForName(env, persistedProviderName)
    : configuredProviderAdapter(env);
  return Object.freeze({
    name: provider.name,
    terminate: (workspace, reason) => provider.terminate(workspace, reason),
  });
}

