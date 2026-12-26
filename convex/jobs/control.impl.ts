import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { workApprovalPolicy } from "../workPolicy";
import { exactTextWorkOrder } from "../../src/lib/work-order";
import { requireActor } from "../controlAuth";
import { controlIntegrationForJob, resumeIntegrationReconciliation } from "../goalIntegration";
import { hasAttemptBudget } from "../../src/lib/work-attempt";
import { shouldAdvanceAttempt } from "../../src/lib/durable-attempt-protocol";
import { patchJobWithRuntime, stageJobWorkOrderRevision, transitionJobWorkOrderRevision } from "../controlPlane";
import { exactTerminalWorkReceipt, insertFreshTerminalWorkReceipt } from "../workReceiptAuthority";
import { appendAttemptEvidence, attemptFor, carriedDeliveryAuthority, deliveryAttemptFor, invalidateDeliveryLease, isSupervisorOwnedJob, sha256Hex } from "./dispatch-lease-ms.impl";
import { ensureAttempt } from "./ensure-attempt.impl";

export const control = mutation({
  args: {
    jobId: v.id("jobs"),
    action: v.union(v.literal("pause"), v.literal("resume"), v.literal("cancel"), v.literal("retry"), v.literal("steer")),
    input: v.optional(v.string()),
    authTokenHash: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    await requireActor(ctx, a);
    const row = await ctx.db.get(a.jobId);
    if (!row) return false;
    if (
      a.action === "cancel"
      && row.status === "cancelled"
      && isSupervisorOwnedJob(row)
    ) {
      // Early protocol-2 operator cancellations sealed a canonical terminal
      // summary in the append-only receipt but left an older worker result on
      // the mutable job projection. Repeating the exact control is a bounded,
      // fail-closed repair: the receipt and execution authority must still be
      // unique and valid, and its digests must match values derivable from the
      // existing row. The immutable receipt is never edited.
      const exact = await exactTerminalWorkReceipt(ctx, row);
      const result = "Daniel cancelled the work.";
      const evidence = String(row.checkpoint ?? "").slice(0, 1_000);
      if (
        !exact
        || exact.receipt.terminalCode !== "operator_cancelled"
        || exact.receipt.recoveryDisposition !== "operator_stop"
        || exact.receipt.resultDigest !== await sha256Hex(result)
        || exact.receipt.evidenceDigest !== await sha256Hex(evidence)
      ) return false;
      if (row.result !== result || row.verificationNote !== evidence) {
        await patchJobWithRuntime(ctx, row, {
          result,
          verificationNote: evidence,
        });
      }
      return true;
    }
    const wouldResurrectSupervisorTerminal =
      isSupervisorOwnedJob(row)
      && (
        (a.action === "retry" && ["error", "cancelled"].includes(row.status))
        || (a.action === "resume" && ["needs_input", "stalled"].includes(row.status))
        || (a.action === "steer" && row.status === "stalled")
        || (a.action === "cancel" && row.status === "needs_input")
      );
    if (wouldResurrectSupervisorTerminal) {
      // Recovery of a supervisor-owned terminal leaf is append-only and goes
      // through missionSupervisor:commitV1, which creates a receipt-fenced
      // successor. Missing, ambiguous, and corrupt receipts fail closed here;
      // Goal Mode and other legacy jobs retain their in-place controls.
      return false;
    }
    const now = Date.now();
    let controlEventEmitted = false;
    const closeAttempt = async (status: string) => {
      const attempt = await attemptFor(ctx, a.jobId, row.attempt ?? 1);
      if (attempt && !attempt.completedAt) await ctx.db.patch(attempt._id, { status, completedAt: now, lastEventAt: now });
      return attempt;
    };
    if (a.action === "pause" && ["pending", "dispatching", "running", "steering"].includes(row.status)) {
      const integrationControl = await controlIntegrationForJob(ctx, row, "pause");
      if (integrationControl?.reconcile) return true;
      if (["running", "steering"].includes(row.status) && !await closeAttempt("paused")) return false;
      if (["pending", "dispatching"].includes(row.status)) {
        const attempt = await ensureAttempt(ctx, a.jobId, row.attempt ?? 1, "queued", now);
        await ctx.db.patch(attempt._id, { status: "paused", dispatchId: undefined, lastEventAt: now });
      }
      await patchJobWithRuntime(ctx, row, {
        ...invalidateDeliveryLease(row),
        status: "paused",
        stage: "paused",
        progress: "paused by Daniel",
        nextRunAt: undefined,
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        deliveryLeaseUntil: undefined,
        deliveryLeaseToken: undefined,
      });
      if (row.activeDeliveryAttemptId) {
        const delivery: any = await ctx.db.get(row.activeDeliveryAttemptId);
        if (delivery && delivery.status === "running") await ctx.db.patch(delivery._id, {
          status: "checkpointed", retryReason: "paused by control", leaseUntil: undefined,
          heartbeatAt: now, updatedAt: now,
        });
      }
    }
    else if (a.action === "resume" && row.status === "needs_input" && row.integrationState === "needs_attention") {
      return await resumeIntegrationReconciliation(ctx, row, now);
    }
    else if (a.action === "resume" && ["paused", "stalled"].includes(row.status)) {
      const activeDelivery: any = row.activeDeliveryAttemptId ? await ctx.db.get(row.activeDeliveryAttemptId) : null;
      if (row.verificationVerdict === "pass" && row.reviewReceiptId && activeDelivery) {
        const nextGeneration = Number(activeDelivery.generation) + 1;
        const existing = await deliveryAttemptFor(ctx, a.jobId, row.attempt ?? 1, nextGeneration);
        const nextDeliveryId = existing?._id ?? await ctx.db.insert("deliveryAttempts", {
          jobId: a.jobId, sourceWorkAttempt: row.attempt ?? 1, generation: nextGeneration,
          policy: activeDelivery.policy, status: "checkpointed", parentDeliveryAttemptId: activeDelivery._id,
          ...carriedDeliveryAuthority(activeDelivery), heartbeatAt: now, retries: 0,
          cumulativeRetries: Number(activeDelivery.cumulativeRetries ?? 0),
          currentStep: activeDelivery.currentStep === "receipt" ? "receipt" : "queued",
          retryReason: "resumed by control", createdAt: now, updatedAt: now,
        });
        await patchJobWithRuntime(ctx, row, {
          ...invalidateDeliveryLease(row), status: "pending", stage: "delivery",
          progress: "verified delivery resumed — controller queued", heartbeatAt: now, nextRunAt: now,
          dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, deliveryRunId: undefined,
          deliveryGeneration: nextGeneration, activeDeliveryAttemptId: nextDeliveryId,
        });
        await appendAttemptEvidence(ctx, row, "delivery_resumed", "Paused delivery resumed without rerunning the specialist", {
          stage: "delivery", evidenceKind: "control", eventKey: `control:delivery-resume:${row.attempt ?? 1}:${nextGeneration}`,
        });
        return true;
      }
      const previous = await attemptFor(ctx, a.jobId, row.attempt ?? 1);
      if (previous && !previous.completedAt && previous.status !== "paused") return false;
      // A paused reservation never launched a worker and therefore must not
      // consume a retry budget. A closed launched workspace gets a fresh id.
      const nextAttempt = (row.attempt ?? 1) + (shouldAdvanceAttempt(Boolean(previous?.workerRunId)) ? 1 : 0);
      if (!hasAttemptBudget(nextAttempt, row.maxAttempts ?? 12)) return false;
      await patchJobWithRuntime(ctx, row, {
        ...invalidateDeliveryLease(row),
        status: "pending",
        stage: "queued",
        progress: row.status === "stalled" ? "stalled attempt resumed — fresh workspace queued" : "resumed — queued",
        attempt: nextAttempt,
        startedAt: undefined,
        heartbeatAt: now,
        progressAt: now,
        stalledAt: undefined,
        stallReason: undefined,
        nextRunAt: now,
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        workerRunId: undefined,
        deliveryLeaseUntil: undefined,
        deliveryLeaseToken: undefined,
      });
      if (row.activeDeliveryAttemptId) {
        const delivery: any = await ctx.db.get(row.activeDeliveryAttemptId);
        if (delivery && !["done", "blocked", "abandoned"].includes(delivery.status)) await ctx.db.patch(delivery._id, {
          status: "blocked", outcome: "blocked", currentStep: "terminal", retryReason: "cancelled by control",
          terminalReceiptDigest: await sha256Hex(`blocked:cancelled:${String(a.jobId)}:${row.attempt ?? 1}`),
          completedAt: now, leaseUntil: undefined, heartbeatAt: now, updatedAt: now,
        });
      }
      if (nextAttempt === (row.attempt ?? 1) && previous?.status === "paused") {
        await ctx.db.patch(previous._id, { status: "queued", dispatchId: undefined, lastEventAt: now });
      } else {
        await appendAttemptEvidence(ctx, row, "resume", `${row.status} resumed by Daniel`, {
          stage: "queued", evidenceKind: "control", eventKey: `control:resume:${row.attempt ?? 1}:${now}`,
          attempt: row.attempt ?? 1,
        });
        controlEventEmitted = true;
        await ensureAttempt(ctx, a.jobId, nextAttempt, "pending", now);
        await appendAttemptEvidence(ctx, row, "queued", `Fresh attempt ${nextAttempt} queued after ${row.status}`, {
          stage: "queued", evidenceKind: "intent", eventKey: `intent:${nextAttempt}`, attempt: nextAttempt,
        });
      }
    }
    else if (a.action === "cancel" && !["done", "error", "cancelled"].includes(row.status)) {
      const integrationControl = await controlIntegrationForJob(ctx, row, "cancel");
      if (integrationControl?.reconcile) return true;
      if (["running", "steering"].includes(row.status) && !await closeAttempt("cancelled")) return false;
      if (["pending", "dispatching", "paused"].includes(row.status)) await closeAttempt("cancelled");
      const cancellationResult = "Daniel cancelled the work.";
      const cancellationEvidence = String(row.checkpoint ?? "").slice(0, 1_000);
      if (isSupervisorOwnedJob(row)) {
        await ensureAttempt(
          ctx,
          a.jobId,
          row.attempt ?? 1,
          row.status,
          now,
        );
        await insertFreshTerminalWorkReceipt(ctx, row, row.attempt ?? 1, {
          status: "cancelled",
          terminalCode: "operator_cancelled",
          recoveryDisposition: "operator_stop",
          acceptanceEvidence: [],
          artifacts: [
            `convex://jobs/${String(a.jobId)}/attempt/${row.attempt ?? 1}/control`,
          ],
          verification: "cancelled",
          terminalEventKey: `operator-cancelled:${row.attempt ?? 1}`,
          result: cancellationResult,
          evidence: cancellationEvidence,
        }, now);
      }
      await patchJobWithRuntime(ctx, row, {
        ...invalidateDeliveryLease(row),
        status: "cancelled",
        stage: "cancelled",
        ...(isSupervisorOwnedJob(row)
          ? {
            result: cancellationResult,
            verificationNote: cancellationEvidence,
          }
          : {}),
        completedAt: now,
        progress: "cancelled by Daniel",
        nextRunAt: undefined,
        deliveryLeaseUntil: undefined,
        deliveryLeaseToken: undefined,
      });
      const approvals = await ctx.db
        .query("approvals")
        .withIndex("by_job", (q: any) => q.eq("jobId", String(a.jobId)))
        .take(20);
      for (const approval of approvals) {
        if (approval.status === "pending") await ctx.db.patch(approval._id, { status: "cancelled", resolvedAt: now });
      }
    } else if (a.action === "retry" && ["error", "cancelled"].includes(row.status)) {
      const previous = await attemptFor(ctx, a.jobId, row.attempt ?? 1);
      if (previous && !previous.completedAt) return false;
      if (!hasAttemptBudget((row.attempt ?? 1) + 1, row.maxAttempts ?? 12)) return false;
      const renewApproval = row.approvalRequired === true && row.approvalStatus !== "approved";
      await patchJobWithRuntime(ctx, row, {
        ...invalidateDeliveryLease(row),
        status: renewApproval ? "awaiting_approval" : "pending",
        stage: renewApproval ? "approval" : "queued",
        completedAt: undefined,
        startedAt: undefined,
        heartbeatAt: now,
        progressAt: now,
        attempt: (row.attempt ?? 1) + 1,
        approvalStatus: renewApproval ? "pending" : row.approvalStatus,
        progress: renewApproval ? "retry waiting for Daniel's approval" : "manual retry queued",
        nextRunAt: renewApproval ? undefined : now,
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        workerRunId: undefined,
        deliveryLeaseUntil: undefined,
        deliveryLeaseToken: undefined,
      });
      await ensureAttempt(ctx, a.jobId, (row.attempt ?? 1) + 1, renewApproval ? "awaiting_approval" : "pending", now);
      await appendAttemptEvidence(ctx, row, "retry", "Daniel requested a fresh attempt", {
        stage: renewApproval ? "approval" : "queued", evidenceKind: "control", eventKey: `control:retry:${row.attempt ?? 1}:${now}`,
        attempt: row.attempt ?? 1,
      });
      controlEventEmitted = true;
      await appendAttemptEvidence(ctx, row, renewApproval ? "approval_requested" : "queued",
        renewApproval ? `Fresh attempt ${(row.attempt ?? 1) + 1} awaits approval` : `Fresh attempt ${(row.attempt ?? 1) + 1} queued after retry`, {
          stage: renewApproval ? "approval" : "queued", evidenceKind: "intent", eventKey: `intent:${(row.attempt ?? 1) + 1}`,
          attempt: (row.attempt ?? 1) + 1,
        });
      if (renewApproval) {
        await ctx.db.insert("approvals", {
          jobId: String(a.jobId),
          kind: "consequential-work-retry",
          summary: (row.label || row.task).slice(0, 240),
          risk: row.risk ?? "consequential",
          payload: { repo: row.repo, agentId: row.agentId, reason: row.approvalReason },
          status: "pending",
          requestedAt: now,
        });
      }
    } else if (a.action === "steer" && ["pending", "dispatching", "running", "paused", "stalled", "steering"].includes(row.status)) {
      const steer = String(a.input ?? "").trim().slice(0, 2_000);
      if (!steer) return false;
      // HTTP/Trigger retries of the same explicit user command are idempotent:
      // they must not allocate successive workspaces or consume retry budget.
      if (row.steer === steer && Number(row.steerRevision ?? 0) > 0) return true;
      if (row.pendingWorkOrderRevisionId && row.pendingWorkOrderRevisionDigest) {
        const pending: any = await ctx.db.get(row.pendingWorkOrderRevisionId);
        if (pending?.revisionDigest === row.pendingWorkOrderRevisionDigest
          && pending.steeringInstruction === steer) return true;
      }
      const policyTask = exactTextWorkOrder(`${String(row.policyTask ?? row.task)}\n\nDaniel steering instruction:\n${steer}`);
      const approval = workApprovalPolicy({
        task: policyTask, repo: row.repo, readonly: row.readonly,
        risk: row.risk, approvalRequired: row.approvalRequired,
      });
      const revisionChanges = {
        steer,
        policyTask,
        approvalRequired: approval.required,
        approvalReason: approval.reason,
        deliveryMode: approval.deliveryMode,
        risk: approval.required ? "consequential" : String(row.risk ?? "high"),
      };
      const integrationControl = await controlIntegrationForJob(ctx, row, "steer");
      if (integrationControl?.reconcile) {
        const reconciling: any = await ctx.db.get(row._id) ?? row;
        await stageJobWorkOrderRevision(ctx, reconciling, revisionChanges);
        await patchJobWithRuntime(ctx, reconciling, {
          steerRevision: (row.steerRevision ?? 0) + 1,
          checkpoint: `${row.checkpoint ?? ""}\n\nDaniel steering instruction:\n${steer}`.trim().slice(-6_000),
        });
        return true;
      }
      const nextAttempt = (row.attempt ?? 1) + 1;
      if (!hasAttemptBudget(nextAttempt, row.maxAttempts ?? 12)) return false;
      const priorAttempt = await ensureAttempt(ctx, a.jobId, row.attempt ?? 1, row.status, now);
      if (!priorAttempt.completedAt) await ctx.db.patch(priorAttempt._id, {
        status: "steered", completedAt: now, dispatchId: undefined, lastEventAt: now,
      });
      const activeDelivery: any = row.activeDeliveryAttemptId ? await ctx.db.get(row.activeDeliveryAttemptId) : null;
      if (activeDelivery && !["done", "blocked", "abandoned"].includes(activeDelivery.status)) {
        await ctx.db.patch(activeDelivery._id, {
          status: "abandoned", outcome: "stale", currentStep: "terminal",
          retryReason: "superseded by fresh user steering", completedAt: now,
          leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
          heartbeatAt: now, updatedAt: now,
        });
      }
      const steerRevision = (row.steerRevision ?? 0) + 1;
      await appendAttemptEvidence(ctx, row, "steer", `Daniel steering: ${steer.slice(0, 500)}`, {
        stage: "steering", evidenceKind: "steering",
        eventKey: `control:steer:${row.attempt ?? 1}:${steerRevision}`,
        attempt: row.attempt ?? 1,
      });
      const revised = await transitionJobWorkOrderRevision(ctx, row, revisionChanges, {
        ...invalidateDeliveryLease(row),
        status: approval.required ? "awaiting_approval" : "pending",
        approvalStatus: approval.required ? "pending" : undefined,
        stage: approval.required ? "approval" : "queued",
        attempt: nextAttempt,
        steerRevision,
        checkpoint: `${row.checkpoint ?? ""}\n\nDaniel steering instruction:\n${steer}`.trim().slice(-6_000),
        progress: approval.required
          ? `Daniel supplied steering — fresh attempt ${nextAttempt} awaits protected approval`
          : `Daniel supplied steering — fresh attempt ${nextAttempt} is immediately eligible`,
        startedAt: undefined,
        completedAt: undefined,
        heartbeatAt: now,
        progressAt: now,
        nextRunAt: approval.required ? undefined : now,
        dispatchId: undefined,
        dispatchLeaseUntil: undefined,
        workerRunId: undefined,
        workerRuntime: undefined,
        providerRunState: undefined,
        providerObservedAt: undefined,
        deliveryRunId: undefined,
        activeDeliveryAttemptId: undefined,
        deliveryGeneration: undefined,
        deliveryLeaseUntil: undefined,
        deliveryLeaseToken: undefined,
        integrationAttemptId: undefined,
        integrationState: undefined,
        reviewReceiptId: undefined,
        reviewReceiptDigest: undefined,
        reviewReceiptSignature: undefined,
        verificationVerdict: undefined,
        verificationNote: undefined,
        verifiedAt: undefined,
        deliveryStatus: undefined,
        pullRequestUrl: undefined,
        mergeCommitSha: undefined,
      });
      await ensureAttempt(ctx, a.jobId, nextAttempt, approval.required ? "awaiting_approval" : "pending", now, {
        parentAttempt: row.attempt ?? 1,
        sourceHeadSha: row.sourceHeadSha,
        parentCheckpointHeadSha: priorAttempt.checkpointHeadSha,
      });
      if (approval.required) {
        await ctx.db.insert("approvals", {
          jobId: String(a.jobId), kind: "steering",
          summary: (revised.label || revised.task).slice(0, 240), risk: revised.risk ?? "consequential",
          payload: { repo: revised.repo, agentId: revised.agentId, reason: revised.approvalReason, steer: steer.slice(0, 500) },
          status: "pending", requestedAt: now,
        });
      }
      await appendAttemptEvidence(ctx, row, "queued", `Fresh attempt ${nextAttempt} queued immediately after steering`, {
        stage: "queued", evidenceKind: "intent", eventKey: `intent:${nextAttempt}`, attempt: nextAttempt,
      });
      controlEventEmitted = true;
    } else return false;
    const retryNeedsApproval =
      a.action === "retry" && row.approvalRequired === true && row.approvalStatus !== "approved";
    if (!controlEventEmitted) await appendAttemptEvidence(ctx, row, a.action,
      a.action === "steer" ? `Daniel steering: ${String(a.input ?? "").trim().slice(0, 500)}` : `${a.action} requested by Daniel`,
      { stage: retryNeedsApproval ? "approval" : a.action === "resume" || a.action === "retry" ? "queued" : a.action === "steer" ? "steering" : `${a.action}d`,
        evidenceKind: a.action === "steer" ? "steering" : "control", eventKey: `control:${a.action}:${row.attempt ?? 1}:${a.action === "steer" ? row.steerRevision ?? 0 : now}` });
    return true;
  },
});

