import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { RUNNER_KEY } from "./browser-errand-id-re.impl";

export const runnerLease = query({
  args: { ...actorAuthArgs },
  handler: async (ctx, a) => {
    await requireActor(ctx, a);
    const row = await ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", RUNNER_KEY))
      .first();
    return row ? { runnerId: row.value, updatedAt: row.updatedAt } : null;
  },
});

