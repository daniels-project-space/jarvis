import { v } from "convex/values";
import { query } from "../_generated/server";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { publicFile } from "./ingest-claim-stale-ms.impl";

export const listLibrary = query({
  args: { limit: v.optional(v.number()), ...viewerAuthArgs },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const limit = Math.min(100, Math.max(1, Math.floor(args.limit ?? 60)));
    const rows = await ctx.db
      .query("files")
      .withIndex("by_library_updated", (q) => q.eq("libraryVisible", true))
      .order("desc")
      .take(limit);
    return rows.map(publicFile);
  },
});

