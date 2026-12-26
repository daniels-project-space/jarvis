import { idempotencyKeys, task, tasks } from "@trigger.dev/sdk/v3";
import { MISSION_SUPERVISOR_TICK_TASK_ID, type MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import { runSupervisorPlanningNetwork } from "../../mastra/mission-supervisor-network";
import { createCodexSubscriptionLanguageModel } from "../../mastra/codex-subscription-model";
import { missionSupervisorRolloutMode } from "../../lib/mission-supervisor-orchestration";
import { wakeAgentFleet } from "../../lib/agent-fleet-dispatch";
import { runMissionSupervisorSweep, runMissionSupervisorTick } from "./run-mission-supervisor-tick";
import type { SupervisorConvexClientOptions } from "./run-mission-supervisor-tick";
import { MISSION_SUPERVISOR_CONCURRENCY_LIMIT, MISSION_SUPERVISOR_MAX_DUE, MISSION_SUPERVISOR_QUEUE } from "./mission-supervisor-queue";
import type { MissionSupervisorRunContext, MissionSupervisorSweepDependencies, MissionSupervisorTickDependencies } from "./mission-supervisor-queue";
import { SupervisorRuntimeError, parseWithCode } from "./max-jobs";
import { freshLeaseToken } from "./canonical-supervisor-digest";
import { runJarvisReceiptSynthesis, runJarvisRecovery } from "./run-jarvis-receipt-synthesis";
import { rolloutQuarantineSchema } from "./snapshot-job-schema";

export function createSupervisorConvexClient(
  options: SupervisorConvexClientOptions = {},
): MissionSupervisorTickDependencies["convex"] {
  const configuredUrl =
    options.url ??
    process.env.CONVEX_URL ??
    process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!configuredUrl) {
    throw new SupervisorRuntimeError(
      "convex_url_missing",
      "CONVEX_URL is not configured",
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(configuredUrl);
  } catch {
    throw new SupervisorRuntimeError(
      "convex_url_invalid",
      "CONVEX_URL is invalid",
    );
  }
  if (
    parsedUrl.protocol !== "https:" ||
    parsedUrl.username ||
    parsedUrl.password ||
    (parsedUrl.pathname !== "" && parsedUrl.pathname !== "/") ||
    parsedUrl.search ||
    parsedUrl.hash
  ) {
    throw new SupervisorRuntimeError(
      "convex_url_invalid",
      "CONVEX_URL must be a credential-free HTTPS origin",
    );
  }
  const url = parsedUrl.origin;
  const workerToken = options.workerToken ?? process.env.JARVIS_WORKER_TOKEN;
  const fetcher = options.fetcher ?? fetch;
  if (!workerToken) {
    throw new SupervisorRuntimeError(
      "worker_capability_missing",
      "JARVIS_WORKER_TOKEN is not configured",
    );
  }
  return async (kind, path, args) => {
    let response: Response;
    try {
      response = await fetcher(`${url}/api/${kind}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path,
          args: { ...args, workerToken },
          format: "json",
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new SupervisorRuntimeError(
        "convex_http_failure",
        `Convex ${kind} ${path} failed`,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new SupervisorRuntimeError(
        "convex_http_failure",
        `Convex ${kind} ${path} returned invalid JSON`,
      );
    }
    const envelope = payload as {
      status?: unknown;
      value?: unknown;
    } | null;
    if (
      !response.ok ||
      !envelope ||
      envelope.status !== "success" ||
      !Object.prototype.hasOwnProperty.call(envelope, "value")
    ) {
      throw new SupervisorRuntimeError(
        "convex_http_failure",
        `Convex ${kind} ${path} rejected the request`,
      );
    }
    return envelope.value;
  };
}

function productionTickDependencies(): MissionSupervisorTickDependencies {
  return {
    convex: createSupervisorConvexClient(),
    createLeaseToken: freshLeaseToken,
    createLanguageModel: (tier, turnTimeoutMs) =>
      createCodexSubscriptionLanguageModel({
        modelTier: tier,
        turnTimeoutMs,
      }),
    runPlanningNetwork: (input, options) =>
      runSupervisorPlanningNetwork(input, options),
    runRecovery: runJarvisRecovery,
    runSynthesis: runJarvisReceiptSynthesis,
    scheduleHeartbeat: (callback, delayMs) => {
      const handle = setInterval(callback, delayMs);
      handle.unref?.();
      return handle;
    },
    cancelHeartbeat: (handle) => {
      clearInterval(handle as ReturnType<typeof setInterval>);
    },
  };
}

export async function runMissionSupervisorTickForRollout(
  payload: MissionSupervisorTickPayload,
  runContext: MissionSupervisorRunContext,
  dependenciesFactory: () => MissionSupervisorTickDependencies = productionTickDependencies,
) {
  const mode = missionSupervisorRolloutMode();
  if (mode === "dormant" || mode === "rollback") {
    return { status: "disabled" as const, mode, missionId: payload.missionId };
  }
  const result = await runMissionSupervisorTick(
    payload,
    runContext,
    dependenciesFactory(),
  );
  return handoffCreatedSupervisorJobs(result);
}

export async function handoffCreatedSupervisorJobs(
  result: Awaited<ReturnType<typeof runMissionSupervisorTick>>,
  wakeFleet: (reason: string, fanOut?: number) => Promise<boolean> = wakeAgentFleet,
) {
  if (result.status !== "committed" || result.createdJobIds.length === 0) {
    return result;
  }
  const fleetWoken = await wakeFleet(
    `mission-supervisor:${result.missionId}`,
    result.createdJobIds.length,
  ).catch(() => false);
  return { ...result, fleetWoken };
}

export const missionSupervisorTick = task({
  id: MISSION_SUPERVISOR_TICK_TASK_ID,
  machine: "small-1x",
  queue: {
    name: MISSION_SUPERVISOR_QUEUE,
    concurrencyLimit: MISSION_SUPERVISOR_CONCURRENCY_LIMIT,
  },
  retry: { maxAttempts: 1 },
  maxDuration: 1_800,
  run: async (payload: MissionSupervisorTickPayload, { ctx, signal }) => {
    return runMissionSupervisorTickForRollout(
      payload,
      {
        runId: ctx.run.id,
        deploymentVersion: ctx.deployment?.version,
        signal,
      },
    );
  },
});

function productionSweepDependencies(): MissionSupervisorSweepDependencies {
  return {
    convex: createSupervisorConvexClient(),
    dispatchTick: async (payload, options) => {
      const {
        idempotencyKey,
        idempotencyKeyScope,
        ...dispatchOptions
      } = options;
      const globalIdempotencyKey = await idempotencyKeys.create(
        idempotencyKey,
        { scope: idempotencyKeyScope },
      );
      return await tasks.trigger<typeof missionSupervisorTick>(
        MISSION_SUPERVISOR_TICK_TASK_ID,
        payload,
        {
          ...dispatchOptions,
          idempotencyKey: globalIdempotencyKey,
        },
      );
    },
  };
}

export async function runMissionSupervisorDeadmanSweep(
  dependenciesFactory: () => MissionSupervisorSweepDependencies = productionSweepDependencies,
) {
  const mode = missionSupervisorRolloutMode();
  if (mode === "dormant" || mode === "rollback") {
    const dependencies = dependenciesFactory();
    const quarantine = parseWithCode(
      rolloutQuarantineSchema,
      await dependencies.convex(
        "mutation",
        "missionSupervisor:quarantineDisabledV1",
        { limit: MISSION_SUPERVISOR_MAX_DUE },
      ),
      "rollout_quarantine_invalid",
      "Mission supervisor rollout quarantine response is invalid",
    );
    return {
      mode,
      skipped: true,
      ...quarantine,
      due: 0,
      dispatched: 0,
      failed: 0,
      launches: [],
    };
  }
  return { mode, skipped: false, ...(await runMissionSupervisorSweep(dependenciesFactory())) };
}

