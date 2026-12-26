import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireViewer, viewerAuthArgs } from "../controlAuth";

export const byMission = query({
  args: { missionId: v.id("missions"), ...viewerAuthArgs },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    return await ctx.db.query("integrationAttempts")
      .withIndex("by_mission_generation", (q: any) => q.eq("missionId", args.missionId)).take(100);
  },
});

