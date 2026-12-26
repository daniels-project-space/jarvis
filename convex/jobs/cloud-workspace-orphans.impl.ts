import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";

const CLOUD_WORKSPACE_ORPHAN_PER_STATUS_LIMIT = 12;

const CLOUD_WORKSPACE_ORPHAN_LIMIT = 24;

const CLOUD_WORKSPACE_LEGACY_PER_PROVIDER_LIMIT = 2;

const TERMINAL_CLOUD_WORKSPACE_STATUSES = ["checkpointed", "paused", "cancelled", "done", "error", "needs_input"] as const;

// bindCloudWorkspace has only ever accepted these providers. Keep a small
// migration lane for pre-marker attempts without reopening a table-wide scan.
const CLOUD_WORKSPACE_PROVIDER_NAMES = ["e2b", "sandbox0", "vercel", "cloudflare", "daytona"] as const;

export const cloudWorkspaceOrphans = query({
  args: { olderThan: v.number(), workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const now = Date.now();
    const markedPages = await Promise.all(TERMINAL_CLOUD_WORKSPACE_STATUSES.map(async (status) =>
      await ctx.db.query("workAttempts")
        .withIndex("by_cloud_workspace_cleanup_status", (q: any) => q
          .eq("cloudWorkspaceCleanupEligible", true)
          .eq("status", status)
          .eq("providerTerminatedAt", undefined)
          .lte("cleanupNextRetryAt", now))
        .filter((q: any) => q.and(
          q.lte(q.field("progressAt"), a.olderThan),
          q.neq(q.field("providerName"), undefined),
          q.neq(q.field("providerWorkspaceId"), undefined),
          q.neq(q.field("providerSessionId"), undefined),
        ))
        .take(CLOUD_WORKSPACE_ORPHAN_PER_STATUS_LIMIT),
    ));
    // Pre-marker attempts are limited to the historical provider names and
    // migrate into the indexed lane on their first failed cleanup. This keeps
    // old stranded workspaces recoverable without allowing ordinary terminal
    // workAttempts to consume the cleanup read budget.
    const legacyPages = await Promise.all(CLOUD_WORKSPACE_PROVIDER_NAMES.map(async (providerName) =>
      await ctx.db.query("workAttempts")
        .withIndex("by_provider_termination_cleanup_retry", (q: any) => q
          .eq("providerName", providerName)
          .eq("providerTerminatedAt", undefined)
          .lte("cleanupNextRetryAt", now))
        .filter((q: any) => q.and(
          q.eq(q.field("cloudWorkspaceCleanupEligible"), undefined),
          q.lte(q.field("progressAt"), a.olderThan),
          q.neq(q.field("providerWorkspaceId"), undefined),
          q.neq(q.field("providerSessionId"), undefined),
          q.or(...TERMINAL_CLOUD_WORKSPACE_STATUSES.map((status) => q.eq(q.field("status"), status))),
        ))
        .take(CLOUD_WORKSPACE_LEGACY_PER_PROVIDER_LIMIT),
    ));
    const rows = [...markedPages.flat(), ...legacyPages.flat()];
    return [...new Map(rows.map((row: any) => [String(row._id), row])).values()]
      .sort((left: any, right: any) =>
        Number(left.cleanupNextRetryAt ?? left.progressAt) - Number(right.cleanupNextRetryAt ?? right.progressAt))
      .slice(0, CLOUD_WORKSPACE_ORPHAN_LIMIT)
      .map((row) => ({
        jobId: row.jobId, attempt: row.attempt, providerName: row.providerName,
        providerWorkspaceId: row.providerWorkspaceId, providerSessionId: row.providerSessionId,
      }));
  },
});

