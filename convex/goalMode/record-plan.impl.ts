import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { ownsAdvanceLease, recordMissionEvent } from "./terminal.impl";

// Exact pre-v2 worker contract. It can drain/park historical planning work,
// but is categorically unable to mutate an admitted v2 mission.
export const recordPlan = mutation({
  args: {
    id: v.id("missions"), expectedAdvanceAttempt: v.number(),
    advanceLeaseOwner: v.optional(v.string()), advanceLeaseToken: v.optional(v.string()),
    advanceLeaseVersion: v.optional(v.number()), plan: v.any(),
    externalRun: v.optional(v.object({ kind: v.string(), id: v.string(), slug: v.optional(v.string()) })),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const mission: any = await ctx.db.get(args.id);
    if (!mission || mission.admissionProtocolVersion === 2) {
      return { advanced: false, stale: true, held: mission?.admissionProtocolVersion !== 2 };
    }
    if (Number(mission.advanceAttempt ?? 0) !== args.expectedAdvanceAttempt || !ownsAdvanceLease(mission, args)) {
      return { advanced: false, stale: true };
    }
    await patchMissionWithRuntime(ctx, mission, {
      status: "needs_input", phase: "protocol_hold", protocolHoldReason: "protocol_v1_worker_held",
      failureReason: "Legacy planner output held; it cannot mint v2 project or execution authority",
      advanceLeaseUntil: undefined, updatedAt: Date.now(),
    });
    await recordMissionEvent(ctx, String(mission._id), "protocol_hold",
      "Legacy planner output held without materializing work", "protocol_hold", Number(mission.percent ?? 3),
      { reason: "protocol_v1_worker_held" });
    return { advanced: false, stale: false, held: true, reason: "protocol_v1_worker_held" };
  },
});

