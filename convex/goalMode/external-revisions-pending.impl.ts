import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

export const externalRevisionsPending = query({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const rows = await ctx.db
      .query("missionRuntime")
      .withIndex("by_external_revision", (q: any) => q.eq("externalRevisionRequested", "pending"))
      .order("asc")
      .take(50);
    const candidates = rows.filter((mission: any) =>
      mission.mode === "goal" &&
      mission.externalKind === "app-factory" &&
      mission.externalRunId &&
      (mission.status === "running" || (mission.status === "needs_input" && mission.phase === "blocked")),
    );
    const missions = await Promise.all(candidates.map((activity: any) => ctx.db.get(activity.missionId)));
    return missions
      .filter((mission: any) => mission?.validation?.verdict === "refine" && mission.externalRevisionRequested === "pending")
      .map((mission: any) => ({
        id: mission._id,
        externalRunId: mission.externalRunId,
        wave: Number(mission.externalRevisionWave ?? 0),
        validation: mission.validation,
        externalActionFailures: mission.externalActionFailures ?? 0,
      }));
  },
});

