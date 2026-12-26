import { v } from "convex/values";
import { query } from "../_generated/server";
import { paginationOptsValidator } from "convex/server";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { publicFile } from "./ingest-claim-stale-ms.impl";

const libraryReviewFilter = v.union(
  v.literal("favorite"),
  v.literal("review_remove"),
);

export const paginatedLibrary = query({
  args: {
    paginationOpts: paginationOptsValidator,
    search: v.optional(v.string()),
    reviewState: v.optional(libraryReviewFilter),
    ...viewerAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const search = args.search?.trim().slice(0, 160) ?? "";
    const result = search
      ? await ctx.db
          .query("files")
          .withSearchIndex("search_metadata", (q) => {
            const filter = q.search("searchText", search).eq("libraryVisible", true);
            return args.reviewState ? filter.eq("reviewState", args.reviewState) : filter;
          })
          .paginate(args.paginationOpts)
      : args.reviewState
        ? await ctx.db
            .query("files")
            .withIndex("by_library_review_updated", (q) => q.eq("libraryVisible", true).eq("reviewState", args.reviewState))
            .order("desc")
            .paginate(args.paginationOpts)
        : await ctx.db
            .query("files")
            .withIndex("by_library_updated", (q) => q.eq("libraryVisible", true))
            .order("desc")
            .paginate(args.paginationOpts);
    return { ...result, page: result.page.map(publicFile) };
  },
});

