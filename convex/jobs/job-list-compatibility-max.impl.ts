import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireViewer, viewerAuthArgs } from "../controlAuth";

export const JOB_LIST_COMPATIBILITY_MAX = 12;

export const JOB_LIST_COMPATIBILITY_DEFAULT = 8;

export function boundedJobListLimit(value: number | undefined): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || Number(value) <= 0) {
    return JOB_LIST_COMPATIBILITY_DEFAULT;
  }
  return Math.min(JOB_LIST_COMPATIBILITY_MAX, Number(value));
}

// Compatibility/briefing summary only. The sole repository caller counts
// statuses, so no task, progress, branch, checkpoint, or credential-adjacent
// fields are read back to the caller.
export const list = query({
  args: { limit: v.optional(v.number()), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    await requireViewer(ctx, a);
    const rows = await ctx.db
      .query("jobRuntime")
      .withIndex("by_createdAt")
      .order("desc")
      .take(boundedJobListLimit(a.limit));
    return rows.map((row: any) => ({ _id: row.jobId, status: row.status }));
  },
});

