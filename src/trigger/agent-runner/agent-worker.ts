import { metadata, schedules, task } from "@trigger.dev/sdk/v3";
import { wakeAgentFleet } from "../../lib/agent-fleet-dispatch";
import { runMissionSupervisorDeadmanSweep } from "../mission-supervisor";
import { BACKGROUND_CONCURRENCY_LIMIT, BACKGROUND_QUEUE } from "../../lib/work-scheduler";
import type { TriggerAgentMachinePreset } from "../../lib/trigger-machine";
import { AGENT_WORKER_MAX_DURATION_SECONDS, AGENT_WORKER_SOFT_DEADLINE_MS, handoffCompletedAgentWorker } from "./agent-worker-max-duration-seconds";
import type { AgentWorkerPayload } from "./agent-worker-payload";
import { convexMutation } from "./convex-url";
import { runAgentHarness } from "./run-agent-harness";
import { runAgentMaintenance } from "./run-agent-maintenance";

export const agentWorker = task({
  id: "jarvis-agent-worker",
  machine: "medium-1x",
  retry: {
    maxAttempts: 2,
    outOfMemory: { machine: "medium-2x" },
  },
  queue: { name: BACKGROUND_QUEUE, concurrencyLimit: BACKGROUND_CONCURRENCY_LIMIT },
  maxDuration: AGENT_WORKER_MAX_DURATION_SECONDS,
  run: async (payload: AgentWorkerPayload, { ctx }) => {
    // Convex deploys first. If a Trigger-first deploy races an older Convex
    // schema, leave the existing compatibility bridge in place until this
    // deployment can prove V2 availability on its next run.
    await convexMutation("jobs:activateHeartbeatProtocolV2", {
      triggerDeploymentVersion: typeof ctx.deployment?.version === "string"
        ? ctx.deployment.version
        : undefined,
    }).catch(() => null);
    metadata
      .set("status", "claiming")
      .set("stage", "claiming")
      .set("percent", 1)
      .set("jobId", payload.jobId)
      .set("reason", String(payload.reason ?? "work-available").slice(0, 160));
    const result = await runAgentHarness({
      reservation: {
        ...payload,
        workerRunId: ctx.run.id,
        triggerObservedMachinePreset: ctx.machine.name as TriggerAgentMachinePreset,
        triggerPlatformAttempt: ctx.attempt.number,
      },
      runtimeAttestation: { triggerDeploymentVersion: ctx.deployment?.version },
      workerDeadlineAt: Date.now() + AGENT_WORKER_SOFT_DEADLINE_MS,
      onProgress: (progress) => {
        metadata
          .set("status", "running")
          .set("jobId", progress.jobId)
          .set("missionId", progress.missionId ?? null)
          .set("agentId", progress.agentId ?? null)
          .set("stage", progress.stage ?? "working")
          .set("percent", progress.percent ?? 0)
          .set("progress", progress.progress.slice(0, 400));
        if (progress.log) metadata.set("logTail", progress.log.slice(-12_000));
      },
    });
    const deferred = "error" in result && Boolean(result.error);
    const superseded = "stale" in result && result.stale === true;
    metadata
      .set("status", deferred ? "deferred" : superseded ? "superseded" : "complete")
      .set("stage", deferred ? "queued" : superseded ? "superseded" : "complete")
      .set("percent", result.processed ? 100 : 0);
    await metadata.flush();
    const handoff = await handoffCompletedAgentWorker(payload.jobId);
    return { ...result, ...handoff, runtime: "trigger", runId: ctx.run.id };
  },
});

// The fleet controller is intentionally cheap and always available. It never
// runs Codex itself; it repairs leases, performs bounded housekeeping and fans
// runnable jobs into independent workers.
export const agentFleetSupervisor = schedules.task({
  id: "jarvis-agent-fleet-supervisor",
  // Dispatch reservations expire after two minutes and missing worker
  // heartbeats after five. A minute sweep bounds their durable recovery to one
  // additional minute; this controller never runs a model or workspace.
  cron: "*/1 * * * *",
  machine: "micro",
  queue: { concurrencyLimit: 1 },
  maxDuration: 120,
  run: async (_payload, { ctx }) => {
    // Activate before this scheduler can reserve a fresh worker. Existing
    // versionless claims retain their bounded drain; every new reservation is
    // then claimed only by a V2 worker with an exact run heartbeat fence.
    await convexMutation("jobs:activateHeartbeatProtocolV2", {
      triggerDeploymentVersion: typeof ctx.deployment?.version === "string"
        ? ctx.deployment.version
        : undefined,
    }).catch(() => null);
    const maintenance = await runAgentMaintenance({ triggerDeploymentVersion: ctx.deployment?.version });
    const supervisor = await runMissionSupervisorDeadmanSweep()
      .catch(() => ({ skipped: false, due: 0, dispatched: 0, failed: 1, launches: [] }));
    const dispatched = await wakeAgentFleet("fleet-supervisor").catch(() => false);
    return { maintenance, supervisor, dispatched, runtime: "trigger-fleet" };
  },
});

