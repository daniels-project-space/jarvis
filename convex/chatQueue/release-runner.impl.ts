import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { RUNNER_KEY } from "./browser-errand-id-re.impl";

export const releaseRunner = mutation({
  args: { runnerId: v.string(), workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db
      .query("ui")
      .withIndex("by_key", (q: any) => q.eq("key", RUNNER_KEY))
      .first();
    if (row?.value !== a.runnerId) {
      return { released: false, pendingMessageId: null, pendingThreadId: null, pendingDispatchEpoch: null };
    }
    // Lease retirement and the pending check must be one transaction. If a
    // message was admitted before this delete, the retiring worker launches a
    // replacement; if admission happens after it, Vercel observes no runner
    // and launches one itself. There is no warm-snapshot gap where neither acts.
    await ctx.db.delete(row._id);
    const pending = await ctx.db
      .query("chatMessages")
      .withIndex("by_status", (q: any) => q.eq("status", "pending"))
      .first();
    return {
      released: true,
      pendingMessageId: pending?._id ?? null,
      pendingThreadId: pending?.threadId ?? null,
      pendingDispatchEpoch: pending ? Number(pending.dispatchEpoch ?? 0) : null,
    };
  },
});

