import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { patchJobWithRuntime } from "../controlPlane";
import { WORK_ORDER_MACHINE_RUNTIME, WORK_ORDER_MACHINE_TEMPLATE } from "../../src/lib/work-order-revision";
import { GIT_OID, appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor } from "./dispatch-lease-ms.impl";

export const bindCloudWorkspace = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), workerRunId: v.string(),
    authorityDigest: v.optional(v.string()),
    providerName: v.union(v.literal("e2b"), v.literal("sandbox0"), v.literal("vercel"), v.literal("cloudflare")),
    providerWorkspaceId: v.string(), providerSessionId: v.string(), workerToken: v.optional(v.string()),
    baseSha: v.string(), runtime: v.string(), lockfileDigest: v.string(), template: v.string(),
    sourceArchiveDigest: v.string(), sourceArchiveBytes: v.number(),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || row.workerRunId !== a.workerRunId || !attempt || attempt.status !== "running"
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)
      || !a.providerWorkspaceId || !a.providerSessionId || a.providerWorkspaceId === a.providerSessionId
      || !GIT_OID.test(a.baseSha) || (attempt.workspaceBaseSha && attempt.workspaceBaseSha !== a.baseSha)
      || a.runtime !== WORK_ORDER_MACHINE_RUNTIME || a.template !== WORK_ORDER_MACHINE_TEMPLATE
      || !/^[0-9a-f]{64}$/.test(a.lockfileDigest) || !/^[0-9a-f]{64}$/.test(a.sourceArchiveDigest)
      || !a.runtime || a.runtime.length > 120 || !a.template || a.template.length > 240
      || !Number.isSafeInteger(a.sourceArchiveBytes) || a.sourceArchiveBytes < 0 || a.sourceArchiveBytes > 25 * 1024 * 1024) return false;
    if (attempt.providerWorkspaceId || attempt.providerSessionId) {
      return attempt.providerName === a.providerName
        && attempt.providerWorkspaceId === a.providerWorkspaceId
        && attempt.providerSessionId === a.providerSessionId
        && attempt.workspaceBaseSha === a.baseSha
        && attempt.workspaceRuntime === a.runtime
        && attempt.workspaceLockfileDigest === a.lockfileDigest
        && attempt.workspaceTemplate === a.template
        && attempt.sourceArchiveDigest === a.sourceArchiveDigest
        && attempt.sourceArchiveBytes === a.sourceArchiveBytes;
    }
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      providerName: a.providerName,
      providerWorkspaceId: a.providerWorkspaceId.slice(0, 240),
      providerSessionId: a.providerSessionId.slice(0, 240),
      providerCreatedAt: now,
      cloudWorkspaceCleanupEligible: true,
      workspaceBaseSha: a.baseSha,
      workspaceRuntime: a.runtime.slice(0, 120),
      workspaceLockfileDigest: a.lockfileDigest,
      workspaceTemplate: a.template.slice(0, 240),
      sourceArchiveDigest: a.sourceArchiveDigest,
      sourceArchiveBytes: a.sourceArchiveBytes,
      lastEventAt: now,
    });
    await patchJobWithRuntime(ctx, row, { providerRunState: "workspace_bound", providerObservedAt: now });
    await appendAttemptEvidence(ctx, row, "cloud_workspace_bound", `${a.providerName} cloud workspace bound`, {
      stage: "starting", evidenceKind: "workspace", eventKey: `cloud-workspace:${a.expectedAttempt}:${a.providerName}`,
      data: { provider: a.providerName, workspaceId: a.providerWorkspaceId.slice(0, 80), sessionId: a.providerSessionId.slice(0, 80) },
    });
    return true;
  },
});

