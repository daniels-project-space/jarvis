import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { CHAT_FILE_LIMITS } from "../../src/lib/chat-files";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { deleteTurnEphemera } from "./browser-errand-id-re.impl";

// Wipe a thread (fresh start after maintenance/testing).
export const clearThread = mutation({
  args: { threadId: v.optional(v.string()), ...actorAuthArgs },
  handler: async (ctx, a) => {
    await requireActor(ctx, a);
    const rows = await ctx.db
      .query("chatMessages")
      .withIndex("by_thread", (q: any) =>
        q.eq("threadId", a.threadId ?? "main"),
      )
      .collect();
    for (const r of rows) {
      const provenance = await ctx.db
        .query("messageFiles")
        .withIndex("by_message", (q: any) => q.eq("messageId", r._id))
        .take(CHAT_FILE_LIMITS.maxFilesPerMessage + 1);
      if (provenance.length > CHAT_FILE_LIMITS.maxFilesPerMessage) {
        throw new Error("message file cleanup bound exceeded");
      }
      for (const link of provenance) await ctx.db.delete(link._id);
      await deleteTurnEphemera(ctx, r._id);
      await ctx.db.delete(r._id);
    }
    return rows.length;
  },
});

