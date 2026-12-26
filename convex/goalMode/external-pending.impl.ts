import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

export const externalPending = query({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const groups = await Promise.all(
      ["running", "needs_input"].map((status) =>
        ctx.db.query("missionRuntime").withIndex("by_status", (q: any) => q.eq("status", status)).order("asc").take(100),
      ),
    );
    return groups.flat()
      .filter((mission: any) => {
        if (mission.mode !== "goal" || !mission.externalRunId) return false;
        if (mission.externalControlRequested || mission.externalRevisionRequested) return false;
        if (mission.phase === "building" || mission.phase === "factory approval") return true;
        return mission.phase === "blocked" && mission.externalStatus !== "shipped";
      })
      .map((mission: any) => ({
        id: mission.missionId,
        goal: mission.goal,
        status: mission.status,
        phase: mission.phase,
        externalKind: mission.externalKind,
        externalRunId: mission.externalRunId,
        externalSlug: mission.externalSlug,
        externalStatus: mission.externalStatus,
        externalStage: mission.externalStage,
        externalPollFailures: mission.externalPollFailures ?? 0,
      }));
  },
});

