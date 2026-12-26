import { defined } from "./defined.impl";

export function projectMissionRuntime(mission: any) {
  const createdAt = Number(mission.createdAt ?? mission._creationTime ?? Date.now());
  return defined({
    missionId: mission._id,
    admissionProtocolVersion: typeof mission.admissionProtocolVersion === "number" ? mission.admissionProtocolVersion : undefined,
    protocolHoldReason: typeof mission.protocolHoldReason === "string" ? mission.protocolHoldReason.slice(0, 240) : undefined,
    goal: String(mission.goal ?? "Agent mission").slice(0, 500),
    mode: String(mission.mode ?? "fleet").slice(0, 24),
    status: String(mission.status ?? "running").slice(0, 40),
    agentCount: Math.max(0, Number(mission.agentCount ?? 0)),
    originThreadId: typeof mission.originThreadId === "string" ? mission.originThreadId.slice(0, 120) : undefined,
    managerAgentId: typeof mission.managerAgentId === "string" ? mission.managerAgentId.slice(0, 40) : undefined,
    priority: Math.max(0, Math.min(100, Number(mission.priority ?? 50))),
    phase: String(mission.phase ?? mission.status ?? "running").slice(0, 80),
    percent: Math.max(0, Math.min(100, Number(mission.percent ?? 0))),
    route: typeof mission.route === "string" ? mission.route.slice(0, 80) : undefined,
    primaryRepo: typeof mission.primaryRepo === "string" ? mission.primaryRepo.slice(0, 120) : undefined,
    canonicalProjectId: typeof mission.canonicalProjectId === "string" ? mission.canonicalProjectId.slice(0, 120) : undefined,
    revisionWave: Math.max(0, Number(mission.revisionWave ?? 0)),
    maxRevisionWaves: Math.max(0, Number(mission.maxRevisionWaves ?? 0)),
    maxBuildSessions: Math.max(0, Number(mission.maxBuildSessions ?? 0)),
    planningJobId: typeof mission.planningJobId === "string" ? mission.planningJobId.slice(0, 120) : undefined,
    validatorJobId: typeof mission.validatorJobId === "string" ? mission.validatorJobId.slice(0, 120) : undefined,
    planDigest: typeof mission.planDigest === "string" ? mission.planDigest.slice(0, 64) : undefined,
    planGeneration: typeof mission.planGeneration === "number" ? mission.planGeneration : undefined,
    planNodeCount: typeof mission.planNodeCount === "number" ? mission.planNodeCount : undefined,
    materializationStatus: typeof mission.materializationStatus === "string" ? mission.materializationStatus.slice(0, 40) : undefined,
    materializationCursor: typeof mission.materializationCursor === "number" ? mission.materializationCursor : undefined,
    materializationWaitingApprovals: typeof mission.materializationWaitingApprovals === "number" ? mission.materializationWaitingApprovals : undefined,
    materializationCompletedAt: typeof mission.materializationCompletedAt === "number" ? mission.materializationCompletedAt : undefined,
    sourceBranch: typeof mission.sourceBranch === "string" ? mission.sourceBranch.slice(0, 240) : undefined,
    sourceHeadSha: typeof mission.sourceHeadSha === "string" ? mission.sourceHeadSha.slice(0, 80) : undefined,
    integrationBranch: typeof mission.integrationBranch === "string" ? mission.integrationBranch.slice(0, 240) : undefined,
    integrationHeadSha: typeof mission.integrationHeadSha === "string" ? mission.integrationHeadSha.slice(0, 80) : undefined,
    integrationObservedAt: typeof mission.integrationObservedAt === "number" ? mission.integrationObservedAt : undefined,
    integrationGeneration: Math.max(0, Number(mission.integrationGeneration ?? 0)),
    activeIntegrationAttemptId: mission.activeIntegrationAttemptId,
    integrationLeaseUntil: typeof mission.integrationLeaseUntil === "number" ? mission.integrationLeaseUntil : undefined,
    advanceLeaseOwner: typeof mission.advanceLeaseOwner === "string" ? mission.advanceLeaseOwner.slice(0, 120) : undefined,
    advanceLeaseVersion: Math.max(0, Number(mission.advanceLeaseVersion ?? 0)),
    advanceLeaseHeartbeatAt: typeof mission.advanceLeaseHeartbeatAt === "number" ? mission.advanceLeaseHeartbeatAt : undefined,
    advanceLeaseUntil: typeof mission.advanceLeaseUntil === "number" ? mission.advanceLeaseUntil : undefined,
    pausedPhase: typeof mission.pausedPhase === "string" ? mission.pausedPhase.slice(0, 80) : undefined,
    failureReason: typeof mission.failureReason === "string" ? mission.failureReason.slice(0, 600) : undefined,
    externalKind: typeof mission.externalKind === "string" ? mission.externalKind.slice(0, 80) : undefined,
    externalRunId: typeof mission.externalRunId === "string" ? mission.externalRunId.slice(0, 160) : undefined,
    externalSlug: typeof mission.externalSlug === "string" ? mission.externalSlug.slice(0, 160) : undefined,
    externalStatus: typeof mission.externalStatus === "string" ? mission.externalStatus.slice(0, 80) : undefined,
    externalStage: typeof mission.externalStage === "string" ? mission.externalStage.slice(0, 120) : undefined,
    externalPollFailures: Math.max(0, Number(mission.externalPollFailures ?? 0)),
    externalControlRequested: typeof mission.externalControlRequested === "string" ? mission.externalControlRequested.slice(0, 24) : undefined,
    externalRevisionRequested: typeof mission.externalRevisionRequested === "string" ? mission.externalRevisionRequested.slice(0, 24) : undefined,
    externalRevisionWave: typeof mission.externalRevisionWave === "number" ? mission.externalRevisionWave : undefined,
    externalActionFailures: Math.max(0, Number(mission.externalActionFailures ?? 0)),
    completedAt: typeof mission.completedAt === "number" ? mission.completedAt : undefined,
    createdAt,
    updatedAt: Number(mission.updatedAt ?? createdAt),
  });
}

export async function missionRuntimeFor(ctx: any, missionId: any) {
  return await ctx.db
    .query("missionRuntime")
    .withIndex("by_mission", (q: any) => q.eq("missionId", missionId))
    .first();
}

export async function upsertMissionRuntime(ctx: any, mission: any) {
  const projected = projectMissionRuntime(mission);
  const existing = await missionRuntimeFor(ctx, mission._id);
  if (existing) await ctx.db.replace(existing._id, projected);
  else await ctx.db.insert("missionRuntime", projected);
}

export async function insertMissionWithRuntime(ctx: any, value: any) {
  const missionId = await ctx.db.insert("missions", value);
  await upsertMissionRuntime(ctx, { ...value, _id: missionId });
  return missionId;
}

export async function patchMissionWithRuntime(ctx: any, mission: any, patch: Record<string, unknown>) {
  await ctx.db.patch(mission._id, patch);
  const existing = await missionRuntimeFor(ctx, mission._id);
  await upsertMissionRuntime(ctx, { ...(existing ?? mission), ...patch, _id: mission._id });
}

