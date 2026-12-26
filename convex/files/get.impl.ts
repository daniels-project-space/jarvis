import { v } from "convex/values";
import { query } from "../_generated/server";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { publicFile } from "./ingest-claim-stale-ms.impl";

export const get = query({
  args: { fileId: v.id("files"), ...viewerAuthArgs },
  handler: async (ctx, args) => {
    await requireViewer(ctx, args);
    const row = await ctx.db.get(args.fileId);
    return row && row.status !== "deleted" ? publicFile(row) : null;
  },
});

