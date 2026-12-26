import { task } from "@trigger.dev/sdk/v3";
import { sendPush } from "../push-send";
import { runWatchSweep } from "../watch-runtime";
import { refreshAppleMapsOfflinePreflights } from "../apple-maps-offline-refresh";
import { controllerSessionAutonomousWorkStatus } from "../../lib/codex-session-status";
import { repairPrompt } from "../../lib/repair-prompt";
import { selectCodexWorkPolicy } from "../../lib/codex-work-router";
import { admissionMutationName, v2AdmissionEnabled } from "../../lib/mission-protocol-rollout";
import { drainControlPlaneMigration } from "../control-plane-migration";
import { configuredCloudWorkspaceCleanupProvider, configuredCloudWorkspaceProviderForCurrentTriggerDeployment } from "../cloud-workspace-providers";
import type { CloudProviderRuntimeAttestation } from "../cloud-provider-probe-attestation";
import { CloudWorkspaceError, type CloudWorkspace, type HistoricalCloudWorkspaceProviderName } from "../cloud-workspace";
import { observeGitHubProjectSource } from "../../lib/source-admission";
import { convexMutation, convexQuery } from "./convex-url";
import { CLOUD_WORKSPACE_CLEANUP_BATCH_SIZE, awaitCloudWorkspaceCleanup, chatThread } from "./agent-worker-max-duration-seconds";

// Cheap controller duties run on the shared fleet cadence, independently of specialist
// containers. This keeps reminders, recovery and incident dispatch alive even
// when no Codex job happens to be running.
export async function runAgentMaintenance(runtimeAttestation?: CloudProviderRuntimeAttestation) {
  const migration = await drainControlPlaneMigration(
    () => convexMutation("jobs:migrateControlPlane", {}),
  ).catch(() => ({ steps: 0, complete: false, phase: null }));
  let recovered = 0;
  let abandoned = 0;
  let repairs = 0;
  let cloudWorkspaceResumed = 0;
  let expiredCloudWorkspaceHolds = 0;
  let quarantinedDispatches = 0;
  // Browser errands are never retried by maintenance. This bounded terminal
  // sweep only makes a lost runner's unknown outcome visible to the owner.
  const browserErrandsReaped = await convexMutation("browserErrands:expireStale", {})
    .then((result: any) => Math.max(0, Math.trunc(Number(result?.expired) || 0)))
    .catch(() => 0);
  let controllerSession = "unknown" as ReturnType<typeof controllerSessionAutonomousWorkStatus>;
  if (runtimeAttestation) {
    try {
      // Construction validates the exact deployment-bound probe receipt but
      // does not create a paid workspace. Only after that proof is fresh may
      // system-held jobs return to the dispatch queue.
      await configuredCloudWorkspaceProviderForCurrentTriggerDeployment(process.env, runtimeAttestation);
      const resumed = await convexMutation("jobs:resumeCloudWorkspaceBlocks", { limit: 8 });
      cloudWorkspaceResumed = Number(resumed?.resumed?.length ?? 0);
    } catch {
      /* an unavailable provider remains one system hold, never a retry loop */
    }
  }
  try {
    const reaped: any = await convexMutation("jobs:reapStale", {});
    recovered = Number(reaped?.requeued?.length ?? 0) + Number(reaped?.releasedDispatches?.length ?? 0);
    abandoned = Number(reaped?.abandoned?.length ?? 0);
    expiredCloudWorkspaceHolds = Number(reaped?.expiredCloudWorkspaceHolds?.length ?? 0);
    quarantinedDispatches = Number(reaped?.quarantinedDispatches?.length ?? 0);
    for (const title of reaped?.abandoned ?? [])
      await convexMutation("chatQueue:postAssistant", {
        threadId: await chatThread(),
        text: `I have to be honest, sir — the background job "${title}" kept dying on me and I've stopped retrying it.`,
      }).catch(() => {});
    for (const title of reaped?.quarantinedDispatches ?? [])
      await convexMutation("chatQueue:postAssistant", {
        threadId: await chatThread(),
        text: `I've stopped the background job "${title}" because its worker reservation could not be verified. It is waiting for review; I have not started a replacement.`,
      }).catch(() => {});
    controllerSession = controllerSessionAutonomousWorkStatus(
      await convexQuery("controllerSession:status", {}),
    );
    // A held managed session is a fleet-level prerequisite failure. Starting
    // an incident repair while it is unresolved only spends a specialist
    // attempt to rediscover the identical preflight hold. If the status read
    // itself is unavailable, fail closed for this optional autonomous launch.
    if (controllerSession === "clear") {
      const healer: any = await convexMutation("incidents:claimForRepair", { limit: 2, maxAttempts: 2 });
      repairs = Number(healer?.claims?.length ?? 0);
      for (const inc of healer?.claims ?? []) {
        const repo = inc.app && inc.app !== "jarvis" ? inc.app : "jarvis";
        const protocolV2 = v2AdmissionEnabled();
        const projectAdmission = protocolV2
          ? await observeGitHubProjectSource({ repository: repo, token: process.env.GITHUB_TOKEN || undefined })
          : undefined;
        const originThreadId = await chatThread();
        const missionId = await convexMutation(admissionMutationName("mission"), {
          goal: `Repair ${String(inc.message ?? inc.signature ?? "production incident")}`.slice(0, 500),
          agentCount: 1,
          ...(protocolV2 ? { mode: "single", projectAdmissions: [projectAdmission!] } : {}),
          originThreadId,
          managerAgentId: "jarvis",
          priority: 90,
          risk: "high",
        });
        const task = repairPrompt(inc, repo);
        const repairPolicy = selectCodexWorkPolicy({
          task,
          role: "paul",
          repo: projectAdmission?.repository ?? repo,
          readonly: false,
          risk: "high",
          tools: ["playwright", "context7"],
        });
        const repairJobId = await convexMutation(admissionMutationName("job"), {
          task,
          repo: projectAdmission?.repository ?? repo,
          missionId: String(missionId),
          model: repairPolicy.model,
          reasoningEffort: repairPolicy.reasoningEffort,
          modelReason: `Paul's autonomous repair uses adaptive quality routing; ${repairPolicy.modelReason}`.slice(0, 300),
          agentId: "paul",
          risk: "high",
          priority: 90,
          originThreadId,
          visibility: "system",
          acceptanceCriteria: [
            "Reproduce or evidence the root cause before editing",
            "Implement the smallest safe repair on an isolated branch",
            "Verify the relevant build or live surface and report evidence",
          ],
          incidentId: String(inc.id),
        });
        if (repairJobId) {
          await convexMutation("incidents:linkJob", { id: inc.id, jobId: String(repairJobId) }).catch(() => {});
        }
      }
      for (const esc of healer?.escalations ?? []) {
        await convexMutation("chatQueue:postAssistant", {
          threadId: await chatThread(),
          text: `Sir, I've had two goes at fixing "${String(esc.message).slice(0, 120)}" and it's still misbehaving — this one needs your eyes.`,
        });
        await sendPush("JARVIS needs you", String(esc.message).slice(0, 120), "/", { category: "work" });
      }
    }
  } catch {
    /* recovery must never block fleet dispatch */
  }
  const orphans: any[] = await convexQuery("jobs:cloudWorkspaceOrphans", { olderThan: Date.now() - 5 * 60_000 }).catch(() => []) ?? [];
  await Promise.allSettled(orphans.slice(0, CLOUD_WORKSPACE_CLEANUP_BATCH_SIZE).map(async (orphan) => {
    const providerName = String(orphan.providerName) as HistoricalCloudWorkspaceProviderName;
    try {
      const cleanupProvider = configuredCloudWorkspaceCleanupProvider(process.env, providerName);
      const workspace: CloudWorkspace = {
        provider: cleanupProvider.name,
        providerWorkspaceId: String(orphan.providerWorkspaceId),
        providerSessionId: String(orphan.providerSessionId),
        root: "/workspace/repository",
        createdAt: 0,
      };
      await awaitCloudWorkspaceCleanup(cleanupProvider.terminate(workspace, "orphan"), providerName);
      await convexMutation("jobs:markCloudWorkspaceTerminated", {
        jobId: orphan.jobId, expectedAttempt: Number(orphan.attempt),
        providerWorkspaceId: String(orphan.providerWorkspaceId),
        providerSessionId: String(orphan.providerSessionId),
      });
    } catch (error) {
      const failure = error instanceof CloudWorkspaceError ? error : null;
      await convexMutation("jobs:noteCloudWorkspaceCleanupBlocked", {
        jobId: orphan.jobId, expectedAttempt: Number(orphan.attempt),
        providerWorkspaceId: String(orphan.providerWorkspaceId),
        providerSessionId: String(orphan.providerSessionId),
        code: failure?.code ?? "provider_unavailable",
        reason: failure?.message ?? "persisted provider cleanup failed",
      }).catch(() => false);
    }
  }));
  // Only owner-scheduled saved-trip rows are eligible. The refresher reads the
  // exact Gmail flight/stay identities recorded on those rows; a missing OAuth
  // runtime turns into a visible pending state rather than an inbox-wide scan.
  const appleMapsOfflinePreflights = await refreshAppleMapsOfflinePreflights({
    query: async (path, args) => await convexQuery(path, args),
    mutation: async (path, args) => await convexMutation(path, args),
  }).catch(() => ({ due: 0, refreshed: 0, pending: 0, skipped: 0 }));
  try {
    const due: any[] = (await convexMutation("reminders:due", {})) ?? [];
    for (const reminder of due) {
      const deliveryAttempt = Number(reminder.deliveryAttempt);
      // New Trigger code must not recreate a reminder without the Convex
      // delivery-generation fence.  During a Trigger-first rollout, leave it
      // recoverable until the matching Convex deployment is available.
      if (!Number.isSafeInteger(deliveryAttempt) || deliveryAttempt < 1) continue;
      // The chat row is the durable in-app delivery record.  Its insert and
      // the terminal reminder transition must share the exact lease attempt;
      // otherwise a reaper reclaim can let an old and a new worker speak the
      // same reminder.  Do not publish an external push until this worker has
      // won that transition: a stale reclaimer must be silent everywhere.
      const deliveredInApp = await convexMutation("reminders:deliver", {
        id: reminder._id,
        deliveryAttempt,
        threadId: await chatThread(),
      }).then((result) => result === true).catch(() => false);
      if (!deliveredInApp) continue;
      // Push is intentionally best effort, but only the durable winner emits
      // it. Its stable tag lets device providers coalesce ordinary retries.
      const reminderTag = `reminder-${String(reminder._id).slice(-20)}`;
      await sendPush(
        "⏰ JARVIS reminder",
        String(reminder.text).slice(0, 140),
        "/",
        { tag: reminderTag, topic: reminderTag, ttl: 3600, urgency: "high", category: "reminder" },
      ).catch(() => {});
    }
  } catch {
    /* reminders must never block fleet dispatch */
  }
  await runWatchSweep().catch(() => {});
  return {
    recovered,
    abandoned,
    repairs,
    cloudWorkspaceResumed,
    expiredCloudWorkspaceHolds,
    quarantinedDispatches,
    browserErrandsReaped,
    controllerSession,
    appleMapsOfflinePreflights,
    migration,
  };
}

