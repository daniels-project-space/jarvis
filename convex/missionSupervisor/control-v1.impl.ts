import { mutation, query } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { v } from "convex/values";
import { ownerDispatcherAuthArgs, requireOwnerOrDispatcher } from "../controlAuth";
import { patchMissionWithRuntime } from "../controlPlane";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { syncMissionSupervisorCommand } from "../missionSupervisorCommand";
import { applySupervisorPauseBatch, applySupervisorResumeBatch, preflightSupervisorPauseResumeBatch, refreshSupervisorJobControlGroups } from "../supervisorJobControl";
import { buildSupervisorResumeFleetManifest } from "../supervisorFleetManifest";
import { MISSION_SUPERVISOR_MAX_JOBS, controlActionValidator } from "./mission-supervisor-lease-ms.impl";
import { normalizedControlRequest, resolveSupervisorAttention, supervisorControlBatchDigest } from "./authoritative-snapshot.impl";
import { pauseCohortAuthority, persistSupervisorControl, recordSupervisorControl, supervisorControlResult } from "./pause-cohort-authority.impl";
import { TERMINAL_JOB_STATUSES, clearLease, stateForMission } from "./safe-key.impl";
import type { MissionSupervisorState } from "./safe-key.impl";
import { canonicalControlJobIds } from "./hold-mission-for-input.impl";
import type { SupervisorControlOutcome } from "./hold-mission-for-input.impl";
import { supervisorWakeTicket } from "./normalize-supervisor-decision.impl";

export const controlV1 = mutation({
  args: {
    missionId: v.id("missions"),
    requestKey: v.string(),
    action: controlActionValidator,
    expectedInputRevision: v.number(),
    input: v.optional(v.string()),
    ...ownerDispatcherAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireOwnerOrDispatcher(ctx, args);
    const request = await normalizedControlRequest(args);
    const prior = await ctx.db
      .query("missionSupervisorControls")
      .withIndex("by_key", (q) => q.eq("requestKey", request.requestKey))
      .take(2);
    if (prior.length > 1) {
      throw new Error("Supervisor control request key is not unique");
    }
    if (prior[0]) {
      if (
        prior[0].requestDigest !== request.requestDigest
        || String(prior[0].missionId) !== String(args.missionId)
        || prior[0].action !== request.action
      ) {
        throw new Error(
          "Supervisor control request key conflicts with a different payload",
        );
      }
      return supervisorControlResult(prior[0], true);
    }

    const now = Date.now();
    const [state, mission] = await Promise.all([
      stateForMission(ctx, args.missionId),
      ctx.db.get(args.missionId),
    ]);
    const record = async (
      outcome: SupervisorControlOutcome,
    ) => await recordSupervisorControl(
      ctx,
      args.missionId,
      request,
      outcome,
      now,
    );
    const reject = async (
      reason: string,
      options: {
        noop?: boolean;
        state?: MissionSupervisorState;
      } = {},
    ) => await record({
      applied: false,
      noop: options.noop ?? false,
      reason,
      scope: "none",
      resultState: options.state?.state,
      resultInputRevision: options.state?.inputRevision,
      wakeTicket: null,
    });

    if (!state) return await reject("missing_state");
    if (
      !mission
      || mission.mode !== "supervised"
      || mission.admissionProtocolVersion !== 2
    ) {
      return await reject("invalid_mission", { state });
    }
    if (state.inputRevision !== request.expectedInputRevision) {
      return await reject("stale_input_revision", { state });
    }
    const validBounds = [
      state.leaseVersion,
      state.epoch,
      state.nextDecisionSequence,
      state.inputRevision,
    ].every((value) =>
      Number.isSafeInteger(value)
      && value >= 0
      && value < Number.MAX_SAFE_INTEGER
    );
    if (!validBounds) {
      return await reject("invalid_state_bounds", { state });
    }

    const missionMatchesState =
      state.state === "terminal"
        ? ["done", "failed", "cancelled"].includes(mission.status)
        : state.state === "paused"
          ? mission.status === "paused"
          : state.state === "needs_input"
            ? mission.status === "needs_input"
            : mission.status === "running";
    if (!missionMatchesState) {
      return await reject("invalid_mission_state", { state });
    }

    const jobs = await ctx.db
      .query("jobs")
      .withIndex("by_mission", (q) =>
        q.eq("missionId", String(args.missionId))
      )
      .take(MISSION_SUPERVISOR_MAX_JOBS + 1);
    if (jobs.length > MISSION_SUPERVISOR_MAX_JOBS) {
      return await reject("supervisor_job_limit", { state });
    }
    if (state.state === "terminal") {
      if (request.action === "cancel" && mission.status === "cancelled") {
        return await reject("terminal_noop", { noop: true, state });
      }
      return await reject("terminal_state", { state });
    }
    if (jobs.length !== state.totalJobs) {
      return await reject("job_ledger_mismatch", { state });
    }
    const nonterminalJobCount = jobs.filter((job) =>
      !TERMINAL_JOB_STATUSES.has(job.status)
    ).length;
    if (
      state.nonterminalJobCount !== undefined
      && state.nonterminalJobCount !== nonterminalJobCount
    ) {
      return await reject("nonterminal_job_count_mismatch", { state });
    }
    if (
      !["pause", "resume"].includes(request.action)
      && nonterminalJobCount > 0
    ) {
      return await reject("active_jobs_require_batch_control", { state });
    }
    let terminalInputTarget: Doc<"jobs"> | undefined;
    if (request.action === "provide_input" && jobs.length > 0) {
      const [supersessions, inputDecisions] = await Promise.all([
        ctx.db
          .query("missionSupervisorSupersessions")
          .withIndex("by_mission_created", (q) =>
            q.eq("missionId", args.missionId)
          )
          .take(MISSION_SUPERVISOR_MAX_JOBS + 1),
        typeof state.lastDecisionKey === "string"
          ? ctx.db
            .query("missionSupervisorDecisions")
            .withIndex("by_key", (q) =>
              q.eq("decisionKey", state.lastDecisionKey!)
            )
            .take(2)
          : Promise.resolve([]),
      ]);
      if (supersessions.length > MISSION_SUPERVISOR_MAX_JOBS - 1) {
        return await reject("recovery_lineage_too_large", { state });
      }
      const superseded = new Set(
        supersessions.map((edge) => String(edge.predecessorJobId)),
      );
      const inputDecision = inputDecisions.length === 1
        ? inputDecisions[0]
        : undefined;
      const candidate = inputDecision?.kind === "request_input"
        && inputDecision.inputTargetJobId
        && inputDecision.inputTargetReceiptDigest
        ? jobs.find((job) =>
          String(job._id) === String(inputDecision.inputTargetJobId)
        )
        : undefined;
      const terminal = candidate
        && !superseded.has(String(candidate._id))
        ? await exactTerminalWorkReceipt(ctx, candidate)
        : null;
      if (
        candidate
        && terminal
        && terminal.receipt.receiptDigest
          === inputDecision?.inputTargetReceiptDigest
        && ["retryable", "remediable", "needs_input", "operator_stop"].includes(
          terminal.receipt.recoveryDisposition ?? "",
        )
      ) {
        terminalInputTarget = candidate;
      }
    }
    if (
      (request.action === "steer" || request.action === "provide_input")
      && jobs.length > 0
      && !terminalInputTarget
    ) {
      // Planning input is intentionally limited to the zero-job question
      // phase. Existing terminal/error work needs a real revision primitive;
      // waking the current loop would only ask again or fail synthesis.
      return await reject("active_jobs_require_batch_control", { state });
    }

    if (request.action === "pause") {
      if (state.state === "paused") {
        return await reject("already_paused", { noop: true, state });
      }
      if (
        !["ready", "waiting", "leased"].includes(state.state)
        || mission.status !== "running"
      ) {
        return await reject("invalid_transition", { state });
      }
      const preflight = await preflightSupervisorPauseResumeBatch(ctx, {
        missionId: args.missionId,
        action: "pause",
        jobs,
        expectedTotalJobs: state.totalJobs,
      });
      if (!preflight.ok) {
        return await reject(preflight.reason, { state });
      }
      const affectedJobIds = canonicalControlJobIds(
        preflight.plan.control.affectedJobIds,
      );
      if (affectedJobIds.length > 0) {
        const applied = await applySupervisorPauseBatch(
          ctx,
          preflight.plan,
          now,
        );
        if (
          applied.patchedJobIds.length !== affectedJobIds.length
          || new Set(applied.patchedJobIds.map(String)).size
            !== affectedJobIds.length
        ) {
          throw new Error("Supervisor pause batch apply was incomplete");
        }
        await refreshSupervisorJobControlGroups(
          ctx,
          applied.touchedSchedulingGroupKeys,
          now,
        );
      }
      const inputRevision = state.inputRevision + 1;
      const batchDigest = affectedJobIds.length > 0
        ? await supervisorControlBatchDigest({
          missionId: args.missionId,
          action: "pause",
          requestKey: request.requestKey,
          requestDigest: request.requestDigest,
          expectedInputRevision: request.expectedInputRevision,
          resultInputRevision: inputRevision,
          affectedJobIds,
        })
        : undefined;
      const outcome: SupervisorControlOutcome = {
        applied: true,
        noop: false,
        reason: "applied",
        scope: affectedJobIds.length > 0
          ? "supervisor_active_job_batch"
          : "supervisor_only_no_active_jobs",
        resultState: "paused",
        resultInputRevision: inputRevision,
        ...(batchDigest === undefined
          ? {}
          : {
            batchProtocolVersion: 1,
            affectedJobIds,
            affectedJobCount: affectedJobIds.length,
            batchDigest,
          }),
        wakeTicket: null,
      };
      const receipt = await persistSupervisorControl(
        ctx,
        args.missionId,
        request,
        outcome,
        now,
      );
      const statePatch = {
        state: "paused",
        inputRevision,
        ...(affectedJobIds.length > 0
          ? { dirtyJobIds: affectedJobIds }
          : {}),
        nextTickAt: undefined,
        ...clearLease(),
        nonterminalJobCount,
        ...(batchDigest === undefined
          ? {
            pauseCohortProtocolVersion: undefined,
            pauseCohortControlReceiptId: undefined,
            pauseCohortInputRevision: undefined,
            pauseCohortJobCount: undefined,
            pauseCohortDigest: undefined,
          }
          : {
            pauseCohortProtocolVersion: 1 as const,
            pauseCohortControlReceiptId: receipt._id,
            pauseCohortInputRevision: inputRevision,
            pauseCohortJobCount: affectedJobIds.length,
            pauseCohortDigest: batchDigest,
          }),
        updatedAt: now,
      } as const;
      const missionPatch = {
        status: "paused",
        pausedPhase: mission.phase ?? "supervising",
        phase: "paused",
        controlRequested: undefined,
        controlRequestedAt: undefined,
        updatedAt: now,
      };
      await ctx.db.patch(state._id, statePatch);
      await patchMissionWithRuntime(ctx, mission, missionPatch);
      await syncMissionSupervisorCommand(
        ctx,
        { ...mission, ...missionPatch },
        { ...state, ...statePatch },
        { mode: "clear" },
      );
      return supervisorControlResult(receipt, false);
    }

    if (request.action === "resume") {
      if (
        (state.state === "ready"
          || state.state === "waiting"
          || state.state === "leased")
        && mission.status === "running"
      ) {
        return await reject("already_running", { noop: true, state });
      }
      if (state.state !== "paused" || mission.status !== "paused") {
        return await reject("invalid_transition", { state });
      }
      const pauseCohort = await pauseCohortAuthority(ctx, state);
      if (pauseCohort && !pauseCohort.ok) {
        return await reject(pauseCohort.reason, { state });
      }
      const targetJobIds = pauseCohort?.affectedJobIds ?? [];
      const preflight = await preflightSupervisorPauseResumeBatch(ctx, {
        missionId: args.missionId,
        action: "resume",
        jobs,
        expectedTotalJobs: state.totalJobs,
        targetJobIds,
      });
      if (!preflight.ok) {
        return await reject(preflight.reason, { state });
      }
      const affectedJobIds = canonicalControlJobIds(
        preflight.plan.control.affectedJobIds,
      );
      if (affectedJobIds.length > 0) {
        const applied = await applySupervisorResumeBatch(
          ctx,
          preflight.plan,
          now,
        );
        if (
          applied.patchedJobIds.length !== affectedJobIds.length
          || new Set(applied.patchedJobIds.map(String)).size
            !== affectedJobIds.length
        ) {
          throw new Error("Supervisor resume batch apply was incomplete");
        }
        await refreshSupervisorJobControlGroups(
          ctx,
          applied.touchedSchedulingGroupKeys,
          now,
        );
      }
      const inputRevision = state.inputRevision + 1;
      const sourcePauseControlReceiptId = pauseCohort?.receipt._id;
      const batchDigest = sourcePauseControlReceiptId
        ? await supervisorControlBatchDigest({
          missionId: args.missionId,
          action: "resume",
          requestKey: request.requestKey,
          requestDigest: request.requestDigest,
          expectedInputRevision: request.expectedInputRevision,
          resultInputRevision: inputRevision,
          affectedJobIds,
          sourcePauseControlReceiptId,
        })
        : undefined;
      const fleetManifest = sourcePauseControlReceiptId
        ? await buildSupervisorResumeFleetManifest(ctx, {
          missionId: args.missionId,
          affectedJobIds,
          binding: {
            missionId: String(args.missionId),
            requestKey: request.requestKey,
            requestDigest: request.requestDigest,
            expectedInputRevision: request.expectedInputRevision,
            resultInputRevision: inputRevision,
            sourcePauseControlReceiptId: String(
              sourcePauseControlReceiptId,
            ),
          },
          now,
        })
        : null;
      const statePatch = {
        state: "ready",
        inputRevision,
        ...(affectedJobIds.length > 0
          ? { dirtyJobIds: affectedJobIds }
          : {}),
        nextTickAt: now,
        ...clearLease(),
        nonterminalJobCount,
        pauseCohortProtocolVersion: undefined,
        pauseCohortControlReceiptId: undefined,
        pauseCohortInputRevision: undefined,
        pauseCohortJobCount: undefined,
        pauseCohortDigest: undefined,
        updatedAt: now,
      } as const;
      const nextState = { ...state, ...statePatch };
      const missionPatch = {
        status: "running",
        phase: mission.pausedPhase ?? "supervising",
        pausedPhase: undefined,
        controlRequested: undefined,
        controlRequestedAt: undefined,
        updatedAt: now,
      };
      await ctx.db.patch(state._id, statePatch);
      await patchMissionWithRuntime(ctx, mission, missionPatch);
      await syncMissionSupervisorCommand(
        ctx,
        { ...mission, ...missionPatch },
        { ...state, ...statePatch },
        { mode: "clear" },
      );
      return await record({
        applied: true,
        noop: false,
        reason: "applied",
        scope: sourcePauseControlReceiptId
          ? "supervisor_active_job_batch"
          : "supervisor_only_no_active_jobs",
        resultState: "ready",
        resultInputRevision: inputRevision,
        ...(batchDigest === undefined
          ? {}
          : {
            batchProtocolVersion: 1,
            affectedJobIds,
            affectedJobCount: affectedJobIds.length,
            batchDigest,
            sourcePauseControlReceiptId,
            ...(fleetManifest
              ? {
                fleetManifestProtocolVersion:
                  fleetManifest.protocolVersion,
                fleetManifest: fleetManifest.members,
                fleetManifestCount: fleetManifest.memberCount,
                fleetManifestDigest: fleetManifest.fleetDigest,
              }
              : {}),
          }),
        wakeTicket: supervisorWakeTicket(nextState),
      });
    }

    if (request.action === "cancel") {
      const inputRevision = state.inputRevision + 1;
      const statePatch = {
        state: "terminal",
        inputRevision,
        nextTickAt: undefined,
        ...clearLease(),
        updatedAt: now,
      } as const;
      const missionPatch = {
        status: "cancelled",
        phase: "cancelled",
        pausedPhase: undefined,
        controlRequested: undefined,
        controlRequestedAt: undefined,
        completedAt: now,
        updatedAt: now,
      };
      await ctx.db.patch(state._id, statePatch);
      await patchMissionWithRuntime(ctx, mission, missionPatch);
      await syncMissionSupervisorCommand(
        ctx,
        { ...mission, ...missionPatch },
        { ...state, ...statePatch },
        { mode: "clear" },
      );
      await resolveSupervisorAttention(ctx, args.missionId, now, true);
      return await record({
        applied: true,
        noop: false,
        reason: "applied",
        scope: "supervisor_only_no_active_jobs",
        resultState: "terminal",
        resultInputRevision: inputRevision,
        wakeTicket: null,
      });
    }

    if (request.action === "steer") {
      if (
        !["ready", "waiting", "leased"].includes(state.state)
        || mission.status !== "running"
      ) {
        return await reject("invalid_transition", { state });
      }
      const steerRevision = Number(mission.steerRevision ?? 0) + 1;
      if (!Number.isSafeInteger(steerRevision)) {
        return await reject("invalid_state_bounds", { state });
      }
      const inputRevision = state.inputRevision + 1;
      const nextState = {
        ...state,
        state: "ready" as const,
        inputRevision,
      };
      const statePatch = {
        state: "ready" as const,
        inputRevision,
        dirtyJobIds: [],
        nextTickAt: now,
        ...clearLease(),
        updatedAt: now,
      };
      const missionPatch = {
        steer: request.input,
        steerRevision,
        phase: "planning",
        failureReason: undefined,
        updatedAt: now,
      };
      await ctx.db.patch(state._id, statePatch);
      await patchMissionWithRuntime(ctx, mission, missionPatch);
      await syncMissionSupervisorCommand(
        ctx,
        { ...mission, ...missionPatch },
        { ...state, ...statePatch },
        { mode: "clear" },
      );
      return await record({
        applied: true,
        noop: false,
        reason: "applied",
        scope: "planning_only_zero_jobs",
        resultState: "ready",
        resultInputRevision: inputRevision,
        wakeTicket: supervisorWakeTicket(nextState),
      });
    }

    if (
      state.state !== "needs_input"
      || mission.status !== "needs_input"
    ) {
      return await reject("invalid_transition", { state });
    }
    const steerRevision = Number(mission.steerRevision ?? 0) + 1;
    if (!Number.isSafeInteger(steerRevision)) {
      return await reject("invalid_state_bounds", { state });
    }
    const inputRevision = state.inputRevision + 1;
    const nextState = {
      ...state,
      state: "ready" as const,
      inputRevision,
    };
    const statePatch = {
      state: "ready" as const,
      inputRevision,
      dirtyJobIds: [],
      nextTickAt: now,
      ...clearLease(),
      consecutiveFailures: 0,
      lastErrorCode: undefined,
      lastErrorAt: undefined,
      updatedAt: now,
    };
    const missionPatch = {
      status: "running",
      phase: "planning",
      steer: request.input,
      steerRevision,
      failureReason: undefined,
      updatedAt: now,
    };
    await ctx.db.patch(state._id, statePatch);
    await patchMissionWithRuntime(ctx, mission, missionPatch);
    await syncMissionSupervisorCommand(
      ctx,
      { ...mission, ...missionPatch },
      { ...state, ...statePatch },
      { mode: "clear" },
    );
    await resolveSupervisorAttention(ctx, args.missionId, now, false);
    return await record({
      applied: true,
      noop: false,
      reason: "applied",
      scope: terminalInputTarget
        ? `terminal_leaf_recovery_input:${String(terminalInputTarget._id)}`
        : "planning_only_zero_jobs",
      resultState: "ready",
      resultInputRevision: inputRevision,
      wakeTicket: supervisorWakeTicket(nextState),
    });
  },
});

