import { schedulingAuthorityMatches } from "../../src/lib/work-scheduler";
import { signalMissionSupervisorForJobPatch } from "../missionSupervisorWake";
import type { InternalJobRuntimePatchOptions, SupervisorBatchJobPatchResult } from "./insert-job-with-runtime.impl";
import { ACTIVE_WORK_ORDER_FIELDS, IMMUTABLE_JOB_BINDING_FIELDS, jobRuntimeFor, mergeJobRuntimeSource, projectJobRuntime, refreshWorkGroupQueueProjection } from "./project-job-runtime.impl";

export function defined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

export async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function patchJobWithRuntimeInternal(
  ctx: any,
  job: any,
  patch: Record<string, unknown>,
  options: InternalJobRuntimePatchOptions = {},
): Promise<SupervisorBatchJobPatchResult> {
  const allowWorkOrderTransition = options.allowWorkOrderTransition ?? false;
  const refreshQueue = (options.queueRefresh ?? "immediate") === "immediate";
  const prospective = { ...job, ...patch };
  if (job.schedulingBound && IMMUTABLE_JOB_BINDING_FIELDS.some((field) => field in patch && patch[field] !== job[field])) {
    throw new Error("Immutable job scheduling authority cannot be changed");
  }
  if (job.schedulingBound && (!schedulingAuthorityMatches(job) || !schedulingAuthorityMatches(prospective))) {
    throw new Error("Immutable job scheduling authority is invalid");
  }
  if (!allowWorkOrderTransition && job.workOrderRevisionId
    && ACTIVE_WORK_ORDER_FIELDS.some((field) => field in patch && patch[field] !== job[field])) {
    throw new Error("Active work-order authority can change only through an append-only revision");
  }
  const committedPatch = patch;
  if ((options.supervisorSignal ?? "emit") === "emit") {
    await signalMissionSupervisorForJobPatch(ctx, job, committedPatch);
  }
  const existing = await jobRuntimeFor(ctx, job._id);
  await ctx.db.patch(job._id, committedPatch);
  const projected = projectJobRuntime(mergeJobRuntimeSource(job, committedPatch, existing));
  if (existing) await ctx.db.replace(existing._id, projected);
  else await ctx.db.insert("jobRuntime", projected);
  const queueFields = new Set(["status", "nextRunAt", "dispatchReady", "schedulingBound", "priority"]);
  const queueRefreshRequired = Object.keys(patch).some((field) =>
    queueFields.has(field)
  );
  if (refreshQueue && queueRefreshRequired) {
    await refreshWorkGroupQueueProjection(ctx, projected.schedulingGroupKey);
  }
  return {
    job: prospective,
    queueRefreshRequired,
    schedulingGroupKey: typeof projected.schedulingGroupKey === "string"
      ? projected.schedulingGroupKey
      : undefined,
  };
}

