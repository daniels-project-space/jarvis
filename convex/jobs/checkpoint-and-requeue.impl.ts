import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { hasAttemptBudget } from "../../src/lib/work-attempt";
import { patchJobWithRuntime } from "../controlPlane";
import { insertFreshTerminalWorkReceipt } from "../workReceiptAuthority";
import { GIT_OID, appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor, carriedDeliveryAuthority, claimedDispatchReceiptForRow, closeClaimedDispatchReceipt, deliveryAttemptFor, hasLiveControllerFence, invalidateDeliveryLease, isSupervisorOwnedJob, sha256Hex } from "./dispatch-lease-ms.impl";
import { ensureAttempt } from "./ensure-attempt.impl";
import { DELIVERY_RETRY_LIMIT, openDeliveryAttention } from "./stale-runner-ms.impl";

export const checkpointAndRequeue = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    authorityDigest: v.optional(v.string()),
    checkpoint: v.string(),
    checkpointHeadSha: v.optional(v.string()),
    result: v.optional(v.string()),
    branch: v.optional(v.string()),
    delayMs: v.optional(v.number()),
    nextStatus: v.optional(v.union(v.literal("pending"), v.literal("paused"), v.literal("cancelled"))),
    deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    sourceWorkAttempt: v.optional(v.number()),
    deliveryGeneration: v.optional(v.number()),
    deliveryRunId: v.optional(v.string()),
    workerRunId: v.optional(v.string()),
    deliveryLeaseOwner: v.optional(v.string()),
    deliveryLeaseToken: v.optional(v.string()),
    deliveryLeaseVersion: v.optional(v.number()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || (row.attempt ?? 1) !== a.expectedAttempt) {
      return { requeued: false, exhausted: false, stale: true };
    }
    if (!await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)) {
      return { requeued: false, exhausted: false, stale: true };
    }
    if (!await claimedDispatchReceiptForRow(ctx, row, a.deliveryRunId ?? a.workerRunId)) {
      return { requeued: false, exhausted: false, stale: true };
    }
    const delivery = a.deliveryGeneration === undefined ? null : await deliveryAttemptFor(ctx, a.jobId, Number(a.sourceWorkAttempt), Number(a.deliveryGeneration));
    if (a.deliveryGeneration !== undefined && (!delivery || !hasLiveControllerFence(row, delivery, a))) {
      return { requeued: false, exhausted: false, stale: true };
    }
    const requestedStatus = a.nextStatus ?? "pending";
    const stoppedState = requestedStatus === "paused" || requestedStatus === "cancelled";
    if (row.status !== "running") {
      // Steering closes the current attempt before a replacement workspace is
      // allowed. The old worker may contribute one safe checkpoint only.
      if (row.status === "steering" && requestedStatus === "pending") {
        const now = Date.now();
        const nextAttempt = (row.attempt ?? 1) + 1;
        if (!hasAttemptBudget(nextAttempt, row.maxAttempts ?? 12)) return { requeued: false, exhausted: true, stale: false };
        await patchJobWithRuntime(ctx, row, {
          ...invalidateDeliveryLease(row),
          status: "pending", stage: "checkpointed", attempt: nextAttempt,
          checkpoint: a.checkpoint.slice(0, 6000), result: a.result, branch: a.branch ?? row.branch,
          startedAt: undefined, heartbeatAt: now, nextRunAt: now, dispatchId: undefined,
          dispatchLeaseUntil: undefined, workerRunId: undefined,
          progress: `steering checkpoint saved · fresh attempt ${nextAttempt} queued`,
        });
        await appendAttemptEvidence(ctx, row, "steering_checkpoint", "Steering checkpoint saved before fresh scoped attempt", {
          stage: "checkpointed", percent: row.percent, evidenceKind: "checkpoint", eventKey: `steering-checkpoint:${a.expectedAttempt}`, attempt: a.expectedAttempt,
        });
        const priorAttempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
        if (priorAttempt && a.checkpointHeadSha && GIT_OID.test(a.checkpointHeadSha)) {
          await ctx.db.patch(priorAttempt._id, { checkpointHeadSha: a.checkpointHeadSha });
        }
        await ensureAttempt(ctx, a.jobId, nextAttempt, "pending", now, {
          parentAttempt: a.expectedAttempt, sourceHeadSha: row.sourceHeadSha,
          parentCheckpointHeadSha: a.checkpointHeadSha && GIT_OID.test(a.checkpointHeadSha) ? a.checkpointHeadSha : undefined,
        });
        await appendAttemptEvidence(ctx, row, "queued", `Fresh attempt ${nextAttempt} queued after steering`, {
          stage: "queued", evidenceKind: "intent", eventKey: `intent:${nextAttempt}`, attempt: nextAttempt,
        });
        await closeClaimedDispatchReceipt(ctx, row, a.workerRunId, "steering checkpoint persisted", now);
        return { requeued: true, exhausted: false, stale: false };
      }
      // The control mutation owns pause/cancel state. A stopping worker may
      // append its final checkpoint, but it must never resurrect or overwrite
      // that state. A resumed/retried attempt has a new lease and was rejected
      // above before reaching this branch.
      if (stoppedState && row.status === requestedStatus) {
        const now = Date.now();
        await patchJobWithRuntime(ctx, row, {
          checkpoint: a.checkpoint.slice(0, 6000),
          result: a.result,
          branch: a.branch ?? row.branch,
          heartbeatAt: now,
        });
        await appendAttemptEvidence(ctx, row, "checkpoint_saved", `Final checkpoint saved after ${requestedStatus}`, {
          stage: requestedStatus, percent: row.percent, evidenceKind: "checkpoint", eventKey: `stopped-checkpoint:${a.expectedAttempt}:${requestedStatus}`,
        });
        const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
        if (attempt) await ctx.db.patch(attempt._id, { status: requestedStatus, completedAt: now, lastEventAt: now });
        await closeClaimedDispatchReceipt(ctx, row, a.workerRunId, `final ${requestedStatus} checkpoint persisted`, now);
        return { requeued: false, exhausted: false, stale: false };
      }
      return { requeued: false, exhausted: false, stale: true };
    }
    // A controller-only delivery retry carries a signed, immutable review of
    // this exact work attempt. Keep that work attempt stable and increment a
    // separate delivery generation so a resume cannot pretend old evidence
    // was observed by a new specialist attempt.
    const deliveryContinuation = requestedStatus === "pending"
      && row.verificationVerdict === "pass"
      && Boolean(row.reviewReceiptId);
    const nextAttempt =
      (row.attempt ?? 1)
      + (requestedStatus === "pending" && !deliveryContinuation ? 1 : 0);
    const requestedDelayMs = Math.max(0, Math.min(6 * 60 * 60 * 1000, a.delayMs ?? 0));
    const retryOrdinal = deliveryContinuation && delivery
      ? Number(delivery.cumulativeRetries ?? delivery.retries ?? 0) + 1
      : 0;
    const delayMs = deliveryContinuation
      ? Math.max(requestedDelayMs, Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, retryOrdinal - 1)))
      : requestedDelayMs;
    const exhausted =
      requestedStatus === "pending" &&
      (nextAttempt > (row.maxAttempts ?? 12)
        || Date.now() - row.createdAt > 14 * 86_400_000);
    const status = exhausted ? "error" : requestedStatus;
    // There is no next attempt when the continuation budget is exhausted.
    // Keeping the terminal job on the completed attempt lets recovery bind one
    // exact authority envelope instead of pointing at an unallocated attempt.
    const attempt = exhausted && isSupervisorOwnedJob(row)
      ? a.expectedAttempt
      : nextAttempt;
    if (exhausted && isSupervisorOwnedJob(row)) {
      await insertFreshTerminalWorkReceipt(ctx, row, a.expectedAttempt, {
        status: "failed",
        terminalCode: "continuation_budget_exhausted",
        recoveryDisposition: "remediable",
        acceptanceEvidence: [],
        artifacts: [
          `convex://jobs/${String(a.jobId)}/attempt/${a.expectedAttempt}/checkpoint`,
        ],
        verification: "unavailable",
        terminalEventKey: `continuation-exhausted:${a.expectedAttempt}`,
        result: a.result,
        evidence: a.checkpoint,
      });
    }
    if (requestedStatus === "cancelled" && isSupervisorOwnedJob(row)) {
      await insertFreshTerminalWorkReceipt(ctx, row, a.expectedAttempt, {
        status: "cancelled",
        terminalCode: "worker_observed_operator_cancel",
        recoveryDisposition: "operator_stop",
        acceptanceEvidence: [],
        artifacts: [
          `convex://jobs/${String(a.jobId)}/attempt/${a.expectedAttempt}/checkpoint`,
        ],
        verification: "cancelled",
        terminalEventKey: `checkpoint-cancelled:${a.expectedAttempt}`,
        result: a.result,
        evidence: a.checkpoint,
      });
    }
    await patchJobWithRuntime(ctx, row, {
      ...invalidateDeliveryLease(row),
      status,
      stage: exhausted ? "error" : requestedStatus === "pending" ? "checkpointed" : requestedStatus,
      checkpoint: a.checkpoint.slice(0, 6000),
      result: a.result,
      branch: a.branch ?? row.branch,
      attempt,
      // Allocate the next controller generation once here. reserveDispatch
      // only dispatches it, so retries cannot double-increment.
      deliveryGeneration: deliveryContinuation ? Number(row.deliveryGeneration ?? 1) + 1 : row.deliveryGeneration,
      startedAt: undefined,
      heartbeatAt: Date.now(),
      nextRunAt: status === "pending" ? Date.now() + delayMs : undefined,
      dispatchId: undefined,
      dispatchLeaseUntil: undefined,
      // A fresh specialist attempt has no dispatch authority yet. Keeping the
      // prior attempt's closed receipt projected on the job makes mission-wide
      // pause reject the new pending attempt as invalid authority. The
      // append-only receipt remains in dispatchReceipts and allocates the next
      // generation when this attempt is actually reserved.
      ...(status === "pending" && !deliveryContinuation
        ? {
          dispatchReceiptId: undefined,
          dispatchReceiptDigest: undefined,
          dispatchPayloadDigest: undefined,
          dispatchGeneration: undefined,
          dispatchPhase: undefined,
        }
        : {}),
      workerRunId: status === "pending" ? undefined : row.workerRunId,
      completedAt: requestedStatus === "cancelled" || exhausted ? Date.now() : undefined,
      progress: exhausted
        ? "continuation budget exhausted"
        : requestedStatus === "pending"
          ? `checkpoint saved · continuation ${attempt}${delayMs ? ` eligible in ${Math.max(1, Math.ceil(delayMs / 60_000))}m` : " queued"}`
          : `checkpoint saved · ${requestedStatus}`,
    });
    const attemptRecord = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (attemptRecord) await ctx.db.patch(attemptRecord._id, {
      status: exhausted ? "error" : requestedStatus === "pending" ? "checkpointed" : requestedStatus,
      checkpointHeadSha: a.checkpointHeadSha && GIT_OID.test(a.checkpointHeadSha) ? a.checkpointHeadSha : attemptRecord.checkpointHeadSha,
      completedAt: Date.now(),
      lastEventAt: Date.now(),
    });
    await closeClaimedDispatchReceipt(
      ctx,
      row,
      a.deliveryRunId ?? a.workerRunId,
      requestedStatus === "pending" ? "durable continuation queued" : `job ${requestedStatus}`,
    );
    await appendAttemptEvidence(ctx, row, exhausted ? "continuation_exhausted" : requestedStatus === "pending" ? "checkpoint" : requestedStatus,
      exhausted
        ? "Continuation budget exhausted"
        : requestedStatus === "pending"
          ? `Checkpoint saved; attempt ${attempt}${delayMs ? ` eligible in ${Math.max(1, Math.ceil(delayMs / 60_000))}m` : " queued"}`
          : `Checkpoint saved; job ${requestedStatus}`,
      { stage: exhausted ? "error" : requestedStatus === "pending" ? "checkpointed" : requestedStatus,
        percent: row.percent, evidenceKind: "checkpoint", eventKey: `checkpoint:${a.expectedAttempt}:${requestedStatus}`, attempt: a.expectedAttempt });
    if (status === "pending" && !deliveryContinuation) {
      await ensureAttempt(ctx, a.jobId, attempt, "pending", Date.now(), {
        parentAttempt: a.expectedAttempt, sourceHeadSha: row.sourceHeadSha,
        parentCheckpointHeadSha: a.checkpointHeadSha && GIT_OID.test(a.checkpointHeadSha) ? a.checkpointHeadSha : undefined,
      });
      await appendAttemptEvidence(ctx, row, "queued", `Continuation attempt ${attempt} queued`, {
        stage: "queued", evidenceKind: "intent", eventKey: `intent:${attempt}`, attempt,
      });
    }
    if (deliveryContinuation && delivery) {
      const cumulativeRetries = Number(delivery.cumulativeRetries ?? delivery.retries ?? 0) + 1;
      const deliveryExhausted = cumulativeRetries > DELIVERY_RETRY_LIMIT;
      const retryNow = Date.now();
      await ctx.db.patch(delivery._id, {
        status: deliveryExhausted ? "blocked" : "checkpointed", completedAt: retryNow,
        currentStep: deliveryExhausted ? "terminal" : "retry",
        outcome: deliveryExhausted ? "needs_attention" : delivery.outcome,
        terminalReceiptDigest: deliveryExhausted ? await sha256Hex(`needs_attention:${String(row._id)}:${a.expectedAttempt}`) : delivery.terminalReceiptDigest,
        retryReason: redactSensitiveText(a.checkpoint).slice(0, 500),
        retries: Number(delivery.retries ?? 0) + 1, cumulativeRetries, leaseUntil: undefined, updatedAt: retryNow,
      });
      if (status === "pending" && !deliveryExhausted) {
        const nextGeneration = Number(row.deliveryGeneration ?? 1) + 1;
        const existing = await deliveryAttemptFor(ctx, a.jobId, a.expectedAttempt, nextGeneration);
        const nextDeliveryId = existing?._id ?? await ctx.db.insert("deliveryAttempts", {
          jobId: a.jobId, sourceWorkAttempt: a.expectedAttempt, generation: nextGeneration,
          policy: String(row.deliveryMode ?? (row.readonly ? "read_only" : "manual")), status: "checkpointed",
          parentDeliveryAttemptId: delivery._id,
          ...carriedDeliveryAuthority(delivery),
          heartbeatAt: retryNow, retries: 0, cumulativeRetries,
          currentStep: delivery.currentStep === "receipt" ? "receipt" : "queued",
          retryReason: redactSensitiveText(a.checkpoint).slice(0, 500), createdAt: retryNow, updatedAt: retryNow,
        });
        await patchJobWithRuntime(ctx, row, { activeDeliveryAttemptId: nextDeliveryId });
      } else if (deliveryExhausted) {
        if (isSupervisorOwnedJob(row)) {
          await insertFreshTerminalWorkReceipt(ctx, row, a.expectedAttempt, {
            status: "needs_input",
            terminalCode: "delivery_retry_budget_exhausted",
            recoveryDisposition: "needs_input",
            acceptanceEvidence: [],
            artifacts: [`convex://deliveryAttempts/${String(delivery._id)}`],
            verification: "needs_input",
            terminalEventKey:
              `delivery-exhausted:${a.expectedAttempt}:${delivery.generation}`,
            result: "Verified delivery retry budget exhausted.",
            evidence: a.checkpoint,
          }, retryNow);
        }
        await patchJobWithRuntime(ctx, row, {
          ...invalidateDeliveryLease(row), status: "needs_input", stage: "delivery attention",
          progress: "verified delivery retry budget exhausted — attention required",
          activeDeliveryAttemptId: delivery._id, deliveryGeneration: delivery.generation,
          dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
          nextRunAt: undefined,
        });
        await openDeliveryAttention(ctx, row, retryNow);
        return { requeued: false, exhausted: true, stale: false };
      }
    }
    return { requeued: status === "pending", exhausted, stale: false };
  },
});

