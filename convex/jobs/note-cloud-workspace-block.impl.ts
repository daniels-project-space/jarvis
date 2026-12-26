import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime } from "../controlPlane";
import { appendAttemptEvidence, attemptExecutionAuthorityFor } from "./dispatch-lease-ms.impl";

export const noteCloudWorkspaceBlock = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), authorityDigest: v.optional(v.string()),
    code: v.string(), reason: v.string(), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)) return false;
    const now = Date.now();
    await patchJobWithRuntime(ctx, row, {
      providerRunState: "blocked", providerObservedAt: now,
      cloudWorkspaceBlockCode: a.code.slice(0, 80),
      stage: "cloud blocked", progress: `cloud workspace blocked · ${a.code.slice(0, 80)}`,
    });
    await appendAttemptEvidence(ctx, row, "cloud_workspace_blocked", a.reason.slice(0, 500), {
      stage: "cloud blocked", evidenceKind: "checkpoint", eventKey: `cloud-blocked:${a.expectedAttempt}:${a.code.slice(0, 80)}`,
      data: { code: a.code.slice(0, 80) },
    });
    return true;
  },
});

