import { patchMissionWithRuntime } from "../controlPlane";
import { resetGoalJob } from "./record-validation.impl";
import { recordMissionEvent, resolveGoalAttention } from "./terminal.impl";

// A worker crash, stale provider result, or lost Trigger wake is not an
// operator decision. Recover bounded terminal leaves in place and preserve
// independent siblings; only an exhausted leaf can turn the parent into a
// genuine attention state. Manual resume still uses resetGoalJob's extensible
// budget, while autonomous recovery cannot grow its own retry ceiling.
export async function recoverGoalPhaseLeaves(ctx: any, mission: any, phaseJobs: any[], phase: string) {
  const now = Date.now();
  const candidates = phaseJobs.filter((job: any) => ["error", "cancelled", "needs_input"].includes(job.status));
  const recoverable = candidates.filter((job: any) => Number(job.attempt ?? 1) < Number(job.maxAttempts ?? 12));
  if (!recoverable.length) return false;
  const recovered: string[] = [];
  for (const job of recoverable) {
    if (await resetGoalJob(ctx, job, now, true, false)) recovered.push(String(job._id));
  }
  if (!recovered.length) return false;
  await patchMissionWithRuntime(ctx, mission, {
    status: "running", phase, pausedPhase: undefined, failureReason: undefined,
    advanceLeaseUntil: undefined, advanceLeaseOwner: undefined, advanceLeaseToken: undefined,
    advanceLeaseHeartbeatAt: undefined, updatedAt: now,
  });
  await resolveGoalAttention(ctx, mission._id);
  await recordMissionEvent(ctx, String(mission._id), "goal_leaf_recovered",
    `Recovered ${recovered.length} terminal Goal Mode ${recovered.length === 1 ? "leaf" : "leaves"} without pausing independent siblings`,
    phase, mission.percent, { jobIds: recovered, phase });
  return true;
}

