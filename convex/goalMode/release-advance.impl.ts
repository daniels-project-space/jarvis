import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { ownsAdvanceLease } from "./terminal.impl";

export const releaseAdvance = mutation({
  args: {
    id: v.id("missions"),
    expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.optional(v.string()),
    advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()),
    error: v.string(),
    delayMs: v.optional(v.number()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission = await ctx.db.get(args.id);
    if (!mission || mission.mode !== "goal" || Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt || !ownsAdvanceLease(mission, args)) return false;
    const delay = Math.max(10_000, Math.min(30 * 60_000, args.delayMs ?? 60_000));
    await patchMissionWithRuntime(ctx, mission, {
      advanceLeaseUntil: Date.now() + delay,
      advanceLeaseHeartbeatAt: Date.now(),
      failureReason: `Temporary Goal Mode integration error: ${args.error.slice(0, 800)}`,
      updatedAt: Date.now(),
    });
    return true;
  },
});

