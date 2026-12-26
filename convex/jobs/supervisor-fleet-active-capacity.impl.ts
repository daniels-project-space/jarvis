import { query, type MutationCtx } from "../_generated/server";
import { readJobSchedulingAuthority, runtimeMatchesSchedulingAuthority } from "../controlPlane";
import { BACKGROUND_CONCURRENCY_LIMIT, writeLineageKey } from "../../src/lib/work-scheduler";

export async function supervisorFleetActiveCapacity(
  ctx: Pick<MutationCtx, "db">,
) {
  const rows = (await Promise.all(
    ["dispatching", "running"].map((status) =>
      ctx.db
        .query("jobRuntime")
        .withIndex("by_status_priority", (q) => q.eq("status", status))
        .take(BACKGROUND_CONCURRENCY_LIMIT + 1)
    ),
  )).flat();
  if (rows.length >= BACKGROUND_CONCURRENCY_LIMIT) {
    return {
      available: 0,
      activeByGroup: new Map<string, number>(),
      activeWriteLineages: new Set<string>(),
    };
  }
  const activeByGroup = new Map<string, number>();
  const activeWriteLineages = new Set<string>();
  const seen = new Set<string>();
  for (const runtime of rows) {
    const job = await ctx.db.get(runtime.jobId);
    const scheduling = job
      && ["dispatching", "running"].includes(job.status)
      ? await readJobSchedulingAuthority(ctx, job)
      : null;
    if (
      !job
      || !scheduling
      || seen.has(String(job._id))
      || runtime.status !== job.status
      || runtime.attempt !== Number(job.attempt ?? 1)
      || runtime.dispatchId !== job.dispatchId
      || runtime.workerRunId !== job.workerRunId
      || !runtimeMatchesSchedulingAuthority(runtime, scheduling)
    ) {
      return {
        available: 0,
        activeByGroup: new Map<string, number>(),
        activeWriteLineages: new Set<string>(),
      };
    }
    seen.add(String(job._id));
    const groupKey = scheduling.binding.schedulingGroupKey;
    activeByGroup.set(groupKey, (activeByGroup.get(groupKey) ?? 0) + 1);
    const lineage = writeLineageKey(job);
    if (lineage) activeWriteLineages.add(lineage);
  }
  return {
    available: Math.max(0, BACKGROUND_CONCURRENCY_LIMIT - rows.length),
    activeByGroup,
    activeWriteLineages,
  };
}

