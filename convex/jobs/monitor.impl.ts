import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireViewer, viewerAuthArgs } from "../controlAuth";
import { normalizeWorkModelTier } from "../../src/lib/work-models";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { jobRuntimeFor } from "../controlPlane";

function compactMonitorRow(row: any) {
  if (!row) return null;
  return {
    jobId: row.jobId,
    status: String(row.status),
    attempt: Math.max(1, Number(row.attempt ?? 1)),
    stage: String(row.stage ?? row.status).slice(0, 80),
    percent: Math.max(0, Math.min(100, Number(row.percent ?? 0))),
    progress: redactSensitiveText(String(row.progress ?? "")).slice(0, 160),
    sourceBranch: row.sourceBranch ?? null,
    sourceHeadSha: row.sourceHeadSha ?? null,
    integrationBranch: row.integrationBranch ?? null,
    workerBranch: row.workerBranch ?? null,
    branch: row.branch ?? null,
    mergeCommitSha: row.mergeCommitSha ?? null,
  };
}

// First-class supervision for one known job. The by_job index is unique by
// projection invariant and the result cannot carry durable task/log/checkpoint
// payloads or provider credentials.
export const monitor = query({
  args: { jobId: v.id("jobs"), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    await requireViewer(ctx, a);
    return compactMonitorRow(await jobRuntimeFor(ctx, a.jobId));
  },
});

// Lazy drill-down remains an exact compact projection read. Realtime log bytes
// are separately authorized and scoped to the exact Trigger run.
export const detail = query({
  args: { jobId: v.id("jobs"), ...viewerAuthArgs },
  handler: async (ctx, a) => {
    await requireViewer(ctx, a);
    const row = await jobRuntimeFor(ctx, a.jobId);
    if (!row) return null;
    return {
      ...compactMonitorRow(row),
      label: String(row.label ?? "Agent work").slice(0, 80),
      agentId: row.agentId ?? null,
      repo: row.repo ?? null,
      progressAt: row.progressAt ?? null,
      model: row.model ? normalizeWorkModelTier(row.model) : null,
      reasoningEffort: row.reasoningEffort ?? null,
      modelReason: row.modelReason ?? null,
      workerRuntime: row.workerRuntime ?? null,
      workerRunId: row.workerRunId ?? null,
      generation: Number(row.deliveryGeneration ?? row.goalWave ?? 0),
      maxAttempts: Math.max(1, Number(row.maxAttempts ?? 1)),
      integrationState: row.integrationState ?? null,
      deliveryStatus: row.deliveryStatus ?? null,
      startedAt: row.startedAt ?? null,
      stallReason: redactSensitiveText(String(row.stallReason ?? "")).slice(0, 180) || null,
    };
  },
});

