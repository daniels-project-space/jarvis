import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { jobRuntimeFor } from "../controlPlane";

export const executionState = query({
  args: { jobId: v.id("jobs"), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    await requireViewer(ctx, a);
    return (await jobRuntimeFor(ctx, a.jobId))?.status ?? "missing";
  },
});

