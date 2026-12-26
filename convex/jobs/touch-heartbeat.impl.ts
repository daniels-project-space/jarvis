import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { jobRuntimeFor } from "../controlPlane";
import { attemptFor, claimedDispatchReceiptForRow } from "./dispatch-lease-ms.impl";
import { heartbeatProtocolRollout } from "./ensure-attempt.impl";

// Trigger grants a worker thirty minutes. Add one normal stale sweep so an
// old worker that was already live at cutover can checkpoint or terminate
// before its legacy no-ID liveness path closes.
const LEGACY_HEARTBEAT_DRAIN_MS = 35 * 60 * 1000;

// Liveness is intentionally a different fenced operation from progress. It
// is cheap enough to send every thirty seconds and proves only that the exact
// Trigger run is alive; it never invents causal progress evidence.
export const touchHeartbeat = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    workerRunId: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const job = await ctx.db.get(a.jobId);
    if (!job || job.status !== "running" || (job.attempt ?? 1) !== a.expectedAttempt) return false;
    const runtime = await jobRuntimeFor(ctx, a.jobId);
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!runtime || !attempt || attempt.status !== "running") return false;
    const now = Date.now();
    // The marker is bound to the current attempt. A legacy no-ID heartbeat is
    // allowed only for the finite drain after a V2 worker becomes available;
    // every later claim has to prove its exact Trigger run.
    const requiresExactFence = attempt.heartbeatProtocolVersion === 2 || typeof a.workerRunId === "string";
    if (requiresExactFence && (typeof a.workerRunId !== "string"
      || job.workerRunId !== a.workerRunId
      || !await claimedDispatchReceiptForRow(ctx, job, a.workerRunId))) return false;
    if (!requiresExactFence) {
      const rollout = await heartbeatProtocolRollout(ctx);
      if (rollout && now > Number(rollout.activatedAt) + LEGACY_HEARTBEAT_DRAIN_MS) return false;
    }
    await ctx.db.patch(runtime._id, { heartbeatAt: now, updatedAt: now });
    // Attempt rows are immutable evidence except for causal/terminal updates;
    // runtime owns the compact liveness clock used by the five-minute reaper.
    return true;
  },
});

