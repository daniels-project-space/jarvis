import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireActor } from "../controlAuth";
import { deleteTurnEphemera, releaseGuestTurn, settleSession } from "./browser-errand-id-re.impl";

export const finalize = mutation({
  args: {
    messageId: v.id("chatMessages"),
    threadId: v.string(),
    status: v.union(v.literal("done"), v.literal("error")),
    finalText: v.optional(v.string()),
    model: v.optional(v.string()),
    authTokenHash: v.optional(v.string()),
    workerToken: v.optional(v.string()),
    claimToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    await requireActor(ctx, a);
    // Transport ambiguity guard: if a finalize APPLIED but its HTTP response
    // was lost, the route's catch used to wipe the delivered answer and
    // requeue — Daniel then heard a second, reworded reply minutes later.
    const ex = await ctx.db.get(a.messageId);
    if (!ex || ex.role !== "assistant") return false;
    if (ex.claimToken && a.claimToken !== ex.claimToken) return false;
    if (ex.status === "done")
      return (
        a.status === "done" &&
        (a.finalText === undefined || a.finalText === ex.text)
      );
    if (ex.status !== "streaming") return false;
    const patch: Record<string, unknown> = {
      status: a.status,
      lastProgressAt: Date.now(),
    };
    if (a.finalText !== undefined) patch.text = a.finalText;
    if (a.model) patch.model = a.model;
    await ctx.db.patch(a.messageId, patch);
    if (ex.parentMessageId) {
      const parent = await ctx.db.get(ex.parentMessageId);
      if (parent?.role === "user") {
        await ctx.db.patch(parent._id, {
          status: a.status,
          lastProgressAt: Date.now(),
        });
        await releaseGuestTurn(ctx, parent);
        await deleteTurnEphemera(ctx, parent._id);
      }
    }
    await settleSession(ctx, a.threadId);
    return true;
  },
});

