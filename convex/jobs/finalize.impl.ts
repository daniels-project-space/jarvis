import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { ensureGoalNodeHandoff } from "../goalHandoffs";
import { completionReceiptAllowed } from "../../src/lib/durable-attempt-protocol";
import { jobRuntimeFor, patchMissionWithRuntime, patchJobWithRuntime, promoteCompletedJobDependents } from "../controlPlane";
import { insertFreshTerminalWorkReceipt, type RecoveryDisposition } from "../workReceiptAuthority";
import { appendAttemptEvidence, attemptExecutionAuthorityFor, attemptFor, claimedDispatchReceiptForRow, closeClaimedDispatchReceipt, deliveryAttemptFor, hasLiveControllerFence, hasLiveDeliveryLease, isSupervisorOwnedJob, sha256Hex } from "./dispatch-lease-ms.impl";
import { eventIdentity, outcomeAllowed } from "./delivery-outcomes.impl";

export const finalize = mutation({
  args: {
    jobId: v.id("jobs"),
    expectedAttempt: v.number(),
    authorityDigest: v.optional(v.string()),
    status: v.union(v.literal("done"), v.literal("error")),
    terminalCode: v.optional(v.union(
      v.literal("transient_provider_error"),
      v.literal("transient_network_error"),
      v.literal("verification_exhausted"),
      v.literal("worker_terminal_error"),
      v.literal("delivery_blocked"),
    )),
    result: v.optional(v.string()),
    pullRequestUrl: v.optional(v.string()),
    verificationVerdict: v.optional(v.union(v.literal("pass"), v.literal("unavailable"))),
    verificationNote: v.optional(v.string()),
    resultDigest: v.optional(v.string()),
    evidenceDigest: v.optional(v.string()),
    reviewReceiptSignature: v.optional(v.string()),
    reviewReceiptKeyId: v.optional(v.string()),
    reviewDiffSha256: v.optional(v.string()),
    reviewReceiptJson: v.optional(v.string()),
    deliveryLeaseOwner: v.optional(v.string()),
    deliveryLeaseToken: v.optional(v.string()),
    deliveryLeaseVersion: v.optional(v.number()),
    sourceWorkAttempt: v.optional(v.number()),
    deliveryGeneration: v.optional(v.number()),
    deliveryRunId: v.optional(v.string()),
    deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt) return false;
    const executionAuthority = await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest);
    if (!executionAuthority) return false;
    if (!await claimedDispatchReceiptForRow(ctx, row, a.deliveryRunId ?? row.workerRunId)) return false;
    if (row.repo && !hasLiveDeliveryLease(row, a)) return false;
    const delivery = a.deliveryGeneration === undefined ? null : await deliveryAttemptFor(ctx, a.jobId, Number(a.sourceWorkAttempt), Number(a.deliveryGeneration));
    if (row.repo && (!delivery || !hasLiveControllerFence(row, delivery, a))) return false;
    if (row.repo) {
      const successfulOutcomes = new Set(["protected_draft", "read_only_complete", "no_change", "merged"]);
      const terminalOutcome = String(delivery?.outcome ?? "");
      if (delivery?.currentStep !== "receipt" || !outcomeAllowed(String(delivery.policy), terminalOutcome)) return false;
      if (a.status === "done" ? !successfulOutcomes.has(terminalOutcome) : !["blocked", "needs_attention"].includes(terminalOutcome)) return false;
    }
    // A completed job is called "verified" only when the supervisor actually
    // returned pass. This invariant lives in Convex, not only in the runner.
    if (a.status === "done" && (a.verificationVerdict !== "pass" || !completionReceiptAllowed(a))) return false;
    // Repository completion is impossible unless the controller persisted its
    // signed checkout review before any delivery continuation. Convex checks
    // immutable binding fields; the Trigger controller validates the HMAC with
    // its private stable authority before it ever sends this mutation.
    if (a.status === "done" && row.repo && (!row.reviewReceiptId || !row.reviewReceiptDigest || !row.reviewReceiptSignature)) return false;
    if (a.status === "done" && row.repo) {
      const review: any = await ctx.db.get(row.reviewReceiptId as any);
      if (!review || review.jobId !== a.jobId || review.attempt !== a.expectedAttempt
        || review.receiptDigest !== row.reviewReceiptDigest || review.signature !== row.reviewReceiptSignature
        || review.authorityDigest !== executionAuthority.authorityDigest
        || review.workOrderRevisionDigest !== executionAuthority.workOrderRevisionDigest
        || review.diffSha256 !== a.reviewDiffSha256 || review.signature !== a.reviewReceiptSignature
        || a.reviewReceiptKeyId !== review.keyId || delivery?.reviewKeyId !== review.keyId) return false;
    }
    const normalizedResult = String(a.result ?? "").slice(0, 4_000);
    const normalizedNote = String(a.verificationNote ?? "").slice(0, 1_000);
    if (a.status === "done" && (
      a.resultDigest !== await sha256Hex(normalizedResult)
      || a.evidenceDigest !== await sha256Hex(normalizedNote)
    )) return false;
    const now = Date.now();
    const success = a.status === "done";
    const delivered = success && row.deliveryStatus === "merged";
    const activity = success ? null : await jobRuntimeFor(ctx, a.jobId);
    const finalPercent = success ? 100 : activity?.percent ?? row.percent;
    const finalProgress = success
      ? delivered ? "verified, merged and handed to deployment" : "verified and complete"
      : activity?.progress ?? row.progress;
    const finalPatch = {
      status: a.status,
      result: normalizedResult || undefined,
      pullRequestUrl: a.pullRequestUrl,
      completedAt: now,
      heartbeatAt: now,
      stage: success ? (delivered ? "delivered" : "verified") : a.status,
      percent: finalPercent,
      progress: finalProgress,
      verificationVerdict: a.verificationVerdict,
      verificationNote: normalizedNote || undefined,
      verifiedAt: success ? now : undefined,
    };
    const terminalEventKey = `terminal:${a.expectedAttempt}:${a.status}:${a.status === "done" ? a.resultDigest : eventIdentity(`${a.result ?? ""}|${a.verificationNote ?? ""}`)}`;
    const priorReceipts = await ctx.db.query("workReceipts")
      .withIndex("by_job_attempt", (q) =>
        q.eq("jobId", a.jobId).eq("attempt", a.expectedAttempt)
      )
      .take(2);
    const artifacts = [row.branch, a.pullRequestUrl ?? row.pullRequestUrl, row.mergeCommitSha]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .slice(0, 8);
    // Read-only and failure outcomes still retain one concrete reference to
    // the exact durable attempt rather than treating result prose as evidence.
    if (!artifacts.length) {
      artifacts.push(
        `convex://jobs/${String(a.jobId)}/attempt/${a.expectedAttempt}/result`,
      );
    }
    const terminalCode = success
      ? "verified_success"
      : a.terminalCode ?? (row.repo ? "delivery_blocked" : "worker_terminal_error");
    const recoveryDisposition: RecoveryDisposition = success
      ? "none"
      : ["transient_provider_error", "transient_network_error"].includes(
          terminalCode,
        )
        ? "retryable"
        : terminalCode === "verification_exhausted"
          ? "remediable"
          : "operator_stop";
    if (priorReceipts.length > 0 && !isSupervisorOwnedJob(row)) return false;
    await insertFreshTerminalWorkReceipt(
      ctx,
      row,
      a.expectedAttempt,
      {
        status: success ? "succeeded" : "failed",
        terminalCode,
        recoveryDisposition,
        acceptanceEvidence: success && normalizedNote
          ? [normalizedNote]
          : [],
        artifacts,
        verification: success ? "pass" : a.verificationVerdict ?? "unavailable",
        deliveryOutcome: delivery?.outcome,
        terminalEventKey,
        result: normalizedResult,
        evidence: normalizedNote,
        reviewReceiptSignature: a.reviewReceiptSignature,
        reviewDiffSha256: a.reviewDiffSha256,
        reviewReceiptId: row.reviewReceiptId,
        reviewReceiptDigest: row.reviewReceiptDigest,
      },
      now,
    );
    await patchJobWithRuntime(ctx, row, finalPatch);
    if (delivery) await ctx.db.patch(delivery._id, {
      status: success ? "done" : "blocked",
      currentStep: "terminal",
      terminalReceiptDigest: success ? a.resultDigest : await sha256Hex(`${String(delivery.outcome)}:${normalizedResult}`),
      completedAt: now,
      leaseUntil: undefined,
      heartbeatAt: now,
      updatedAt: now,
    });
    await closeClaimedDispatchReceipt(
      ctx,
      row,
      a.deliveryRunId ?? row.workerRunId,
      success ? "terminal completion receipt persisted" : "terminal failure receipt persisted",
      now,
    );
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (attempt) await ctx.db.patch(attempt._id, {
      status: success ? "done" : "error",
      completedAt: now,
      lastEventAt: now,
    });
    await appendAttemptEvidence(ctx, row, a.status,
      success ? delivered ? "Work verified and merged automatically" : "Work verified and complete" : (a.result ?? a.status),
      { stage: success ? (delivered ? "delivered" : "verified") : a.status, percent: finalPercent, evidenceKind: success ? "completion_receipt" : "terminal", eventKey: terminalEventKey },
    );
    if (success) {
      const completed = { ...row, ...finalPatch };
      await ensureGoalNodeHandoff(ctx, completed);
      await promoteCompletedJobDependents(ctx, completed, now);
    }
    if (row.missionId) {
      const missionId = ctx.db.normalizeId("missions", row.missionId);
      if (missionId) {
        const mission = await ctx.db.get(missionId);
        const jobs = await ctx.db
          .query("jobs")
          .withIndex("by_mission", (q: any) => q.eq("missionId", row.missionId))
          .take(100);
        if (mission && mission.mode === "goal") {
          const stage = mission.phase === "refining" ? "refining" : mission.phase === "building" ? "building" : null;
          if (stage) {
            const wave = mission.revisionWave ?? 0;
            const phaseJobs = jobs.filter((job: any) => job.goalStage === stage && (job.goalWave ?? 0) === wave);
            const finished = phaseJobs.filter((job: any) => ["done", "error", "cancelled"].includes(job.status)).length;
            const start = stage === "building" ? 12 : Math.min(90, 84 + wave * 3);
            const end = stage === "building" ? 78 : Math.min(96, start + 6);
            await patchMissionWithRuntime(ctx, mission, {
              percent: Math.max(mission.percent ?? 0, Math.round(start + ((end - start) * finished) / Math.max(1, phaseJobs.length))),
              updatedAt: now,
            });
          }
        } else if (mission) {
          const finished = jobs.filter((j: any) => ["done", "error", "cancelled"].includes(j.status)).length;
          await patchMissionWithRuntime(ctx, mission, {
            phase: finished >= mission.agentCount ? "reviewing" : "executing",
            percent: Math.min(88, Math.round((finished / Math.max(1, mission.agentCount)) * 88)),
            updatedAt: now,
          });
        }
      }
    }
    if (row.agentId) {
      const agent = await ctx.db
        .query("agentProfiles")
        .withIndex("by_slug", (q: any) => q.eq("slug", row.agentId))
        .first();
      if (agent) {
        const previousRuns = agent.completedJobs + agent.failedJobs;
        const durationMs = Math.max(0, now - (row.startedAt ?? row.createdAt));
        const averageDurationMs = Math.round(
          ((agent.averageDurationMs ?? durationMs) * previousRuns + durationMs) / Math.max(1, previousRuns + 1),
        );
        await ctx.db.patch(agent._id, {
          completedJobs: agent.completedJobs + (success ? 1 : 0),
          failedJobs: agent.failedJobs + (success ? 0 : 1),
          averageDurationMs,
          updatedAt: now,
        });
      }
    }
    // Evidence-backed maintenance launched by Sentry owns an attention item.
    // Resolve it with the job lifecycle so a later insight sweep cannot
    // redispatch the same repair after the worker has already finished.
    const ownedAttention = await ctx.db
      .query("attentionItems")
      .withIndex("by_jobId", (q: any) => q.eq("jobId", String(a.jobId)))
      .first();
    if (ownedAttention) {
      await ctx.db.patch(ownedAttention._id, {
        status: success ? "resolved" : "open",
        updatedAt: now,
      });
    }
    return true;
  },
});

