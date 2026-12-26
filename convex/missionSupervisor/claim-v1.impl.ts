import { mutation, query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { syncMissionSupervisorCommand } from "../missionSupervisorCommand";
import { validateLeaseIdentity } from "./normalize-supervisor-decision.impl";
import { clearLease, stateForMission, validFenceInteger } from "./safe-key.impl";
import { isDue } from "./is-due.impl";
import { holdMissionForInput, leaseFenceMatches, validateLeaseFenceInput } from "./hold-mission-for-input.impl";
import { MISSION_SUPERVISOR_LEASE_MS, MISSION_SUPERVISOR_MAX_JOBS } from "./mission-supervisor-lease-ms.impl";
import { authoritativeSnapshot } from "./authoritative-snapshot.impl";

export const claimV1 = mutation({
  args: {
    missionId: v.id("missions"),
    leaseOwner: v.string(),
    leaseToken: v.string(),
    expectedLeaseVersion: v.number(),
    workerToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    validateLeaseIdentity(args.leaseOwner, args.leaseToken);
    validFenceInteger(args.expectedLeaseVersion, "expectedLeaseVersion");
    const state = await stateForMission(ctx, args.missionId);
    if (!state) return { claimed: false as const, reason: "missing_state" };
    if (state.leaseVersion !== args.expectedLeaseVersion) {
      return { claimed: false as const, reason: "lease_version_mismatch" };
    }
    const now = Date.now();
    if (!isDue(state, now)) {
      return { claimed: false as const, reason: "not_due" };
    }
    const mission = await ctx.db.get(args.missionId);
    if (!mission || mission.mode !== "supervised") {
      return { claimed: false as const, reason: "invalid_mission" };
    }
    if (mission.status !== "running") {
      return { claimed: false as const, reason: "mission_not_running" };
    }
    if (state.deadlineAt <= now || state.decisionCount >= state.maxDecisions) {
      const code = state.deadlineAt <= now
        ? "supervisor_deadline_reached"
        : "supervisor_decision_limit";
      const detail = state.deadlineAt <= now
        ? "The supervised mission reached its bounded deadline and needs Daniel to continue or stop it."
        : "The supervised mission exhausted its bounded decision budget and needs Daniel to choose the next step.";
      const attentionItemId = await holdMissionForInput(
        ctx,
        state,
        mission,
        code,
        detail,
        state.consecutiveFailures,
        now,
      );
      return {
        claimed: false as const,
        reason: code,
        escalated: true,
        attentionItemId,
      };
    }

    const jobs = await ctx.db
      .query("jobs")
      .withIndex("by_mission", (q) => q.eq("missionId", String(args.missionId)))
      .take(MISSION_SUPERVISOR_MAX_JOBS + 1);
    if (jobs.length > MISSION_SUPERVISOR_MAX_JOBS || jobs.length > state.maxJobs) {
      const attentionItemId = await holdMissionForInput(
        ctx,
        state,
        mission,
        "supervisor_job_limit",
        "The supervised mission contains more jobs than its bounded authority permits.",
        state.consecutiveFailures,
        now,
      );
      return {
        claimed: false as const,
        reason: "supervisor_job_limit",
        escalated: true,
        attentionItemId,
      };
    }

    let snapshotResult;
    try {
      snapshotResult = await authoritativeSnapshot(ctx, mission, state, jobs);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "supervisor_snapshot_too_large") {
        throw error;
      }
      const attentionItemId = await holdMissionForInput(
        ctx,
        state,
        mission,
        "supervisor_snapshot_too_large",
        "The mission snapshot exceeded its bounded supervisor envelope and needs a narrower scope.",
        state.consecutiveFailures,
        now,
      );
      return {
        claimed: false as const,
        reason: "supervisor_snapshot_too_large",
        escalated: true,
        attentionItemId,
      };
    }

    const leaseVersion = state.leaseVersion + 1;
    const leaseUntil = now + MISSION_SUPERVISOR_LEASE_MS;
    const statePatch = {
      state: "leased",
      nextTickAt: undefined,
      leaseOwner: args.leaseOwner,
      leaseToken: args.leaseToken,
      leaseVersion,
      leaseHeartbeatAt: now,
      leaseUntil,
      lastSnapshotDigest: snapshotResult.snapshotDigest,
      updatedAt: now,
    } as const;
    await ctx.db.patch(state._id, statePatch);
    await syncMissionSupervisorCommand(
      ctx,
      mission,
      { ...state, ...statePatch },
      { mode: "clear" },
    );
    return {
      claimed: true as const,
      missionId: args.missionId,
      epoch: state.epoch,
      nextDecisionSequence: state.nextDecisionSequence,
      inputRevision: state.inputRevision,
      leaseVersion,
      leaseUntil,
      snapshot: snapshotResult.snapshot,
      snapshotDigest: snapshotResult.snapshotDigest,
    };
  },
});

export const leaseFenceArgs = {
  missionId: v.id("missions"),
  leaseOwner: v.string(),
  leaseToken: v.string(),
  leaseVersion: v.number(),
  expectedEpoch: v.number(),
  expectedDecisionSequence: v.number(),
  expectedInputRevision: v.number(),
  workerToken: v.optional(v.string()),
};

export const renewV1 = mutation({
  args: leaseFenceArgs,
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    validateLeaseFenceInput(args);
    const state = await stateForMission(ctx, args.missionId);
    if (!state) return { renewed: false as const, reason: "missing_state" };
    if (!leaseFenceMatches(state, args)) {
      return { renewed: false as const, reason: "fence_mismatch" };
    }
    const now = Date.now();
    if (state.inputRevision !== args.expectedInputRevision) {
      const statePatch = {
        state: "ready",
        nextTickAt: now,
        ...clearLease(),
        updatedAt: now,
      } as const;
      await ctx.db.patch(state._id, statePatch);
      const mission = await ctx.db.get(args.missionId);
      if (mission?.mode === "supervised") {
        await syncMissionSupervisorCommand(
          ctx,
          mission,
          { ...state, ...statePatch },
          { mode: "clear" },
        );
      }
      return {
        renewed: false as const,
        reason: "input_revision_changed",
        stale: true,
        released: true,
        inputRevision: state.inputRevision,
      };
    }
    if ((state.leaseUntil ?? 0) <= now) {
      return { renewed: false as const, reason: "lease_expired" };
    }
    if (state.deadlineAt <= now) {
      const statePatch = {
        state: "ready",
        nextTickAt: now,
        ...clearLease(),
        updatedAt: now,
      } as const;
      await ctx.db.patch(state._id, statePatch);
      const mission = await ctx.db.get(args.missionId);
      if (mission?.mode === "supervised") {
        await syncMissionSupervisorCommand(
          ctx,
          mission,
          { ...state, ...statePatch },
          { mode: "clear" },
        );
      }
      return {
        renewed: false as const,
        reason: "deadline_reached",
        stale: true,
        released: true,
        inputRevision: state.inputRevision,
      };
    }
    const leaseUntil = now + MISSION_SUPERVISOR_LEASE_MS;
    await ctx.db.patch(state._id, {
      leaseHeartbeatAt: now,
      leaseUntil,
      updatedAt: now,
    });
    return {
      renewed: true as const,
      leaseVersion: state.leaseVersion,
      leaseUntil,
      inputRevision: state.inputRevision,
    };
  },
});

