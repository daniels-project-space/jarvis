import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { isCodexSessionUnavailableCode } from "../../src/lib/codex-session-status";
import { patchJobWithRuntime } from "../controlPlane";
import { insertFreshTerminalWorkReceipt } from "../workReceiptAuthority";
import { appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor, claimedDispatchReceiptForRow, closeClaimedDispatchReceipt, isSupervisorOwnedJob } from "./dispatch-lease-ms.impl";

export const requestInput = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    authorityDigest: v.optional(v.string()),
    workerRunId: v.optional(v.string()),
    question: v.string(),
    checkpoint: v.optional(v.string()),
    controllerSessionHoldCode: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt) return false;
    // A live production attempt is bound to one claimed dispatch. Do not let
    // another shared worker capability stop it or leave its dispatch receipt
    // permanently claimed. Legacy rows without a worker identity retain the
    // old migration-compatible path.
    const liveDispatch = typeof row.workerRunId === "string";
    const suppliedFence =
      a.authorityDigest !== undefined || a.workerRunId !== undefined;
    if (
      (liveDispatch && !suppliedFence)
      || (
        suppliedFence
        && (
          typeof a.authorityDigest !== "string"
          || typeof a.workerRunId !== "string"
          || a.workerRunId !== row.workerRunId
          || !await attemptExecutionAuthorityFor(
            ctx,
            row,
            a.expectedAttempt,
            a.authorityDigest,
          )
          || !await claimedDispatchReceiptForRow(ctx, row, a.workerRunId)
        )
      )
    ) return false;
    const now = Date.now();
    if (a.controllerSessionHoldCode !== undefined && !isCodexSessionUnavailableCode(a.controllerSessionHoldCode)) {
      throw new Error("Invalid controller-session hold code");
    }
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!attempt || attempt.status !== "running") return false;
    if (isSupervisorOwnedJob(row)) {
      await insertFreshTerminalWorkReceipt(ctx, row, a.expectedAttempt, {
        status: "needs_input",
        terminalCode: "agent_input_required",
        recoveryDisposition: "needs_input",
        acceptanceEvidence: [],
        artifacts: [
          `convex://jobs/${String(a.jobId)}/attempt/${a.expectedAttempt}/input`,
        ],
        verification: "needs_input",
        terminalEventKey: `needs-input:${a.expectedAttempt}`,
        result: a.question,
        evidence: a.checkpoint,
      }, now);
    }
    await ctx.db.patch(attempt._id, { status: "needs_input", completedAt: now, lastEventAt: now });
    await patchJobWithRuntime(ctx, row, {
      status: "needs_input",
      stage: "needs Daniel",
      progress: a.question.slice(0, 400),
      checkpoint: a.checkpoint?.slice(0, 6000) ?? row.checkpoint,
      controllerSessionHoldCode: a.controllerSessionHoldCode,
      controllerSessionRepairRequired: a.controllerSessionHoldCode !== undefined ? true : undefined,
      heartbeatAt: now,
    });
    if (
      liveDispatch
      && !await closeClaimedDispatchReceipt(
        ctx,
        row,
        a.workerRunId,
        "worker requested operator input",
        now,
      )
    ) {
      throw new Error("Failed to close the exact input-request dispatch receipt");
    }
    const fingerprint = `job-input:${a.jobId}`;
    const existing = await ctx.db
      .query("attentionItems")
      .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint))
      .first();
    const item = {
      fingerprint,
      project: row.repo,
      title: `${row.agentId ?? "Agent"} needs your decision`,
      detail: a.question.slice(0, 2000),
      evidence: [`Job ${a.jobId}`, (row.label ?? row.task).slice(0, 300)],
      severity: "decision",
      impact: 75,
      urgency: 70,
      confidence: 1,
      actionClass: "ask",
      status: "open",
      jobId: String(a.jobId),
      updatedAt: now,
    };
    if (existing) await ctx.db.patch(existing._id, item);
    else await ctx.db.insert("attentionItems", { ...item, createdAt: now });
    await appendAttemptEvidence(ctx, row, "needs_input", a.question.slice(0, 1000), {
      stage: "needs Daniel", percent: row.percent, evidenceKind: "checkpoint", eventKey: `needs-input:${a.expectedAttempt}`,
    });
    return true;
  },
});

