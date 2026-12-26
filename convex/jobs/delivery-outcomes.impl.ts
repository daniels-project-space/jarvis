import { query } from "../_generated/server";

const DELIVERY_OUTCOMES = new Set([
  "protected_draft", "read_only_complete", "no_change",
  "merged", "blocked", "needs_attention",
]);

export function outcomeAllowed(policy: string, outcome: string) {
  if (!DELIVERY_OUTCOMES.has(outcome)) return false;
  if (outcome === "merged") return policy === "auto_merge";
  if (outcome === "protected_draft") return policy === "manual";
  if (outcome === "read_only_complete") return policy === "read_only";
  return true;
}

export async function openStaleReviewAttention(ctx: any, row: any, now: number) {
  const fingerprint = `delivery-stale-review:${String(row._id)}:${row.attempt ?? 1}`;
  const existing = await ctx.db.query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint)).first();
  if (existing) return existing._id;
  return await ctx.db.insert("attentionItems", {
    fingerprint, project: row.repo, title: "Repository review became stale",
    detail: "The reviewed source, base, or pull request identity changed. Delivery stopped before another write.",
    evidence: [`Job ${String(row._id)}`, `Specialist attempt ${row.attempt ?? 1}`],
    severity: "warning", impact: 80, urgency: 70, confidence: 1,
    actionClass: "ask", status: "open", jobId: String(row._id), createdAt: now, updatedAt: now,
  });
}

export function matchingAppliedEffect(delivery: any, kinds: readonly string[], args: any) {
  const effect = [...(delivery.effects ?? [])].reverse().find((candidate: any) =>
    kinds.includes(String(candidate.effectKind))
    && candidate.observation === "applied"
    && candidate.reviewedHeadSha === delivery.reviewedHeadSha
    && candidate.reviewedBaseSha === delivery.reviewedBaseSha
    && (!args.pullRequestNumber || candidate.pullRequestNumber === args.pullRequestNumber)
  );
  if (!effect) return null;
  if (effect.observedPullRequestHead !== delivery.reviewedHeadSha
    || effect.observedPullRequestBase !== delivery.reviewedBaseSha) return null;
  if (args.pullRequestNumber && effect.pullRequestNumber !== args.pullRequestNumber) return null;
  if (args.pullRequestUrl && effect.pullRequestUrl !== args.pullRequestUrl) return null;
  if (args.pullRequestNodeId && effect.pullRequestNodeId !== args.pullRequestNodeId) return null;
  if (args.pullRequestDraft !== undefined && effect.pullRequestDraft !== args.pullRequestDraft) return null;
  if (args.mergeCommitSha && effect.mergeCommitSha !== args.mergeCommitSha) return null;
  return effect;
}

export function eventIdentity(value: unknown) {
  // Event keys are replay identifiers, not evidence digests or a security
  // boundary. Completion evidence is SHA-256 computed by the controller.
  let hash = 2166136261;
  for (const char of String(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}

