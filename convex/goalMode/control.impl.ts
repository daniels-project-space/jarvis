import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { shouldPauseGoalJob } from "../../src/lib/goal-job-lifecycle";
import { requireActor } from "../controlAuth";
import { GOAL_VALIDATOR_TASK_MAX_CHARS, type GoalRefinement, type GoalValidation } from "../../src/lib/goal-mode";
import { ensureWorkAttempt, patchJobWithRuntime, patchMissionWithRuntime, readExactWorkAttempt, stageJobWorkOrderRevision, transitionJobWorkOrderRevision } from "../controlPlane";
import { controlIntegrationForJob } from "../goalIntegration";
import { GOAL_DAG_MAX_NODES } from "../../src/lib/goal-dag";
import { ensureGoalSteeringApproval, goalSteeringRevision, resetGoalJob } from "./record-validation.impl";
import { TERMINAL, recordMissionEvent, resolveGoalAttention } from "./terminal.impl";
import { enqueueRefinements, queueExternalRevision } from "./claim-advance.impl";
import { validatorTaskForMission } from "./validator-audit-snapshot.impl";

export const control = mutation({
  args: {
    id: v.id("missions"),
    action: v.union(v.literal("pause"), v.literal("resume"), v.literal("cancel"), v.literal("steer")),
    input: v.optional(v.string()),
    authTokenHash: v.optional(v.string()),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const mission = await ctx.db.get(args.id);
    if (!mission || mission.mode !== "goal") return false;
    const jobs = await ctx.db
      .query("jobs")
      .withIndex("by_mission", (q: any) => q.eq("missionId", String(args.id)))
      .take(100);
    const now = Date.now();
    if (Array.isArray(mission.splitChildMissionIds) && mission.splitChildMissionIds.length) {
      if (mission.planDigest && mission.planGeneration) {
        if (mission.status === "done") return false;
        if (mission.status === "cancelled") return args.action === "cancel";
        const nodes = await ctx.db.query("goalPlanNodes")
          .withIndex("by_parent_generation", (q: any) => q.eq("parentMissionId", mission._id)
            .eq("planGeneration", Number(mission.planGeneration))).take(GOAL_DAG_MAX_NODES + 1);
        if (nodes.length !== Number(mission.planNodeCount ?? 0) || nodes.length > GOAL_DAG_MAX_NODES) return false;
        const nodeJobs: any[] = await Promise.all(nodes.map((node: any) => ctx.db.get(node.jobId)));
        if (nodeJobs.some((job) => !job)) return false;
        if (mission.validatorJobId) {
          const validatorId = ctx.db.normalizeId("jobs", mission.validatorJobId);
          const validator: any = validatorId ? await ctx.db.get(validatorId) : null;
          if (validator && !nodeJobs.some((job) => job._id === validator._id)) nodeJobs.push(validator);
        }
        if (args.action === "steer") {
          const steer = String(args.input ?? "").trim().slice(0, 2_000);
          if (!steer) return false;
          if (mission.steer === steer && Number(mission.steerRevision ?? 0) > 0) return true;
          let reconciliationPending = false;
          for (const job of nodeJobs) {
            if (["done", "error", "cancelled"].includes(job.status)) continue;
            const integrationControl = await controlIntegrationForJob(ctx, job, "steer");
            reconciliationPending ||= Boolean(integrationControl?.reconcile);
            const current: any = await ctx.db.get(job._id);
            if (!current) return false;
            const jobSteerRevision = Number(current.steerRevision ?? 0) + 1;
            const revision = goalSteeringRevision(current, steer);
            const steerPatch = {
              steerRevision: jobSteerRevision,
              checkpoint: `${current.checkpoint ?? ""}\n\nDaniel steering instruction:\n${steer}`.trim().slice(-6_000),
              progress: "Split-parent steering preserved this node scope and queued a fresh execution generation",
            };
            if (integrationControl?.reconcile) {
              await stageJobWorkOrderRevision(ctx, current, revision.changes);
              await patchJobWithRuntime(ctx, current, steerPatch);
            } else {
              const attemptLookup = await readExactWorkAttempt(
                ctx,
                current._id,
                Number(current.attempt ?? 1),
              );
              if (attemptLookup.kind === "ambiguous") return false;
              const attempt = attemptLookup.kind === "exact"
                ? attemptLookup.attempt
                : null;
              // Steering an admitted but never-dispatched node revises the
              // sealed work order in place; it cannot manufacture a spent
              // execution generation. Once a worker lineage exists, steering
              // closes it and allocates the next immutable attempt.
              const nextAttempt = Number(current.attempt ?? 1) + (attempt ? 1 : 0);
              if (nextAttempt > Number(current.maxAttempts ?? 12)) return false;
              if (attempt && !attempt.completedAt) await ctx.db.patch(attempt._id, {
                status: "steered", completedAt: now, dispatchId: undefined, lastEventAt: now,
              });
              const activeDelivery: any = current.activeDeliveryAttemptId ? await ctx.db.get(current.activeDeliveryAttemptId) : null;
              if (activeDelivery && !["done", "blocked", "abandoned"].includes(activeDelivery.status)) {
                await ctx.db.patch(activeDelivery._id, {
                  status: "abandoned", outcome: "stale", currentStep: "terminal",
                  retryReason: "superseded by parent mission steering", completedAt: now,
                  leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
                  heartbeatAt: now, updatedAt: now,
                });
              }
              const revised = await transitionJobWorkOrderRevision(ctx, current, revision.changes, {
                ...steerPatch,
                status: revision.approval.required ? "awaiting_approval" : "pending",
                approvalStatus: revision.approval.required ? "pending" : undefined,
                stage: revision.approval.required ? "approval" : "queued", attempt: nextAttempt,
                startedAt: undefined, completedAt: undefined, heartbeatAt: now, progressAt: now,
                nextRunAt: revision.approval.required ? undefined : now,
                dispatchId: undefined, dispatchLeaseUntil: undefined, workerRunId: undefined, workerRuntime: undefined,
                providerRunState: undefined, providerObservedAt: undefined,
                deliveryLeaseVersion: Math.max(0, Number(current.deliveryLeaseVersion ?? 0)) + 1,
                deliveryLeaseOwner: undefined, deliveryLeaseToken: undefined, deliveryLeaseUntil: undefined,
                deliveryRunId: undefined, activeDeliveryAttemptId: undefined, deliveryGeneration: undefined,
                integrationAttemptId: undefined, integrationState: undefined,
                reviewReceiptId: undefined, reviewReceiptDigest: undefined, reviewReceiptSignature: undefined,
                verificationVerdict: undefined, verificationNote: undefined, verifiedAt: undefined,
              });
              if (attempt) await ensureWorkAttempt(ctx, revised, nextAttempt,
                revision.approval.required ? "awaiting_approval" : "pending", now, {
                  parentAttempt: Number(current.attempt ?? 1),
                  parentCheckpointHeadSha: attempt.checkpointHeadSha,
                });
              await ensureGoalSteeringApproval(ctx, revised, steer, now);
            }
          }
          await patchMissionWithRuntime(ctx, mission, {
            steer, steerRevision: Number(mission.steerRevision ?? 0) + 1,
            controlRequested: reconciliationPending ? "steer" : undefined,
            controlRequestedAt: reconciliationPending ? now : undefined, updatedAt: now,
          });
          await recordMissionEvent(ctx, String(mission._id), "goal_split_steer",
            "Split-parent steering reached every unfinished immutable node", "steering", mission.percent,
            { planDigest: mission.planDigest, planGeneration: mission.planGeneration, reconciliationPending });
          return true;
        }
        if ((args.action === "pause" && mission.status === "paused")
          || (args.action === "resume" && (mission.status === "split" || (mission.status === "running" && mission.phase === "validating")))
          || (args.action === "cancel" && mission.status === "cancelled")) return true;
        let reconciliationPending = false;
        for (const job of nodeJobs) {
          if (args.action === "resume") {
            const retryCompletedValidator = String(job._id) === mission.validatorJobId && mission.status === "needs_input" && job.status === "done";
            if (["paused", "error", "needs_input"].includes(job.status) || retryCompletedValidator) {
              await resetGoalJob(ctx, job, now, job.status === "needs_input" || retryCompletedValidator);
            }
            continue;
          }
          const result = await controlIntegrationForJob(ctx, job, args.action);
          reconciliationPending ||= Boolean(result?.reconcile);
          const current: any = await ctx.db.get(job._id);
          if (!current || current.integrationState === `${args.action}_requested` || TERMINAL.has(current.status)) continue;
          await patchJobWithRuntime(ctx, current, args.action === "pause" ? {
            status: "paused", stage: "paused", progress: "split parent paused", nextRunAt: undefined,
          } : {
            status: "cancelled", stage: "cancelled", progress: "split parent cancelled", completedAt: now, nextRunAt: undefined,
          });
        }
        for (const childId of mission.splitChildMissionIds.slice(0, GOAL_DAG_MAX_NODES)) {
          const child: any = await ctx.db.get(childId);
          if (!child || child.parentMissionId !== mission._id || child.planDigest !== mission.planDigest) return false;
          if (child.status === "done") continue;
          await patchMissionWithRuntime(ctx, child, args.action === "resume" ? {
            status: "running", phase: "building", pausedPhase: undefined, failureReason: undefined, updatedAt: now,
          } : reconciliationPending ? {
            controlRequested: args.action, controlRequestedAt: now, pausedPhase: child.phase, updatedAt: now,
          } : args.action === "pause" ? {
            status: "paused", phase: "paused", pausedPhase: "building", updatedAt: now,
          } : { status: "cancelled", phase: "cancelled", completedAt: now, updatedAt: now });
        }
        await patchMissionWithRuntime(ctx, mission, args.action === "resume" ? {
          status: mission.pausedPhase === "validating" ? "running" : "split",
          phase: mission.pausedPhase === "validating" ? "validating" : "split", pausedPhase: undefined, controlRequested: undefined,
          controlRequestedAt: undefined, failureReason: undefined, updatedAt: now,
        } : reconciliationPending ? {
          status: "split", phase: "split", controlRequested: args.action, controlRequestedAt: now,
          pausedPhase: "split", updatedAt: now,
        } : args.action === "pause" ? {
          status: "paused", phase: "paused", pausedPhase: mission.phase === "validating" ? "validating" : "split", updatedAt: now,
        } : { status: "cancelled", phase: "cancelled", completedAt: now, updatedAt: now });
        await recordMissionEvent(ctx, String(mission._id), `goal_split_${args.action}`,
          `Split parent ${args.action} applied to ${nodeJobs.length} immutable nodes`, args.action, mission.percent,
          { planDigest: mission.planDigest, planGeneration: mission.planGeneration, reconciliationPending });
        return true;
      }
      if (args.action === "steer") return false;
      if ((args.action === "pause" && mission.status === "paused")
        || (args.action === "resume" && mission.status === "split")
        || (args.action === "cancel" && mission.status === "cancelled")) return true;
      let reconciliationPending = false;
      for (const childId of mission.splitChildMissionIds) {
        const child: any = await ctx.db.get(childId);
        if (!child || child.parentMissionId !== mission._id) return false;
        const childJobs = await ctx.db.query("jobs")
          .withIndex("by_mission", (q: any) => q.eq("missionId", String(child._id))).take(100);
        if (args.action === "resume") {
          if (child.status !== "paused") continue;
          for (const childJob of childJobs) if (childJob.status === "paused") await resetGoalJob(ctx, childJob, now);
          await patchMissionWithRuntime(ctx, child, {
            status: "running", phase: child.pausedPhase ?? "planning", pausedPhase: undefined,
            failureReason: undefined, updatedAt: now,
          });
          continue;
        }
        let childReconciliation = false;
        for (const childJob of childJobs) {
          const result = await controlIntegrationForJob(ctx, childJob, args.action);
          childReconciliation ||= Boolean(result?.reconcile);
        }
        reconciliationPending ||= childReconciliation;
        for (const childJob of childJobs) {
          const current: any = await ctx.db.get(childJob._id);
          if (!current || current.integrationState === `${args.action}_requested` || TERMINAL.has(current.status)) continue;
          await patchJobWithRuntime(ctx, current, args.action === "pause" ? {
            status: "paused", stage: "paused", progress: "split parent paused", nextRunAt: undefined,
          } : {
            status: "cancelled", stage: "cancelled", progress: "split parent cancelled", completedAt: now, nextRunAt: undefined,
          });
        }
        await patchMissionWithRuntime(ctx, child, childReconciliation ? {
          controlRequested: args.action, controlRequestedAt: now, pausedPhase: child.pausedPhase ?? child.phase,
          activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined, integrationLeaseToken: undefined,
          integrationLeaseUntil: undefined, updatedAt: now,
        } : args.action === "pause" ? {
          status: "paused", phase: "paused", pausedPhase: child.phase, updatedAt: now,
        } : {
          status: "cancelled", phase: "cancelled", completedAt: now, updatedAt: now,
        });
      }
      await patchMissionWithRuntime(ctx, mission, args.action === "resume" ? {
        status: "split", phase: "split", pausedPhase: undefined, controlRequested: undefined,
        controlRequestedAt: undefined, failureReason: undefined, updatedAt: now,
      } : reconciliationPending ? {
        status: "split", phase: "split", controlRequested: args.action, controlRequestedAt: now,
        pausedPhase: "split", updatedAt: now,
      } : args.action === "pause" ? {
        status: "paused", phase: "paused", pausedPhase: "split", updatedAt: now,
      } : {
        status: "cancelled", phase: "cancelled", completedAt: now, updatedAt: now,
      });
      await recordMissionEvent(ctx, String(mission._id), `goal_split_${args.action}`,
        `Split parent ${args.action} propagated to ${mission.splitChildMissionIds.length} repository child missions`,
        args.action, mission.percent, { reconciliationPending });
      return true;
    }
    let externalControl: "pause" | "resume" | "retry" | null = null;
    if ((args.action === "pause" || args.action === "cancel") && !["done", "cancelled"].includes(mission.status)) {
      let reconciliationPending = false;
      for (const job of jobs) {
        const result = await controlIntegrationForJob(ctx, job, args.action);
        reconciliationPending ||= Boolean(result?.reconcile);
      }
      if (reconciliationPending) {
        for (const job of jobs) {
          const current: any = await ctx.db.get(job._id);
          if (!current || current.integrationState === `${args.action}_requested` || TERMINAL.has(current.status)) continue;
          await patchJobWithRuntime(ctx, current, args.action === "pause" ? {
            status: "paused", stage: "paused", progress: "Goal Mode pause requested", nextRunAt: undefined,
          } : {
            status: "cancelled", stage: "cancelled", progress: "Goal Mode cancel requested", completedAt: now, nextRunAt: undefined,
          });
        }
        await patchMissionWithRuntime(ctx, mission, {
          controlRequested: args.action, controlRequestedAt: now,
          pausedPhase: mission.pausedPhase ?? mission.phase,
          activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined,
          integrationLeaseToken: undefined, integrationLeaseUntil: undefined, updatedAt: now,
        });
        await recordMissionEvent(ctx, String(args.id), `${args.action}_requested`,
          `Goal Mode ${args.action} is reconciling an in-flight provider effect`, String(mission.phase ?? "goal"), mission.percent);
        return true;
      }
    }
    if (args.action === "pause" && mission.status === "running") {
      if (mission.externalRunId && mission.externalStatus !== "shipped") externalControl = "pause";
      await patchMissionWithRuntime(ctx, mission, {
        status: "paused", pausedPhase: mission.phase, phase: "paused",
        activeIntegrationAttemptId: undefined, integrationLeaseOwner: undefined,
        integrationLeaseToken: undefined, integrationLeaseUntil: undefined, updatedAt: now,
      });
      if (mission.activeIntegrationAttemptId) {
        const integration: any = await ctx.db.get(mission.activeIntegrationAttemptId);
        if (integration && !["integrated", "conflict", "stale", "cancelled", "exhausted", "parked"].includes(integration.status)) {
          await ctx.db.patch(integration._id, {
            status: "queued",
            leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
            retryReason: "paused by mission control", updatedAt: now,
          });
        }
      }
      for (const job of jobs) {
        if (shouldPauseGoalJob(job.status)) {
          await patchJobWithRuntime(ctx, job, {
            status: "paused",
            stage: "paused",
            progress: "Goal Mode paused by Daniel",
            nextRunAt: undefined,
            dispatchId: undefined,
            dispatchLeaseUntil: undefined,
            workerRunId: undefined,
            deliveryLeaseOwner: undefined,
            deliveryLeaseToken: undefined,
            deliveryLeaseUntil: undefined,
          });
          if (job.activeDeliveryAttemptId) {
            const delivery: any = await ctx.db.get(job.activeDeliveryAttemptId);
            if (delivery && !["done", "blocked", "abandoned"].includes(delivery.status)) await ctx.db.patch(delivery._id, {
              status: "checkpointed", leaseOwner: undefined, leaseToken: undefined, leaseUntil: undefined,
              retryReason: "paused by mission control", heartbeatAt: now, updatedAt: now,
            });
          }
        }
      }
    } else if (args.action === "resume" && mission.status === "paused") {
      const restoredPhase = mission.pausedPhase ?? "building";
      if (mission.externalRunId && mission.externalStatus !== "shipped" && ["building", "factory approval", "factory refinement"].includes(restoredPhase)) externalControl = "resume";
      for (const job of jobs) {
        if (job.status === "paused") await resetGoalJob(ctx, job, now);
      }
      await patchMissionWithRuntime(ctx, mission, {
        status: "running",
        phase: restoredPhase,
        pausedPhase: undefined,
        failureReason: undefined,
        advanceLeaseUntil: undefined,
        updatedAt: now,
      });
      await resolveGoalAttention(ctx, args.id);
    } else if (args.action === "resume" && mission.status === "needs_input") {
      // Factory approval is a protected human gate. Jarvis monitors it but
      // never turns a generic Resume click into an approval.
      if (mission.phase === "factory approval") return false;
      const refinements = Array.isArray(mission.pendingRefinements) ? mission.pendingRefinements as GoalRefinement[] : [];
      if (
        refinements.length &&
        mission.externalKind === "app-factory" &&
        mission.externalRunId &&
        mission.validation?.verdict === "refine"
      ) {
        const alreadyQueued = mission.externalRevisionRequested === "pending";
        const nextWave = alreadyQueued
          ? Number(mission.externalRevisionWave ?? Number(mission.revisionWave ?? 0) + 1)
          : Number(mission.revisionWave ?? 0) + 1;
        await queueExternalRevision(ctx, mission, mission.validation as GoalValidation, nextWave, {
          extendBudget: !alreadyQueued,
          eventType: alreadyQueued ? "goal_factory_refinement_retried" : "goal_factory_extension_queued",
        });
      } else if (refinements.length) {
        const nextWave = Number(mission.revisionWave ?? 0) + 1;
        const ids = await enqueueRefinements(ctx, mission, refinements, nextWave);
        await patchMissionWithRuntime(ctx, mission, {
          status: "running",
          phase: "refining",
          revisionWave: nextWave,
          maxRevisionWaves: Math.max(nextWave, Number(mission.maxRevisionWaves ?? 2) + 1),
          pendingRefinements: undefined,
          failureReason: undefined,
          agentCount: Number(mission.agentCount ?? 0) + ids.length,
          updatedAt: now,
        });
      } else if (["planning", "validating"].includes(mission.pausedPhase ?? "")) {
        const phase = String(mission.pausedPhase);
        const jobId = phase === "planning" ? mission.planningJobId : mission.validatorJobId;
        const job = jobs.find((candidate) => String(candidate._id) === jobId);
        if (!job) return false;
        let resetJob = job;
        if (phase === "validating") {
          const nextTask = (await validatorTaskForMission(ctx, mission, jobs)).slice(0, GOAL_VALIDATOR_TASK_MAX_CHARS);
          resetJob = await transitionJobWorkOrderRevision(ctx, job, { task: nextTask, policyTask: nextTask });
        }
        if (!(await resetGoalJob(ctx, resetJob, now, true))) return false;
        await patchMissionWithRuntime(ctx, mission, {
          status: "running",
          phase,
          pausedPhase: undefined,
          failureReason: undefined,
          advanceLeaseUntil: undefined,
          updatedAt: now,
        });
      } else if (["building", "refining"].includes(mission.pausedPhase ?? "")) {
        const phase = String(mission.pausedPhase);
        const stage = phase === "refining" ? "refining" : "building";
        const wave = phase === "refining" ? Number(mission.revisionWave ?? 0) : 0;
        const phaseJobs = jobs.filter((job) => job.goalStage === stage && Number(job.goalWave ?? 0) === wave);
        let reset = 0;
        for (const job of phaseJobs) if (await resetGoalJob(ctx, job, now)) reset += 1;
        if (!reset && mission.externalRunId) {
          externalControl = mission.externalStatus === "failed"
            ? "retry"
            : mission.externalStatus === "paused" ? "resume" : null;
          await patchMissionWithRuntime(ctx, mission, {
            status: "running",
            phase: "building",
            pausedPhase: undefined,
            failureReason: undefined,
            externalPollFailures: 0,
            externalPollError: undefined,
            externalPollAlertedAt: undefined,
            updatedAt: now,
          });
        } else if (!reset) return false;
        else {
          await patchMissionWithRuntime(ctx, mission, {
            status: "running",
            phase,
            pausedPhase: undefined,
            failureReason: undefined,
            advanceLeaseUntil: undefined,
            updatedAt: now,
          });
        }
      } else if (mission.externalRunId) {
        externalControl = mission.externalStatus === "failed"
          ? "retry"
          : mission.externalStatus === "paused" ? "resume" : null;
        await patchMissionWithRuntime(ctx, mission, {
          status: "running",
          phase: "building",
          pausedPhase: undefined,
          failureReason: undefined,
          externalPollFailures: 0,
          externalPollError: undefined,
          externalPollAlertedAt: undefined,
          updatedAt: now,
        });
      } else return false;
      await resolveGoalAttention(ctx, args.id);
    } else if (args.action === "cancel" && !["done", "cancelled"].includes(mission.status)) {
      if (mission.externalRunId && mission.externalStatus !== "shipped") externalControl = "pause";
      await patchMissionWithRuntime(ctx, mission, {
        status: "cancelled",
        phase: "cancelled",
        activeIntegrationAttemptId: undefined,
        integrationLeaseOwner: undefined,
        integrationLeaseToken: undefined,
        integrationLeaseUntil: undefined,
        externalRevisionRequested: undefined,
        externalRevisionWave: undefined,
        externalRevisionUpdatedAt: now,
        completedAt: now,
        updatedAt: now,
      });
      for (const job of jobs) {
        if (!TERMINAL.has(job.status)) {
          await patchJobWithRuntime(ctx, job, { status: "cancelled", stage: "cancelled", progress: "Goal Mode cancelled by Daniel", completedAt: now, nextRunAt: undefined });
        }
        if (job.activeDeliveryAttemptId) {
          const delivery: any = await ctx.db.get(job.activeDeliveryAttemptId);
          const integration = job.integrationAttemptId ? await ctx.db.get(job.integrationAttemptId) : null;
          if (delivery && integration?.terminalReceiptDigest && !["done", "blocked", "abandoned"].includes(delivery.status)) await ctx.db.patch(delivery._id, {
            status: "blocked", outcome: "cancelled", currentStep: "terminal",
            terminalReceiptDigest: integration.terminalReceiptDigest, leaseOwner: undefined, leaseToken: undefined,
            leaseUntil: undefined, completedAt: now, heartbeatAt: now, updatedAt: now,
          });
        }
        const approvals = await ctx.db
          .query("approvals")
          .withIndex("by_job", (q: any) => q.eq("jobId", String(job._id)))
          .take(20);
        for (const approval of approvals) {
          if (approval.status === "pending") await ctx.db.patch(approval._id, { status: "cancelled", resolvedAt: now });
        }
      }
      await resolveGoalAttention(ctx, args.id);
    } else return false;
    if (externalControl) {
      await patchMissionWithRuntime(ctx, mission, {
        externalControlRequested: externalControl,
        externalControlUpdatedAt: now,
        externalActionFailures: 0,
        externalActionError: undefined,
        externalActionAlertedAt: undefined,
        updatedAt: now,
      });
    }
    await recordMissionEvent(ctx, String(args.id), args.action, `Goal Mode ${args.action} requested by Daniel`, args.action, mission.percent);
    return true;
  },
});

