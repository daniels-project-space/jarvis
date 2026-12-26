import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { GIT_OID, appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor } from "./dispatch-lease-ms.impl";

// The sandbox adapter confirms (never assigns) the exact source authority
// observed before enqueue and checked out before Codex starts.
export const bindWorkspaceSource = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), workerRunId: v.string(),
    authorityDigest: v.optional(v.string()), sourceBranch: v.string(), sourceHeadSha: v.string(),
    checkoutHeadSha: v.optional(v.string()), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    const row = await ctx.db.get(args.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== args.expectedAttempt
      || row.workerRunId !== args.workerRunId || !/^[a-zA-Z0-9._/-]{1,240}$/.test(args.sourceBranch)
      || !/^[0-9a-f]{40,64}$/i.test(args.sourceHeadSha)) return false;
    if (!await attemptExecutionAuthorityFor(ctx, row, args.expectedAttempt, args.authorityDigest)) return false;
    const attempt = await attemptFor(ctx, args.jobId, args.expectedAttempt);
    const checkoutHeadSha = args.checkoutHeadSha ?? args.sourceHeadSha;
    if (!GIT_OID.test(checkoutHeadSha)) return false;
    if (attempt?.parentAttempt !== undefined && (!GIT_OID.test(String(attempt.parentCheckpointHeadSha ?? ""))
      || attempt.parentCheckpointHeadSha !== checkoutHeadSha)) return false;
    if (row.sourceHeadSha !== args.sourceHeadSha || row.sourceBranch !== args.sourceBranch) return false;
    if (attempt) await ctx.db.patch(attempt._id, { sourceHeadSha: args.sourceHeadSha, workspaceBaseSha: checkoutHeadSha, lastEventAt: Date.now() });
    await appendAttemptEvidence(ctx, row, "workspace_source_bound", `Sandbox source bound to ${args.sourceBranch}@${args.sourceHeadSha}`, {
      stage: "starting", evidenceKind: "workspace", eventKey: `workspace-source:${args.expectedAttempt}:${args.sourceHeadSha}`,
      data: { sourceBranch: args.sourceBranch, sourceHeadSha: args.sourceHeadSha, workerBranch: row.workerBranch },
    });
    return true;
  },
});

