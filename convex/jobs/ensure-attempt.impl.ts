import { query } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { ensureWorkAttempt, readAttemptExecutionAuthority } from "../controlPlane";
import { HEARTBEAT_PROTOCOL_ROLLOUT } from "./activate-heartbeat-protocol-v2.impl";

export async function ensureAttempt(ctx: any, jobId: any, attempt: number, status: string, now: number, patch: Record<string, unknown> = {}) {
  const job: any = await ctx.db.get(jobId);
  if (!job) throw new Error("Attempt job no longer exists");
  return await ensureWorkAttempt(ctx, job, attempt, status, now, patch);
}

// v3 is the explicit, bounded owner of historical scheduler admission. Hot
// polls never infer or repair authority for legacy rows.
export const CONTROL_PLANE_MIGRATION = "scheduling-admission-v5-readonly-history";

export async function heartbeatProtocolRollout(ctx: any) {
  return await ctx.db
    .query("workerProtocolRollouts")
    .withIndex("by_key", (q: any) => q.eq("key", HEARTBEAT_PROTOCOL_ROLLOUT))
    .first();
}

export async function migrationState(ctx: any) {
  const existing = await ctx.db
    .query("controlPlaneMigrations")
    .withIndex("by_key", (q: any) => q.eq("key", CONTROL_PLANE_MIGRATION))
    .first();
  if (existing) return existing;
  const value = {
    key: CONTROL_PLANE_MIGRATION,
    jobsComplete: false,
    jobsScanned: 0,
    jobsRepaired: 0,
    missionsComplete: false,
    missionsScanned: 0,
    missionsRepaired: 0,
    updatedAt: Date.now(),
  };
  const id = await ctx.db.insert("controlPlaneMigrations", value);
  return { ...value, _id: id };
}

/* eslint-enable @typescript-eslint/no-explicit-any */

export type StoredSupervisorFleetMember = NonNullable<
  Doc<"missionSupervisorControls">["fleetManifest"]
>[number];

export type ExactAttemptExecutionAuthority = NonNullable<
  Awaited<ReturnType<typeof readAttemptExecutionAuthority>>
>;

