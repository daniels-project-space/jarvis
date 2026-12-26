import { z } from "zod";
import { missionSupervisorDispatchIdentity, parseMissionSupervisorTickPayload, type MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import { SupervisorRuntimeError, claimSuccessSchema, parseWithCode, safeBoundedText } from "./max-jobs";
import type { JsonRecord, PreparedDecision, SupervisorLeaseFence } from "./max-jobs";
import { MISSION_SUPERVISOR_MAX_DUE } from "./mission-supervisor-queue";
import type { MissionSupervisorRunContext, MissionSupervisorSweepDependencies, MissionSupervisorTickDependencies, SupervisorDecisionKind } from "./mission-supervisor-queue";
import { exactFence, missionSupervisorLeaseOwner, parseAuthoritativeSnapshot } from "./canonical-supervisor-digest";
import { claimFailureSchema, commitFailureSchema, commitSuccessSchema, dueEntrySchema, releaseResultSchema } from "./snapshot-job-schema";
import { beginLeaseHeartbeat, decide } from "./decide";
import type { LeaseHeartbeat } from "./decide";

function errorCode(error: unknown): string {
  if (error instanceof SupervisorRuntimeError) return error.code;
  if (error instanceof Error && error.name === "AbortError") {
    return "task_cancelled";
  }
  return "bounded_worker_failure";
}

function assertRunContext(
  context: MissionSupervisorRunContext,
): MissionSupervisorRunContext {
  missionSupervisorLeaseOwner(context.runId);
  if (!(context.signal instanceof AbortSignal)) {
    throw new SupervisorRuntimeError(
      "invalid_run_context",
      "Trigger cancellation signal is missing",
    );
  }
  if (
    context.deploymentVersion !== undefined &&
    (typeof context.deploymentVersion !== "string" ||
      context.deploymentVersion.length > 160)
  ) {
    throw new SupervisorRuntimeError(
      "invalid_run_context",
      "Trigger deployment version is invalid",
    );
  }
  return context;
}

function commitArguments(
  fence: SupervisorLeaseFence,
  snapshotDigest: string,
  prepared: PreparedDecision,
  context: MissionSupervisorRunContext,
): JsonRecord {
  return {
    ...fence,
    expectedSnapshotDigest: snapshotDigest,
    decision: prepared.decision,
    rationale: safeBoundedText(
      prepared.rationale,
      1_000,
      "Bounded supervisor decision",
    ),
    ...prepared.metadata,
    triggerRunId: context.runId.slice(0, 160),
    ...(context.deploymentVersion === undefined
      ? {}
      : { deploymentVersion: context.deploymentVersion }),
  };
}

export async function runMissionSupervisorTick(
  rawPayload: unknown,
  rawContext: MissionSupervisorRunContext,
  dependencies: MissionSupervisorTickDependencies,
): Promise<
  | {
      status: "not_claimed";
      missionId: string;
      reason: string;
    }
  | {
      status: "committed";
      missionId: string;
      kind: SupervisorDecisionKind;
      replayed: boolean;
      decisionId: string;
      decisionKey: string;
      resultState: string;
      createdJobIds: string[];
    }
  | {
      status: "released" | "stale";
      missionId: string;
      errorCode: string;
      released: boolean;
      releaseReason?: string;
    }
> {
  const payload = parseMissionSupervisorTickPayload(rawPayload);
  const context = assertRunContext(rawContext);
  const leaseOwner = missionSupervisorLeaseOwner(context.runId);
  const leaseToken = dependencies.createLeaseToken();
  if (!/^[A-Za-z0-9_-]{32,120}$/.test(leaseToken)) {
    throw new SupervisorRuntimeError(
      "invalid_lease_token",
      "Cryptographic lease token is invalid",
    );
  }

  const claim = parseWithCode(
    z.union([claimSuccessSchema, claimFailureSchema]),
    await dependencies.convex(
      "mutation",
      "missionSupervisor:claimV1",
      {
        missionId: payload.missionId,
        leaseOwner,
        leaseToken,
        expectedLeaseVersion: payload.expectedLeaseVersion,
      },
    ),
    "claim_invalid",
    "Mission supervisor claim response is invalid",
  );
  if (!claim.claimed) {
    return {
      status: "not_claimed",
      missionId: payload.missionId,
      reason: claim.reason,
    };
  }

  const fence = exactFence(payload, claim, leaseOwner, leaseToken);
  let heartbeat: LeaseHeartbeat | undefined;
  let heartbeatStopped = false;
  try {
    const { snapshot, request } = parseAuthoritativeSnapshot(claim, payload);
    heartbeat = await beginLeaseHeartbeat(
      fence,
      context.signal,
      dependencies,
    );
    const prepared = await decide(
      payload,
      claim.snapshotDigest,
      snapshot,
      request,
      heartbeat.signal,
      dependencies,
    );
    await heartbeat.stop();
    heartbeatStopped = true;
    heartbeat.assertLive();
    const committed = parseWithCode(
      z.union([commitSuccessSchema, commitFailureSchema]),
      await dependencies.convex(
        "mutation",
        "missionSupervisor:commitV1",
        commitArguments(fence, claim.snapshotDigest, prepared, context),
      ),
      "commit_invalid",
      "Mission supervisor commit response is invalid",
    );
    if (!committed.committed) {
      throw new SupervisorRuntimeError(
        "commit_rejected",
        `Mission supervisor commit was rejected: ${committed.reason}`,
      );
    }
    if (committed.kind !== prepared.decision.kind) {
      throw new SupervisorRuntimeError(
        "commit_invalid",
        "Mission supervisor commit kind does not match",
      );
    }
    return {
      status: "committed",
      missionId: payload.missionId,
      kind: committed.kind,
      replayed: committed.replayed,
      decisionId: committed.decisionId,
      decisionKey: committed.decisionKey,
      resultState: committed.resultState,
      createdJobIds: committed.createdJobIds,
    };
  } catch (error) {
    if (heartbeat && !heartbeatStopped) {
      try {
        await heartbeat.stop();
      } catch (heartbeatFailure) {
        error = heartbeatFailure;
      }
    }
    const boundedCode = errorCode(error);
    let released: z.infer<typeof releaseResultSchema>;
    try {
      released = parseWithCode(
        releaseResultSchema,
        await dependencies.convex(
          "mutation",
          "missionSupervisor:releaseFailureV1",
          { ...fence, errorCode: boundedCode },
        ),
        "release_invalid",
        "Mission supervisor release response is invalid",
      );
    } catch (releaseError) {
      throw new SupervisorRuntimeError(
        "release_failed",
        `Mission supervisor failure release could not be recorded (${errorCode(releaseError)})`,
      );
    }
    return {
      status: released.released ? "released" : "stale",
      missionId: payload.missionId,
      errorCode: boundedCode,
      released: released.released,
      ...("reason" in released && released.reason
        ? { releaseReason: released.reason }
        : {}),
    };
  }
}

export async function runMissionSupervisorSweep(
  dependencies: MissionSupervisorSweepDependencies,
): Promise<{
  due: number;
  dispatched: number;
  failed: number;
  launches: Array<{
    missionId: string;
    dispatched: boolean;
    runId?: string;
  }>;
}> {
  const due = parseWithCode(
    z.array(dueEntrySchema).max(MISSION_SUPERVISOR_MAX_DUE),
    await dependencies.convex(
      "query",
      "missionSupervisor:dueV1",
      { limit: MISSION_SUPERVISOR_MAX_DUE },
    ),
    "due_invalid",
    "Mission supervisor due response is invalid",
  );
  const launches = await Promise.all(
    due.map(async (entry) => {
      const payload: MissionSupervisorTickPayload = {
        protocolVersion: 1,
        missionId: entry.missionId,
        expectedLeaseVersion: entry.expectedLeaseVersion,
        expectedEpoch: entry.epoch,
        expectedDecisionSequence: entry.nextDecisionSequence,
        expectedInputRevision: entry.inputRevision,
      };
      try {
        const handle = await dependencies.dispatchTick(
          payload,
          missionSupervisorDispatchIdentity(payload),
        );
        return {
          missionId: entry.missionId,
          dispatched: true,
          runId: handle.id,
        };
      } catch {
        return { missionId: entry.missionId, dispatched: false };
      }
    }),
  );
  return {
    due: due.length,
    dispatched: launches.filter((launch) => launch.dispatched).length,
    failed: launches.filter((launch) => !launch.dispatched).length,
    launches,
  };
}

export type SupervisorConvexClientOptions = {
  url?: string;
  workerToken?: string;
  fetcher?: typeof fetch;
};

