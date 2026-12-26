import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { buildContinuationCheckpoint } from "../../src/lib/work-checkpoint";
import { recoverExpiredIntegrationController } from "../goalIntegration";
import { patchJobWithRuntime, readAttemptExecutionAuthority, readExactWorkAttempt, upsertJobRuntime } from "../controlPlane";
import { insertFreshTerminalWorkReceipt } from "../workReceiptAuthority";
import { DELIVERY_RETRY_LIMIT, STALE_CLOUD_WORKSPACE_HOLD_MS, STALE_RUNNER_MS, openDeliveryAttention, quarantineUnprovableDispatch } from "./stale-runner-ms.impl";
import { appendAttemptEvidence, attemptFor, carriedDeliveryAuthority, claimedDispatchReceiptForRow, closeClaimedDispatchReceipt, deliveryAttemptFor, invalidateDeliveryLease, isSupervisorOwnedJob, sha256Hex } from "./dispatch-lease-ms.impl";
import { ensureAttempt } from "./ensure-attempt.impl";

// A process can die without finalizing. Heartbeats distinguish a genuinely
// long segment from a dead runner; recover for up to 14 days/maximum attempts.
export const reapStale = mutation({
  args: { workerToken: v.optional(v.string()) },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const now = Date.now();
    const expiredControllers: string[] = [];
    for (const status of ["claimed", "prepared", "provider_waiting"] as const) {
      const attempts = await ctx.db.query("integrationAttempts")
        .withIndex("by_status_created", (q: any) => q.eq("status", status)).take(100);
      for (const attempt of attempts) {
        const recovered = await recoverExpiredIntegrationController(ctx, attempt, now);
        if (recovered) expiredControllers.push(String(recovered.integrationAttemptId));
      }
    }
    const dispatching = await ctx.db
      .query("jobRuntime")
      .withIndex("by_status_dispatch_lease", (q: any) => q.eq("status", "dispatching").lte("dispatchLeaseUntil", now))
      .take(100);
    const releasedDispatches: string[] = [];
    const quarantinedDispatches: string[] = [];
    for (const activity of dispatching) {
      const j = await ctx.db.get(activity.jobId);
      if (!j || j.status !== "dispatching" || j.dispatchId !== activity.dispatchId) {
        if (j) await upsertJobRuntime(ctx, j);
        continue;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- schema-validated dispatch receipt
      const receipt: any = j.dispatchReceiptId ? await ctx.db.get(j.dispatchReceiptId) : null;
      if (!receipt || receipt.dispatchId !== activity.dispatchId
        || receipt.receiptDigest !== j.dispatchReceiptDigest
        || receipt.payloadDigest !== j.dispatchPayloadDigest
        || !["reserved", "reconciling"].includes(receipt.status)) {
        // An active projection without its exact immutable launch receipt
        // cannot be re-offered safely. Quarantine it outside the active index
        // rather than silently refreshing a zombie reservation forever.
        await quarantineUnprovableDispatch(
          ctx,
          j,
          String(activity.dispatchId ?? j.dispatchId ?? "missing-dispatch-id"),
          now,
        );
        quarantinedDispatches.push(j.task.slice(0, 80));
        continue;
      }
      await patchJobWithRuntime(ctx, j, {
        progress: "worker reservation expired — exact launch reconciliation due",
        dispatchLeaseUntil: now,
        providerRunState: "reconciling",
        providerObservedAt: now,
        heartbeatAt: now,
      });
      await ctx.db.patch(receipt._id, {
        status: "reconciling",
        leaseUntil: now,
        updatedAt: now,
      });
      await appendAttemptEvidence(ctx, j, "dispatch_recovered", "Expired Trigger reservation retained for byte-equivalent reconciliation", {
        stage: "dispatching", percent: j.percent, evidenceKind: "reconcile", eventKey: `dispatch-recovered:${j.attempt ?? 1}:${activity.dispatchId}`,
      });
      releasedDispatches.push(j.task.slice(0, 80));
    }
    const running = await ctx.db
      .query("jobRuntime")
      .withIndex("by_status_heartbeat", (q: any) => q.eq("status", "running").lte("heartbeatAt", now - STALE_RUNNER_MS))
      .take(100);
    // A steered worker has a short opportunity to save its local checkpoint.
    // If it never observes the reactive control update, the same liveness
    // reaper preserves the last durable branch/checkpoint and releases a
    // fresh scoped attempt instead of leaving `steering` forever.
    const steering = await ctx.db
      .query("jobRuntime")
      .withIndex("by_status_heartbeat", (q: any) => q.eq("status", "steering").lte("heartbeatAt", now - STALE_RUNNER_MS))
      .take(100);
    // Atomic mission pause deliberately preserves one claimed specialist
    // binding so a live worker can save its final checkpoint. If that worker
    // disappears, paused rows no longer participate in the running reaper.
    // Reconcile only the exact stale receipt/attempt fence, without queueing
    // or otherwise resurrecting work; resume can then allocate its fresh
    // bounded attempt.
    const paused = await ctx.db
      .query("jobRuntime")
      .withIndex("by_pause_checkpoint_heartbeat", (q) =>
        q
          .eq("status", "paused")
          .eq("pauseCheckpointPending", true)
          .lte("heartbeatAt", now - STALE_RUNNER_MS)
      )
      .take(100);
    // A blocked cloud setup with its dispatch receipt already closed has no
    // running process. It should be eligible for automatic recovery if the
    // provider becomes verified shortly afterwards, but stale intent cannot
    // occupy active work forever. Limit this terminalization to the exact
    // missing-configuration code and prove that no provider workspace was
    // ever persisted before changing durable state.
    const staleCloudWorkspaceHolds = await ctx.db
      .query("jobs")
      .withIndex("by_status_provider_observed", (q: any) =>
        q
          .eq("status", "paused")
          .eq("providerRunState", "blocked")
          .lte("providerObservedAt", now - STALE_CLOUD_WORKSPACE_HOLD_MS)
      )
      .take(100);
    const expiredCloudWorkspaceHolds: string[] = [];
    for (const candidate of staleCloudWorkspaceHolds) {
      const job = await ctx.db.get(candidate._id);
      if (
        !job
        || job.status !== "paused"
        || job.providerRunState !== "blocked"
        || job.nextRunAt !== undefined
        || typeof job.dispatchId === "string"
        || typeof job.dispatchLeaseUntil === "number"
        || Number(job.providerObservedAt ?? 0) !== Number(candidate.providerObservedAt ?? 0)
        || Number(job.providerObservedAt ?? 0) > now - STALE_CLOUD_WORKSPACE_HOLD_MS
      ) continue;
      // `cloudWorkspaceBlockCode` is the forward-safe selector. The strict
      // checkpoint fallback exists solely to drain holds created before that
      // field was introduced.
      const code = String(job.cloudWorkspaceBlockCode ?? "");
      const legacyMissingConfiguration = code.length === 0
        && /^Cloud workspace blocked \[[a-z0-9_-]+\/missing_configuration\]:/im.test(
          String(job.checkpoint ?? ""),
        );
      if (code !== "missing_configuration" && !legacyMissingConfiguration) continue;
      const attempt = await attemptFor(ctx, job._id, job.attempt ?? 1);
      // A persisted provider identity is an external resource; leave it to
      // the orphan cleaner rather than assuming this no-process cleanup path.
      if (
        !attempt
        || attempt.status !== "paused"
        || !attempt.completedAt
        || attempt.providerWorkspaceId
        || attempt.providerSessionId
      ) continue;
      const receipt = job.dispatchReceiptId ? await ctx.db.get(job.dispatchReceiptId) : null;
      if (job.dispatchReceiptId && (!receipt || receipt.status !== "closed")) continue;
      if (isSupervisorOwnedJob(job)) {
        await insertFreshTerminalWorkReceipt(ctx, job, job.attempt ?? 1, {
          status: "failed",
          terminalCode: "cloud_workspace_hold_expired",
          recoveryDisposition: "remediable",
          acceptanceEvidence: [],
          artifacts: [
            `convex://jobs/${String(job._id)}/attempt/${job.attempt ?? 1}/cloud-workspace`,
          ],
          verification: "unavailable",
          terminalEventKey: `cloud-workspace-hold-expired:${job.attempt ?? 1}:${job.providerObservedAt}`,
          result: "No cloud workspace or repository process was created before the configuration hold expired.",
          evidence: job.checkpoint ?? job.progress,
        }, now);
      }
      await ctx.db.patch(attempt._id, {
        status: "error",
        completedAt: now,
        lastEventAt: now,
      });
      await patchJobWithRuntime(ctx, job, {
        ...invalidateDeliveryLease(job),
        status: "error",
        stage: "configuration error",
        progress: "cloud workspace configuration stayed unavailable for 60m — attempt stopped safely",
        result: "No cloud workspace or repository process was created. Complete secure worker setup, then submit a fresh job.",
        completedAt: now,
        heartbeatAt: now,
        nextRunAt: undefined,
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        workerRunId: undefined,
        workerRuntime: undefined,
        providerRunState: "expired",
        providerObservedAt: now,
      });
      await appendAttemptEvidence(
        ctx,
        job,
        "cloud_workspace_hold_expired",
        "Cloud workspace configuration remained unavailable for 60 minutes; no provider workspace was created and the attempt was stopped.",
        {
          stage: "configuration error",
          percent: job.percent,
          evidenceKind: "watchdog",
          eventKey: `cloud-workspace-hold-expired:${job.attempt ?? 1}:${job.providerObservedAt}`,
          attempt: job.attempt ?? 1,
        },
      );
      expiredCloudWorkspaceHolds.push(job.task.slice(0, 80));
    }
    const reconciledPausedClaims: string[] = [];
    for (const activity of paused) {
      const job = await ctx.db.get(activity.jobId);
      const attemptNumber = Number(job?.attempt ?? 0);
      if (
        !job
        || job.status !== "paused"
        || job.dispatchPhase !== "specialist"
        || typeof job.workerRunId !== "string"
        || typeof job.dispatchId !== "string"
        || Number(job.heartbeatAt ?? 0) > now - STALE_RUNNER_MS
        || activity.attempt !== attemptNumber
        || activity.dispatchId !== job.dispatchId
        || activity.workerRunId !== job.workerRunId
      ) {
        continue;
      }
      const [attemptLookup, authority, receipt] = await Promise.all([
        readExactWorkAttempt(ctx, job._id, attemptNumber),
        readAttemptExecutionAuthority(ctx, job, attemptNumber),
        claimedDispatchReceiptForRow(ctx, job, job.workerRunId),
      ]);
      if (
        attemptLookup.kind !== "exact"
        || !authority
        || !receipt
        || receipt.attempt !== attemptNumber
        || receipt.phase !== "specialist"
        || receipt.authorityDigest !== authority.authorityDigest
        || receipt.workOrderRevisionDigest
          !== authority.workOrderRevisionDigest
        || attemptLookup.attempt.status !== "paused"
        || attemptLookup.attempt.completedAt
        || attemptLookup.attempt.workerRunId !== job.workerRunId
        || attemptLookup.attempt.dispatchId !== job.dispatchId
        || attemptLookup.attempt.dispatchReceiptId !== job.dispatchReceiptId
        || attemptLookup.attempt.dispatchReceiptDigest
          !== job.dispatchReceiptDigest
        || attemptLookup.attempt.dispatchPayloadDigest
          !== job.dispatchPayloadDigest
      ) {
        continue;
      }
      await ctx.db.patch(attemptLookup.attempt._id, {
        status: "paused",
        dispatchId: undefined,
        completedAt: now,
        livenessAt: now,
        lastEventAt: now,
      });
      if (!await closeClaimedDispatchReceipt(
        ctx,
        job,
        job.workerRunId,
        "paused worker liveness expired before final checkpoint",
        now,
      )) {
        throw new Error("Paused claim changed after exact reconciliation");
      }
      await patchJobWithRuntime(ctx, job, {
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        workerRunId: undefined,
        deliveryRunId: undefined,
        heartbeatAt: now,
        progress:
          "paused worker stopped before final checkpoint — claim safely closed",
      });
      await appendAttemptEvidence(
        ctx,
        job,
        "paused_claim_reconciled",
        "Paused worker liveness expired; exact claim closed without resuming",
        {
          stage: "paused",
          percent: job.percent,
          evidenceKind: "watchdog",
          eventKey: `paused-claim-reconciled:${attemptNumber}:${receipt.dispatchId}`,
          attempt: attemptNumber,
        },
      );
      reconciledPausedClaims.push(job.task.slice(0, 80));
    }
    const requeued: string[] = [];
    const abandoned: string[] = [];
    const stalled: string[] = [];
    // A fresh heartbeat is positive mechanical evidence. Long model/tool or
    // provider waits are never declared stalled by elapsed time alone; only a
    // lost lease enters deterministic recovery below.
    for (const activity of [...running, ...steering]) {
      const j = await ctx.db.get(activity.jobId);
      if (!j || !["running", "steering"].includes(j.status) || (j.attempt ?? 1) !== activity.attempt) {
        if (j) await upsertJobRuntime(ctx, j);
        continue;
      }
      // A delivery controller is not a specialist workspace.  Its source
      // attempt is already closed with an immutable receipt, so reaping this
      // run must queue only another bounded controller generation.
      if (j.stage === "delivery" && j.deliveryRunId && Number(j.deliveryGeneration ?? 0) > 0) {
        const delivery = await deliveryAttemptFor(ctx, j._id, j.attempt ?? 1, Number(j.deliveryGeneration));
        if (delivery?.status === "running") {
          const retries = Number(delivery.cumulativeRetries ?? delivery.retries ?? 0) + 1;
          const exhaustedDelivery = retries > DELIVERY_RETRY_LIMIT;
          if (exhaustedDelivery && isSupervisorOwnedJob(j)) {
            await insertFreshTerminalWorkReceipt(ctx, j, j.attempt ?? 1, {
              status: "needs_input",
              terminalCode: "delivery_retry_budget_exhausted",
              recoveryDisposition: "needs_input",
              acceptanceEvidence: [],
              artifacts: [
                `convex://deliveryAttempts/${String(delivery._id)}`,
              ],
              verification: "needs_input",
              terminalEventKey:
                `delivery-exhausted:${j.attempt ?? 1}:${j.deliveryGeneration}`,
              result: "Verified delivery retry budget exhausted.",
              evidence: delivery.retryReason,
            }, now);
          }
          await ctx.db.patch(delivery._id, {
            status: exhaustedDelivery ? "blocked" : "checkpointed", retries: Number(delivery.retries ?? 0) + 1, cumulativeRetries: retries, completedAt: now,
            outcome: exhaustedDelivery ? "needs_attention" : delivery.outcome,
            terminalReceiptDigest: exhaustedDelivery ? await sha256Hex(`needs_attention:${String(j._id)}:${j.attempt ?? 1}`) : delivery.terminalReceiptDigest,
            currentStep: exhaustedDelivery ? "terminal" : "retry", retryReason: "controller liveness expired",
            leaseUntil: undefined, heartbeatAt: now, updatedAt: now,
          });
          const nextGeneration = Number(j.deliveryGeneration) + 1;
          const nextDeliveryId = exhaustedDelivery ? undefined : await ctx.db.insert("deliveryAttempts", {
            jobId: j._id, sourceWorkAttempt: j.attempt ?? 1, generation: nextGeneration,
            policy: String(delivery.policy), status: "checkpointed", parentDeliveryAttemptId: delivery._id,
            ...carriedDeliveryAuthority(delivery), heartbeatAt: now, retries: 0,
            cumulativeRetries: retries, currentStep: delivery.currentStep === "receipt" ? "receipt" : "queued",
            retryReason: "controller liveness expired", createdAt: now, updatedAt: now,
          });
          await patchJobWithRuntime(ctx, j, {
            ...invalidateDeliveryLease(j),
            status: exhaustedDelivery ? "needs_input" : "pending",
            stage: exhaustedDelivery ? "delivery attention" : "checkpointed",
            progress: exhaustedDelivery
              ? "verified delivery retry budget exhausted — Daniel's attention required"
              : "delivery controller stopped — retrying the same reviewed receipt",
            nextRunAt: exhaustedDelivery ? undefined : now + Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, retries - 1)),
            dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
            deliveryGeneration: exhaustedDelivery ? j.deliveryGeneration : nextGeneration,
            activeDeliveryAttemptId: exhaustedDelivery ? j.activeDeliveryAttemptId : nextDeliveryId,
          });
          await appendAttemptEvidence(ctx, j, exhaustedDelivery ? "delivery_attention" : "delivery_recovered",
            exhaustedDelivery ? "Delivery retry budget exhausted" : `Delivery generation ${j.deliveryGeneration} requeued without rerunning specialist`, {
              stage: exhaustedDelivery ? "delivery attention" : "checkpointed", evidenceKind: "delivery",
              eventKey: `delivery-recovery:${j.attempt ?? 1}:${j.deliveryGeneration}:${retries}`,
            });
          if (exhaustedDelivery) abandoned.push(j.task.slice(0, 80)); else requeued.push(j.task.slice(0, 80));
          if (exhaustedDelivery) await openDeliveryAttention(ctx, j, now);
          continue;
        }
      }
      // The serialized Trigger task heartbeats every 30 seconds. If its run
      // disappears (for example an OOM kill), the next scheduled invocation is
      // the only possible reaper, so five quiet minutes is ample fencing while
      // avoiding a long ghost-running window.
      const nextAttempt = (j.attempt ?? 1) + 1;
      let recoveryEventEmitted = false;
      if (now - j.createdAt > 14 * 86_400_000 || nextAttempt > (j.maxAttempts ?? 12)) {
        if (isSupervisorOwnedJob(j)) {
          await insertFreshTerminalWorkReceipt(ctx, j, j.attempt ?? 1, {
            status: "failed",
            terminalCode: "stale_runner_budget_exhausted",
            recoveryDisposition: "remediable",
            acceptanceEvidence: [],
            artifacts: [
              `convex://jobs/${String(j._id)}/attempt/${j.attempt ?? 1}/watchdog`,
            ],
            verification: "unavailable",
            terminalEventKey: `stale-runner-exhausted:${j.attempt ?? 1}`,
            result: "Runner repeatedly stopped without a checkpoint.",
            evidence: activity.progress ?? j.progress,
          }, now);
        }
        await patchJobWithRuntime(ctx, j, {
          status: "error",
          stage: "error",
          completedAt: now,
          result: "abandoned: runner repeatedly stopped without a checkpoint",
        });
        abandoned.push(j.task.slice(0, 80));
        const attempt = await attemptFor(ctx, j._id, j.attempt ?? 1);
        if (attempt) await ctx.db.patch(attempt._id, { status: "error", completedAt: now, lastEventAt: now });
      } else {
        const checkpoint = buildContinuationCheckpoint({
          attempt: j.attempt ?? 1,
          timedOut: false,
          interruption: "lost its worker process or container before checkpoint finalization",
          priorCheckpoint: j.checkpoint,
          narrative: j.result ?? activity.progress ?? j.progress,
          trace: j.log,
          deliveryNote: j.branch ? `checkpoint branch ${j.branch} retained` : undefined,
        });
        // The old attempt's terminal event must precede allocation of the
        // replacement attempt, otherwise causal readers see a child before
        // its failed parent.
        await appendAttemptEvidence(ctx, j, "recovered", `Recovered as attempt ${nextAttempt}`, {
          stage: "checkpointed", evidenceKind: "watchdog", eventKey: `recovery:${j.attempt ?? 1}:${nextAttempt}`,
          attempt: j.attempt ?? 1,
        });
        recoveryEventEmitted = true;
        const attempt = await attemptFor(ctx, j._id, j.attempt ?? 1);
        if (attempt && !attempt.completedAt) await ctx.db.patch(attempt._id, { status: "checkpointed", completedAt: now, lastEventAt: now });
        await patchJobWithRuntime(ctx, j, {
          ...invalidateDeliveryLease(j),
          status: "pending",
          stage: "queued",
          startedAt: undefined,
          heartbeatAt: now,
          nextRunAt: now + Math.min(6 * 60 * 60 * 1000, 60_000 * 2 ** Math.max(0, nextAttempt - 2)),
          attempt: nextAttempt,
          progress: `recovered after a stalled runner · attempt ${nextAttempt}`,
          checkpoint,
          result: checkpoint.slice(0, 4000),
        });
        requeued.push(j.task.slice(0, 80));
        await ensureAttempt(ctx, j._id, nextAttempt, "pending", now);
        await appendAttemptEvidence(ctx, j, "queued", `Recovered attempt ${nextAttempt} queued`, {
          stage: "queued", evidenceKind: "intent", eventKey: `intent:${nextAttempt}`, attempt: nextAttempt,
        });
      }
      if (!recoveryEventEmitted) await appendAttemptEvidence(ctx, j, nextAttempt > (j.maxAttempts ?? 12) ? "abandoned" : "recovered",
        nextAttempt > (j.maxAttempts ?? 12) ? "Retry budget exhausted" : `Recovered as attempt ${nextAttempt}`,
        { stage: nextAttempt > (j.maxAttempts ?? 12) ? "error" : "queued", evidenceKind: "watchdog", eventKey: `recovery:${j.attempt ?? 1}:${nextAttempt}` });
    }
    return {
      requeued,
      abandoned,
      stalled,
      releasedDispatches,
      quarantinedDispatches,
      expiredControllers,
      reconciledPausedClaims,
      expiredCloudWorkspaceHolds,
    };
  },
});

