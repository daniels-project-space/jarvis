import { query } from "../_generated/server";
import { validatorTask, type GoalPlan } from "../../src/lib/goal-mode";
import { patchJobWithRuntime, patchMissionWithRuntime } from "../controlPlane";
import { GOAL_DAG_MAX_NODES } from "../../src/lib/goal-dag";
import { COORDINATOR_RECEIPT_FRESH_MS } from "./latest-coordinator-receipt.impl";
import { recordMissionEvent, upsertGoalAttention } from "./terminal.impl";

async function validatorAuditSnapshot(ctx: any, mission: any, jobs: any[]): Promise<string> {
  const capturedAt = Date.now();
  const [eventRows, receipt] = await Promise.all([
    ctx.db
      .query("workEvents")
      .withIndex("by_mission", (q: any) => q.eq("missionId", String(mission._id)))
      .order("desc")
      .take(200),
    ctx.db.query("goalCoordinatorReceipts").withIndex("by_createdAt").order("desc").first(),
  ]);
  const pauseResumeEvents = eventRows
    .filter((event: any) => event.type === "pause" || event.type === "resume")
    .slice(0, 20)
    .reverse()
    .map((event: any) => ({
      id: String(event._id),
      type: event.type,
      message: event.message,
      stage: event.stage ?? null,
      percent: event.percent ?? null,
      createdAt: event.createdAt,
    }));
  const coordinator = receipt
    ? {
        id: String(receipt._id),
        createdAt: receipt.createdAt,
        ageMs: Math.max(0, capturedAt - receipt.createdAt),
        fresh: capturedAt - receipt.createdAt < COORDINATOR_RECEIPT_FRESH_MS,
        deploymentVersion: receipt.deploymentVersion,
        demandNeeded: receipt.demandNeeded,
        demandReasons: receipt.demandReasons,
        controls: {
          checked: receipt.controlsChecked,
          applied: receipt.controlsApplied,
          blocked: receipt.controlsBlocked,
        },
        revisions: {
          checked: receipt.revisionsChecked,
          applied: receipt.revisionsApplied,
          blocked: receipt.revisionsBlocked,
        },
        external: {
          checked: receipt.externalChecked,
          updated: receipt.externalUpdated,
          blocked: receipt.externalBlocked,
        },
        wakeRequested: receipt.wakeRequested,
        wakeResult: receipt.wakeResult,
        wakeTarget: receipt.wakeTarget ?? receipt.wakeWorkflow ?? null,
        wakeReason: receipt.wakeReason ?? null,
      }
    : null;
  return JSON.stringify({
    authority: "Convex server-side Goal Mode snapshot",
    capturedAt,
    mission: {
      id: String(mission._id),
      status: mission.status,
      phase: mission.phase,
      nextPhase: "validating",
      percent: mission.percent ?? 0,
      route: mission.route ?? null,
      primaryRepo: mission.primaryRepo ?? null,
      revisionWave: Number(mission.revisionWave ?? 0),
      pausedPhase: mission.pausedPhase ?? null,
    },
    jobs: jobs.map((job: any) => ({
      id: String(job._id),
      label: job.label ?? job.task?.slice(0, 80) ?? "Goal session",
      status: job.status,
      stage: job.stage ?? job.status,
      attempt: Number(job.attempt ?? 1),
      readonly: Boolean(job.readonly),
      dependsOn: job.dependsOn ?? [],
      goalStage: job.goalStage ?? null,
      goalWave: Number(job.goalWave ?? 0),
      verificationVerdict: job.verificationVerdict ?? null,
    })),
    pauseResumeEvents,
    coordinator,
  });
}

export async function validatorTaskForMission(ctx: any, mission: any, jobs: any[]): Promise<string> {
  const plan = mission.plan as GoalPlan;
  let buildEvidence = jobs
    .filter((job) => job.goalStage === "building" || job.goalStage === "refining")
    .map((job) => ({ label: job.label ?? job.task.slice(0, 80), status: job.status,
      result: String(job.result ?? job.progress ?? "").slice(0, 2_000) }));
  let auditSnapshot = await validatorAuditSnapshot(ctx, mission, jobs);
  if (Array.isArray(mission.splitChildMissionIds) && mission.planDigest && mission.planGeneration) {
    const [nodes, handoffs, children] = await Promise.all([
      ctx.db.query("goalPlanNodes").withIndex("by_parent_generation", (q: any) =>
        q.eq("parentMissionId", mission._id).eq("planGeneration", Number(mission.planGeneration))).take(GOAL_DAG_MAX_NODES + 1),
      ctx.db.query("goalHandoffs").withIndex("by_parent_generation", (q: any) =>
        q.eq("parentMissionId", mission._id).eq("planGeneration", Number(mission.planGeneration))).take(GOAL_DAG_MAX_NODES + 1),
      Promise.all(mission.splitChildMissionIds.slice(0, GOAL_DAG_MAX_NODES).map((id: any) => ctx.db.get(id))),
    ]);
    if (nodes.length !== mission.planNodeCount || handoffs.length !== nodes.length
      || nodes.length > GOAL_DAG_MAX_NODES || handoffs.some((row: any) => row.handoffProtocolVersion !== 2
        || typeof row.handoffPayloadDigest !== "string" || typeof row.workReceiptDigest !== "string"
        || row.planDigest !== mission.planDigest)) {
      throw new Error("Parent validation requires one current immutable handoff per accepted plan node");
    }
    const byNode = new Map(handoffs.map((row: any) => [row.sourceNodeId, row]));
    buildEvidence = nodes.map((node: any) => {
      const handoff: any = byNode.get(node.nodeId);
      return {
        label: `${node.label} [${node.repository ?? "read-only"}]`, status: "done",
        result: `${handoff.summary}\nReceipts: work=${handoff.workReceiptDigest}; review=${handoff.reviewReceiptDigest ?? "n/a"}; integration=${handoff.integrationTerminalReceiptDigest ?? "n/a"}; result=${handoff.acceptedResultDigest}`,
      };
    });
    auditSnapshot = JSON.stringify({
      authority: "Convex immutable split-parent validation snapshot",
      parent: { id: String(mission._id), planDigest: mission.planDigest, planGeneration: mission.planGeneration,
        originalGoal: mission.goal, declaredLiveChecks: plan.validation.liveChecks },
      nodes: nodes.map((node: any) => ({ id: node.nodeId, jobId: String(node.jobId), childMissionId: String(node.childMissionId),
        repository: node.repository ?? null, readonly: node.readonly, dependencyCount: node.dependencyCount,
        handoff: byNode.get(node.nodeId) ? {
          attempt: (byNode.get(node.nodeId) as any).sourceAttempt,
          steerRevision: (byNode.get(node.nodeId) as any).sourceSteerRevision,
          reviewReceiptDigest: (byNode.get(node.nodeId) as any).reviewReceiptDigest ?? null,
          integrationReceiptDigest: (byNode.get(node.nodeId) as any).integrationTerminalReceiptDigest ?? null,
          integrationHeadSha: (byNode.get(node.nodeId) as any).integrationHeadSha ?? null,
          artifacts: (byNode.get(node.nodeId) as any).artifactRefs,
          resultDigest: (byNode.get(node.nodeId) as any).acceptedResultDigest,
        } : null })),
      children: children.filter(Boolean).map((child: any) => ({ id: String(child._id), repository: child.primaryRepo ?? null,
        status: child.status, integrationBranch: child.integrationBranch ?? null, integrationHeadSha: child.integrationHeadSha ?? null })),
    });
  }
  return validatorTask({
    goal: mission.goal,
    plan,
    acceptanceCriteria: mission.acceptanceCriteria ?? [],
    buildEvidence,
    revisionWave: Number(mission.revisionWave ?? 0),
    auditSnapshot,
    externalContext: mission.externalRunId
      ? [
          `App Factory run ${mission.externalRunId}${mission.externalSlug ? ` (${mission.externalSlug})` : ""}.`,
          `Current provider state: ${mission.externalStatus ?? "unknown"} · ${mission.externalStage ?? "unknown"}.`,
          mission.externalSlug
            ? `Inspect the real run and its demo/deployment evidence at https://app-factory-v2.vercel.app/apps/${encodeURIComponent(String(mission.externalSlug))}.`
            : "Inspect the real App Factory run and its demo/deployment evidence.",
          "Any fixable product gap must be returned as a refinement; Jarvis will feed it back into this same factory run rather than editing the factory platform itself.",
        ].join(" ")
      : undefined,
  });
}

export async function blockGoalForPhaseFailure(ctx: any, mission: any, phaseJobs: any[], phase: string) {
  const failed = phaseJobs.filter((job) => job.status === "error" || job.status === "cancelled");
  const reason = failed.length
    ? `${failed.map((job) => `${job.label ?? job.task?.slice(0, 80) ?? "Goal session"} ended ${job.status}`).join("; ")}. Checkpoints and dependent work are preserved; resume retries this phase.`
    : `Goal Mode could not continue the ${phase} phase.`;
  const now = Date.now();
  // Stop independent siblings as well as dependency-blocked children. Their
  // workers observe the lease change, save a final checkpoint, and cannot be
  // reclaimed until Daniel resumes the parent mission.
  for (const job of phaseJobs) {
    if (job.status === "pending" || job.status === "running") {
      await patchJobWithRuntime(ctx, job, {
        status: "paused",
        stage: "blocked dependency",
        progress: "Goal Mode held after a phase failure",
        nextRunAt: undefined,
      });
    }
  }
  await patchMissionWithRuntime(ctx, mission, {
    status: "needs_input",
    phase: "blocked",
    pausedPhase: phase,
    failureReason: reason.slice(0, 2000),
    advanceLeaseUntil: undefined,
    updatedAt: now,
  });
  await upsertGoalAttention(ctx, mission, reason);
  await recordMissionEvent(ctx, String(mission._id), "goal_blocked", reason, "blocked", mission.percent, {
    failedJobIds: failed.map((job) => String(job._id)),
    phase,
  });
  return reason;
}

