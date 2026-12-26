import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { heartbeatProtocolRollout } from "./ensure-attempt.impl";

export const HEARTBEAT_PROTOCOL_ROLLOUT = "fenced-heartbeats-v2";

// A new Trigger deployment announces the fenced heartbeat protocol before it
// claims or schedules work. The record is deliberately one-way: it converts
// the old permissive bridge into a bounded drain for workers already running,
// without requiring a coordinated stop-the-world deployment.
export const activateHeartbeatProtocolV2 = mutation({
  args: {
    triggerDeploymentVersion: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const existing = await heartbeatProtocolRollout(ctx);
    if (existing) return {
      activated: false,
      activatedAt: existing.activatedAt,
      protocolVersion: existing.protocolVersion,
    };
    const now = Date.now();
    const deploymentVersion = a.triggerDeploymentVersion?.trim().slice(0, 160);
    await ctx.db.insert("workerProtocolRollouts", {
      key: HEARTBEAT_PROTOCOL_ROLLOUT,
      protocolVersion: 2,
      activatedAt: now,
      activatedByDeploymentVersion: deploymentVersion || undefined,
      updatedAt: now,
    });
    return { activated: true, activatedAt: now, protocolVersion: 2 as const };
  },
});

