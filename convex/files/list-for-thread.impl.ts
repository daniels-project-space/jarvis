import { v } from "convex/values";
import { query } from "../_generated/server";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { ownerThread, publicFile } from "./ingest-claim-stale-ms.impl";

export const listForThread = query({
  args: { threadId: v.optional(v.string()), limit: v.optional(v.number()), ...viewerAuthArgs },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const threadId = ownerThread(args.threadId);
    const limit = Math.min(100, Math.max(1, Math.floor(args.limit ?? 60)));
    const links = await ctx.db
      .query("threadFiles")
      .withIndex("by_thread_updated", (q) => q.eq("threadId", threadId))
      .order("desc")
      .take(limit);
    const rows = await Promise.all(links.map((link) => ctx.db.get(link.fileId)));
    return rows.flatMap((row, index) => row && row.libraryVisible !== false && row.status !== "deleted"
      ? [{ ...publicFile(row), pinned: links[index].pinned }]
      : []);
  },
});

