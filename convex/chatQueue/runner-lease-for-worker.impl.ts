import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { RUNNER_KEY } from "./browser-errand-id-re.impl";

export const runnerLeaseForWorker = query({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", RUNNER_KEY))
      .first();
    return row ? { runnerId: row.value, updatedAt: row.updatedAt } : null;
  },
});

