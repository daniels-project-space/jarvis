import { query } from "../_generated/server";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { patchJobWithRuntime, readAttemptExecutionAuthority } from "../controlPlane";
import { insertFreshTerminalWorkReceipt } from "../workReceiptAuthority";
import { appendAttemptEvidence, attemptFor, invalidateDeliveryLease, isSupervisorOwnedJob } from "./dispatch-lease-ms.impl";

export const STALE_RUNNER_MS = 5 * 60 * 1000;

// A configuration hold can resolve automatically after a verified provider
// deploy, but old intent must not be resurrected indefinitely.  Before this
// horizon it remains a silent, resumable system hold; afterwards it receives
// one explicit terminal record and requires a fresh user request.
export const STALE_CLOUD_WORKSPACE_HOLD_MS = 60 * 60 * 1000;

export const DELIVERY_RETRY_LIMIT = 6;

export async function openDeliveryAttention(ctx: any, row: any, now: number) {
  const fingerprint = `delivery-exhausted:${String(row._id)}:${row.attempt ?? 1}`;
  const existing = await ctx.db.query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint)).first();
  if (existing) return existing._id;
  return await ctx.db.insert("attentionItems", {
    fingerprint, project: row.repo,
    title: "Verified repository delivery needs attention",
    detail: redactSensitiveText("The controller retry budget was exhausted. The specialist receipt remains preserved; no specialist rerun was started.").slice(0, 2_000),
    evidence: [`Job ${String(row._id)}`, `Specialist attempt ${row.attempt ?? 1}`],
    severity: "error", impact: 85, urgency: 75, confidence: 1,
    actionClass: "ask", status: "open", jobId: String(row._id), createdAt: now, updatedAt: now,
  });
}

// A dispatch is executable only while its durable projection and immutable
// receipt describe the same launch. When that proof disappears after the
// reservation lease expires, preserving `dispatching` would indefinitely
// consume a worker slot. This is intentionally a human-review state, never a
// retry: an unknown launch must not be replaced with a competing Trigger run.
async function openDispatchAuthorityAttention(
  ctx: any,
  row: any,
  dispatchId: string,
  now: number,
) {
  const attempt = row.attempt ?? 1;
  const fingerprint = `dispatch-authority-invalid:${String(row._id)}:${attempt}:${dispatchId}`;
  const existing = await ctx.db.query("attentionItems")
    .withIndex("by_fingerprint", (q: any) => q.eq("fingerprint", fingerprint)).first();
  const item = {
    fingerprint,
    project: row.repo,
    title: "Worker reservation needs review",
    detail: "The expired worker reservation no longer has one exact immutable launch receipt. JARVIS stopped it before another worker could be launched; review it and submit a fresh job if needed.",
    evidence: [
      `Job ${String(row._id)}`,
      `Specialist attempt ${attempt}`,
      `Dispatch ${dispatchId}`,
    ],
    severity: "decision",
    impact: 80,
    urgency: 75,
    confidence: 1,
    actionClass: "ask",
    status: "open",
    jobId: String(row._id),
    updatedAt: now,
  };
  if (existing) await ctx.db.patch(existing._id, item);
  else await ctx.db.insert("attentionItems", { ...item, createdAt: now });
}

export async function quarantineUnprovableDispatch(
  ctx: any,
  row: any,
  dispatchId: string,
  now: number,
) {
  const attemptNumber = row.attempt ?? 1;
  const explanation = "The expired worker reservation no longer has one exact immutable launch receipt. No replacement worker was started; review this work before submitting a fresh job.";
  const attempt = await attemptFor(ctx, row._id, attemptNumber);
  // Supervisor-owned work is append-only. Record a matching terminal receipt
  // only when the execution authority is still exact; a corrupt authority is
  // itself evidence to preserve, not a reason to fabricate a receipt.
  if (isSupervisorOwnedJob(row) && await readAttemptExecutionAuthority(ctx, row, attemptNumber)) {
    const existingReceipts = await ctx.db
      .query("workReceipts")
      .withIndex("by_job_attempt", (q: any) => q.eq("jobId", row._id).eq("attempt", attemptNumber))
      .take(2);
    if (!existingReceipts.length) {
      await insertFreshTerminalWorkReceipt(ctx, row, attemptNumber, {
        status: "needs_input",
        terminalCode: "dispatch_authority_invalid",
        recoveryDisposition: "needs_input",
        acceptanceEvidence: [],
        artifacts: [
          `convex://jobs/${String(row._id)}/attempt/${attemptNumber}/dispatch`,
        ],
        verification: "needs_input",
        terminalEventKey: `dispatch-authority-invalid:${attemptNumber}:${dispatchId}`,
        result: explanation,
        evidence: row.progress ?? row.checkpoint,
      }, now);
    }
  }
  if (attempt && !attempt.completedAt) {
    await ctx.db.patch(attempt._id, {
      status: "needs_input",
      completedAt: now,
      lastEventAt: now,
    });
  }
  await patchJobWithRuntime(ctx, row, {
    ...invalidateDeliveryLease(row),
    status: "needs_input",
    stage: "needs dispatch review",
    progress: "worker reservation authority cannot be proven — review required",
    heartbeatAt: now,
    nextRunAt: undefined,
    dispatchId: undefined,
    dispatchGeneration: undefined,
    dispatchPhase: undefined,
    dispatchReceiptId: undefined,
    dispatchReceiptDigest: undefined,
    dispatchPayloadDigest: undefined,
    dispatchLeaseUntil: undefined,
    dispatchReason: undefined,
    workerRunId: undefined,
    workerRuntime: undefined,
    deliveryRunId: undefined,
    activeDeliveryAttemptId: undefined,
    providerRunState: "quarantined",
    providerObservedAt: now,
  });
  await appendAttemptEvidence(ctx, row, "dispatch_quarantined", explanation, {
    stage: "needs dispatch review",
    percent: row.percent,
    evidenceKind: "watchdog",
    eventKey: `dispatch-authority-invalid:${attemptNumber}:${dispatchId}`,
    attempt: attemptNumber,
  });
  await openDispatchAuthorityAttention(ctx, row, dispatchId, now);
}

