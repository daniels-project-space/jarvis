import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { RUNNER_KEY } from "./browser-errand-id-re.impl";

const RUNNER_LEASE_MS = 25_000;

export const touchRunner = mutation({
  args: {
    runnerId: v.string(),
    takeoverFrom: v.optional(v.string()),
    activeMessageId: v.optional(v.id("chatMessages")),
    claimToken: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", RUNNER_KEY))
      .first();
    const validHandoff = Boolean(
      a.takeoverFrom && row?.value === a.takeoverFrom,
    );
    if (
      row &&
      row.value !== a.runnerId &&
      !validHandoff &&
      Date.now() - row.updatedAt < RUNNER_LEASE_MS
    )
      return false;
    const doc = {
      key: RUNNER_KEY,
      type: "lease",
      value: a.runnerId,
      updatedAt: Date.now(),
    };
    if (row) await ctx.db.patch(row._id, doc);
    else await ctx.db.insert("ui", doc);
    if (a.activeMessageId && a.claimToken) {
      const active = await ctx.db.get(a.activeMessageId);
      if (
        active?.status === "streaming" &&
        active.claimToken === a.claimToken
      ) {
        await ctx.db.patch(active._id, { lastProgressAt: Date.now() });
      }
    }
    return true;
  },
});

