import { ConvexClient } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import { FOREGROUND_RUNNER_LEASE_MS } from "../foreground-policy";
import { waitForForegroundLease } from "../foreground-lease";
import { convexMutation } from "./convex-call";

/**
 * A handoff candidate uses Convex's realtime lease row instead of polling. It
 * starts its Codex app-server before this wait; only the row's release (or one
 * bounded stale-lease deadline) permits it to become the next owner.
 */
export function waitForRunnerAvailability(
  client: ConvexClient,
  workerToken: string,
  runnerId: string,
  timeoutMs: number,
): Promise<boolean> {
  return waitForForegroundLease({
    runnerId,
    timeoutMs,
    leaseMs: FOREGROUND_RUNNER_LEASE_MS,
    touch: (id) => convexMutation("chatQueue:touchRunner", { runnerId: id }) as Promise<boolean>,
    subscribe: (observe, onError) => client.onUpdate(
      api.chatQueue.runnerLeaseForWorker,
      { workerToken },
      observe,
      onError,
    ),
  });
}

