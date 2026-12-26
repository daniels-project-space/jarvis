import { v } from "convex/values";
import { query } from "../_generated/server";
import { paginationOptsValidator } from "convex/server";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { ownerThread, publicFile } from "./ingest-claim-stale-ms.impl";

export const paginatedForThread = query({
  args: {
    threadId: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
    search: v.optional(v.string()),
    ...viewerAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const threadId = ownerThread(args.threadId);
    const search = args.search?.trim().slice(0, 160) ?? "";
    if (search) {
      // Search indexes cannot join. Advance a standard global search cursor,
      // then retain only rows linked to this chat. Sparse pages are valid and
      // the cursor still guarantees older matches remain reachable.
      const result = await ctx.db
        .query("files")
        .withSearchIndex("search_metadata", (q) => q.search("searchText", search).eq("libraryVisible", true))
        .paginate(args.paginationOpts);
      const links = await Promise.all(result.page.map((row) => ctx.db
        .query("threadFiles")
        .withIndex("by_thread_file", (q) => q.eq("threadId", threadId).eq("fileId", row._id))
        .first()));
      return {
        ...result,
        page: result.page.flatMap((row, index) => links[index]
          ? [{ ...publicFile(row), pinned: Boolean(links[index]?.pinned) }]
          : []),
      };
    }
    const result = await ctx.db
      .query("threadFiles")
      .withIndex("by_thread_updated", (q) => q.eq("threadId", threadId))
      .order("desc")
      .paginate(args.paginationOpts);
    const rows = await Promise.all(result.page.map((link) => ctx.db.get(link.fileId)));
    return {
      ...result,
      page: rows.flatMap((row, index) => row && row.libraryVisible !== false && row.status !== "deleted"
        ? [{ ...publicFile(row), pinned: result.page[index].pinned }]
        : []),
    };
  },
});

