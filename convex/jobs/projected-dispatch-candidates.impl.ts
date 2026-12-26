import { query } from "../_generated/server";
import { goalJobMatchesMissionPhase } from "../../src/lib/goal-mode";
import { verifiedGoalHandoffsForJob } from "../goalHandoffs";
import { ensureWorkAttempt, patchJobWithRuntime, quarantineJobRuntime, readAttemptExecutionAuthority, readExactWorkAttempt, readJobSchedulingAuthority, refreshWorkGroupQueueProjection, runtimeMatchesSchedulingAuthority, upsertJobRuntime } from "../controlPlane";
import { BACKGROUND_CONCURRENCY_LIMIT, DISPATCH_CANDIDATE_WINDOW_MAX, DISPATCH_SCHEDULER_KEY, immutableLineageIsValid, MAX_ACTIVE_PER_WORK_GROUP, selectFairWork, writeLineageKey } from "../../src/lib/work-scheduler";
import { active } from "./active.impl";
import { activeBackgroundRows, executableRuntimeProjection, protectedApprovalAllowsExecution } from "./executable-runtime-projection.impl";

export async function projectedDispatchCandidates(ctx: any, now: number, requestedLimit: number) {
  const active = await activeBackgroundRows(ctx, now);
  const available = active.uncertainActiveAuthority
    ? 0
    : Math.max(0, BACKGROUND_CONCURRENCY_LIMIT - active.capacityCount);
  const limit = Math.min(requestedLimit, available);
  if (!limit) return { selected: [], scheduler: null };

  const activeByGroup = new Map<string, number>();
  const activeWriteLineages = new Set<string>();
  for (const runtime of active.authoritativeRows) {
    const groupKey = String(runtime.schedulingGroupKey ?? "");
    if (!groupKey) continue;
    activeByGroup.set(groupKey, (activeByGroup.get(groupKey) ?? 0) + 1);
    const lineage = writeLineageKey(runtime);
    if (lineage) activeWriteLineages.add(lineage);
  }

  // Future queue heads are their own durable cursor. Each bounded promotion
  // removes rows from this due page, so even more than three windows of newly
  // due groups eventually become visible without scanning the jobs table.
  const newlyDueGroups = await ctx.db.query("workGroupScheduling")
    .withIndex("by_queue_due", (q: any) => q
      .eq("queueEligible", false)
      // Missing optional values sort before numbers in Convex indexes. The
      // lower bound excludes drained projections before the bounded take.
      .gte("queueHeadNextRunAt", 0)
      .lte("queueHeadNextRunAt", now))
    .take(DISPATCH_CANDIDATE_WINDOW_MAX);
  for (const group of newlyDueGroups) await ctx.db.patch(group._id, { queueEligible: true, updatedAt: now });

  // One row per immutable project group is ordered by its durable service
  // ticket. A deep project backlog therefore occupies one window slot, not 96,
  // and continuously arriving high-priority groups begin behind already-due
  // unserved groups.
  const dueGroups = await ctx.db.query("workGroupScheduling")
    .withIndex("by_queue_service", (q: any) => q.eq("queueEligible", true))
    .order("asc")
    .take(DISPATCH_CANDIDATE_WINDOW_MAX);
  const groupRows = new Map<string, any>();
  const candidates: any[] = [];
  for (const group of dueGroups) {
    const groupKey = String(group.groupKey);
    if ((activeByGroup.get(groupKey) ?? 0) >= MAX_ACTIVE_PER_WORK_GROUP) continue;
    const rows = await ctx.db.query("jobRuntime")
      .withIndex("by_group_dispatch_ready", (q: any) => q
        .eq("schedulingGroupKey", groupKey)
        .eq("status", "pending")
        .eq("schedulingBound", true)
        .eq("dispatchReady", true)
        .lte("nextRunAt", now))
      .order("asc")
      .take(BACKGROUND_CONCURRENCY_LIMIT);
    const executable = rows.filter((candidate: any) => executableRuntimeProjection(candidate)
      && typeof candidate.nextRunAt === "number" && candidate.nextRunAt <= now);
    if (!executable.length) {
      // A malformed or stale compact row must not pin the oldest service
      // window forever. Disabling only its non-authoritative projection keeps
      // execution fail-closed; an explicit authoritative transition can
      // rebuild it later.
      for (const candidate of rows) {
        if (!executableRuntimeProjection(candidate)) {
          await ctx.db.patch(candidate._id, { dispatchReady: false, updatedAt: now });
        }
      }
      await refreshWorkGroupQueueProjection(ctx, groupKey, now);
      continue;
    }
    groupRows.set(groupKey, group);
    candidates.push(...executable);
  }
  const fairCandidates = candidates.map((candidate: any) => ({
    id: String(candidate.jobId),
    groupKey: String(candidate.schedulingGroupKey),
    priority: Number(candidate.priority ?? 50),
    createdAt: Number(candidate.createdAt ?? candidate._creationTime ?? 0),
    writeLineage: writeLineageKey(candidate),
  }));
  const groupStates = new Map([...new Set(fairCandidates.map((candidate) => candidate.groupKey))].map((groupKey) => [groupKey, {
    activeCount: activeByGroup.get(groupKey) ?? 0,
    lastServedSequence: Number(groupRows.get(groupKey)?.lastServedSequence ?? 0),
  }]));
  const scheduler = await ctx.db.query("dispatchSchedulerState")
    .withIndex("by_key", (q: any) => q.eq("key", DISPATCH_SCHEDULER_KEY)).first();
  const runtimeById = new Map(candidates.map((candidate: any) => [String(candidate.jobId), candidate]));
  const selected = selectFairWork(fairCandidates, groupStates, activeWriteLineages, limit)
    .map((candidate) => runtimeById.get(candidate.id)).filter(Boolean);
  return { selected, scheduler, groupRows };
}

async function validateSelectedDispatchCandidate(ctx: any, runtime: any, now: number) {
  const job: any = await ctx.db.get(runtime.jobId);
  if (!job) return null;
  if (job.status !== "pending" || job.dispatchReady !== true || (job.attempt ?? 1) !== runtime.attempt
    || Number(job.nextRunAt ?? 0) > now) {
    await upsertJobRuntime(ctx, job);
    return null;
  }
  const authority = await readJobSchedulingAuthority(ctx, job);
  if (!authority) {
    await quarantineJobRuntime(ctx, job, runtime);
    return null;
  }
  if (!runtimeMatchesSchedulingAuthority(runtime, authority)
    || runtime.status !== job.status || Number(runtime.nextRunAt ?? 0) !== Number(job.nextRunAt ?? 0)) {
    await upsertJobRuntime(ctx, job);
    return null;
  }
  if (!await protectedApprovalAllowsExecution(ctx, job) || !immutableLineageIsValid(job)) return null;
  if (job.goalStage && job.missionId) {
    const missionId = ctx.db.normalizeId("missions", job.missionId);
    const mission = missionId ? await ctx.db.get(missionId) : null;
    if (!mission || !goalJobMatchesMissionPhase(job, mission)) return null;
  }
  if (job.planParentMissionId) {
    const verifiedHandoffs = await verifiedGoalHandoffsForJob(ctx, job);
    if (!verifiedHandoffs) {
      await patchJobWithRuntime(ctx, job, { dispatchReady: false });
      return null;
    }
  } else if (Array.isArray(job.dependsOn) && job.dependsOn.length) {
    if (job.dependsOn.length > 16) {
      await patchJobWithRuntime(ctx, job, { dispatchReady: false });
      return null;
    }
    const dependencies = await Promise.all(job.dependsOn.map((dependency: string) => {
      const id = ctx.db.normalizeId("jobs", dependency);
      return id ? ctx.db.get(id) : null;
    }));
    if (dependencies.some((dependency: any) => dependency?.status !== "done")) {
      await patchJobWithRuntime(ctx, job, { dispatchReady: false });
      return null;
    }
  }
  if (job.integrationAttemptId && job.missionId && job.repo) {
    const integration: any = await ctx.db.get(job.integrationAttemptId);
    if (!integration || integration.jobId !== job._id || integration.status !== "queued") return null;
  }
  const attemptNumber = Math.max(1, Number(job.attempt ?? 1));
  const existingAttempt = await readExactWorkAttempt(
    ctx,
    job._id,
    attemptNumber,
  );
  if (existingAttempt.kind === "ambiguous") {
    await quarantineJobRuntime(ctx, job, runtime);
    return null;
  }
  if (existingAttempt.kind === "missing") {
    // Mint execution authority only after approval, mission phase, exact DAG
    // handoffs and integration admission have all passed. Invalid/stale work
    // therefore leaves no executable catalog lineage behind.
    await ensureWorkAttempt(ctx, job, attemptNumber, "pending", now, {}, true);
  }
  const executionAuthority = await readAttemptExecutionAuthority(ctx, job, attemptNumber);
  if (!executionAuthority) {
    await quarantineJobRuntime(ctx, job, runtime);
    return null;
  }
  return { job, authority, executionAuthority };
}

export async function runnableCandidates(ctx: any, now: number, requestedLimit: number) {
  const projected = await projectedDispatchCandidates(ctx, now, requestedLimit);
  const validated = [];
  for (const runtime of projected.selected) {
    const candidate = await validateSelectedDispatchCandidate(ctx, runtime, now);
    if (candidate) validated.push(candidate);
  }
  const groupRows = projected.groupRows as Map<string, any>;
  const authorized = validated.filter((candidate) => {
    const binding = candidate.authority.binding;
    const group = groupRows.get(binding.schedulingGroupKey);
    return group && group.missionGroupId === binding.missionGroupId
      && group.projectGroupId === binding.projectGroupId
      && group.canonicalProjectId === binding.canonicalProjectId
      && group.projectRepository === binding.projectRepository;
  });
  return {
    candidates: authorized,
    groupRows,
    scheduler: projected.scheduler,
  };
}

export async function recordSchedulingReservations(ctx: any, jobs: any[], now: number, groupRows: Map<string, any>, scheduler: any) {
  if (!jobs.length) return;
  let sequence = Number(scheduler?.nextSequence ?? 0);
  const groupUpdates = new Map<string, { lastServedSequence: number; count: number }>();
  for (const job of jobs) {
    sequence += 1;
    const groupKey = String(job.schedulingGroupKey);
    const current = groupUpdates.get(groupKey) ?? { lastServedSequence: sequence, count: 0 };
    current.lastServedSequence = sequence;
    current.count += 1;
    groupUpdates.set(groupKey, current);
  }
  for (const [groupKey, update] of groupUpdates) {
    const group = groupRows.get(groupKey);
    if (!group) throw new Error("Reserved work lost its immutable scheduling group");
    await ctx.db.patch(group._id, {
      lastServedSequence: update.lastServedSequence,
      reservationCount: Number(group.reservationCount ?? 0) + update.count,
      updatedAt: now,
    });
  }
  const lastGroupKey = String(jobs[jobs.length - 1].schedulingGroupKey);
  if (scheduler) await ctx.db.patch(scheduler._id, { nextSequence: sequence, lastGroupKey, updatedAt: now });
  else await ctx.db.insert("dispatchSchedulerState", { key: DISPATCH_SCHEDULER_KEY, nextSequence: sequence, lastGroupKey, updatedAt: now });
}

