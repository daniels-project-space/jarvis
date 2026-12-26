import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

export const externalControlsPending = query({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const groups = await Promise.all(
      ["pause", "resume", "retry"].map((action) =>
        ctx.db
          .query("missionRuntime")
          .withIndex("by_external_control", (q: any) => q.eq("externalControlRequested", action))
          .order("asc")
          .take(50),
      ),
    );
    return groups.flat()
      .filter((mission: any) => mission.mode === "goal" && mission.externalKind === "app-factory" && mission.externalRunId)
      .map((mission: any) => ({
        id: mission.missionId,
        externalRunId: mission.externalRunId,
        action: mission.externalControlRequested,
        externalActionFailures: mission.externalActionFailures ?? 0,
      }));
  },
});

