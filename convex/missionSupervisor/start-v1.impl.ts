import { mutation, query } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { dispatcherAuthArgs, requireDispatcher } from "../controlAuth";
import { insertMissionWithRuntime } from "../controlPlane";
import { projectSourceAdmissionValidator, validProjectAdmissions } from "../sourceAdmission";
import { sha256Hex } from "../../src/lib/source-admission";
import { syncMissionSupervisorCommand } from "../missionSupervisorCommand";
import { MISSION_SUPERVISOR_MAX_DECISIONS, MISSION_SUPERVISOR_MAX_JOBS, profileValidator, requestedWorkstreamValidator } from "./mission-supervisor-lease-ms.impl";
import { riskValidator } from "./safe-key.impl";
import { normalizedStartRequest, supervisorWakeTicket } from "./normalize-supervisor-decision.impl";
import { isDue } from "./is-due.impl";

export const startV1 = mutation({
  args: {
    requestKey: v.string(),
    goal: v.string(),
    profile: v.optional(profileValidator),
    context: v.optional(v.string()),
    repo: v.optional(v.string()),
    desiredWorkstreams: v.optional(v.number()),
    requestedWorkstreams: v.optional(v.array(requestedWorkstreamValidator)),
    acceptanceCriteria: v.optional(v.array(v.string())),
    projectAdmissions: v.array(projectSourceAdmissionValidator),
    originThreadId: v.optional(v.string()),
    priority: v.optional(v.number()),
    risk: v.optional(riskValidator),
    deadlineMs: v.optional(v.number()),
    ...dispatcherAuthArgs,
  },
  handler: async (ctx, args) => {
    await requireDispatcher(ctx, args);
    const normalized = normalizedStartRequest(args);
    const requestDigest = await sha256Hex(normalized.requestPayloadJson);
    const idempotencyDigest = await sha256Hex(
      normalized.idempotencyPayloadJson,
    );
    const prior = await ctx.db
      .query("missionSupervisorState")
      .withIndex("by_request", (q) =>
        q.eq("requestKey", normalized.requestKey)
      )
      .take(2);
    if (prior.length > 1) throw new Error("Supervisor request key is not unique");
    if (prior[0]) {
      if (!await validProjectAdmissions(
        normalized.payload.projectAdmissions,
        { requireFresh: false },
      )) {
        throw new Error(
          "Supervisor request replay requires valid canonical project admissions",
        );
      }
      if (
        prior[0].requestDigest
          !== await sha256Hex(prior[0].requestPayloadJson)
      ) {
        throw new Error(
          "Supervisor request replay references invalid persisted authority",
        );
      }
      if (
        prior[0].idempotencyDigest === undefined
          ? prior[0].requestDigest !== requestDigest
          : prior[0].idempotencyDigest !== idempotencyDigest
      ) {
        throw new Error("Supervisor request key conflicts with a different payload");
      }
      if (prior[0].idempotencyDigest === undefined) {
        await ctx.db.patch(prior[0]._id, { idempotencyDigest });
      }
      const mission = await ctx.db.get(prior[0].missionId);
      if (!mission || mission.mode !== "supervised") {
        throw new Error("Supervisor request replay references invalid authority");
      }
      await syncMissionSupervisorCommand(
        ctx,
        mission,
        prior[0],
        prior[0].state === "needs_input"
          && typeof mission.failureReason === "string"
          ? { mode: "set", question: mission.failureReason }
          : { mode: "preserve" },
      );
      return {
        replayed: true,
        missionId: prior[0].missionId,
        stateId: prior[0]._id,
        requestDigest: prior[0].requestDigest,
        deadlineAt: prior[0].deadlineAt,
        wakeTicket: isDue(prior[0], Date.now())
          ? supervisorWakeTicket(prior[0])
          : null,
      };
    }

    if (!await validProjectAdmissions(normalized.payload.projectAdmissions, {
      requireFresh: true,
    })) {
      throw new Error("Supervisor mission requires fresh canonical project admissions");
    }
    const admittedRepositories = new Set(
      normalized.payload.projectAdmissions
        .map((admission) => admission.repository)
        .filter((repository): repository is string => typeof repository === "string"),
    );
    const requestedRepositories = [
      normalized.payload.repo,
      ...normalized.payload.requestedWorkstreams.map((workstream) => workstream.repo),
    ].filter((repository): repository is string => typeof repository === "string");
    if (requestedRepositories.some((repository) => !admittedRepositories.has(repository))) {
      throw new Error("Supervisor request references a repository outside its project admissions");
    }

    const now = Date.now();
    const primaryAdmission = normalized.payload.repo
      ? normalized.payload.projectAdmissions.find((admission) =>
          admission.repository === normalized.payload.repo
        )
      : normalized.payload.projectAdmissions.length === 1
        ? normalized.payload.projectAdmissions[0]
        : undefined;
    const missionId: Id<"missions"> = await insertMissionWithRuntime(ctx, {
      goal: normalized.payload.goal,
      admissionProtocolVersion: 2,
      mode: "supervised",
      status: "running",
      agentCount: 0,
      originThreadId: normalized.payload.originThreadId,
      managerAgentId: "jarvis",
      priority: normalized.payload.priority,
      risk: normalized.payload.risk,
      phase: "supervising",
      percent: 0,
      acceptanceCriteria: normalized.payload.acceptanceCriteria,
      projectAdmissions: normalized.payload.projectAdmissions,
      canonicalProjectId: primaryAdmission?.canonicalProjectId,
      primaryRepo: primaryAdmission?.repository,
      sourceProvider: primaryAdmission?.sourceProvider,
      sourceBranch: primaryAdmission?.sourceBranch,
      sourceRef: primaryAdmission?.sourceRef,
      sourceHeadSha: primaryAdmission?.sourceHeadSha,
      sourceObservedAt: primaryAdmission?.sourceObservedAt,
      sourceAdmissionDigest: primaryAdmission?.sourceAdmissionDigest,
      createdAt: now,
      updatedAt: now,
    });
    const deadlineAt = now + normalized.payload.deadlineMs;
    const initialState = {
      protocolVersion: 1 as const,
      missionId,
      requestKey: normalized.requestKey,
      requestDigest,
      requestPayloadJson: normalized.requestPayloadJson,
      idempotencyDigest,
      state: "ready" as const,
      epoch: 1,
      nextDecisionSequence: 1,
      inputRevision: 1,
      handledInputRevision: 0,
      dirtyJobIds: [],
      nextTickAt: now,
      leaseVersion: 0,
      totalJobs: 0,
      nonterminalJobCount: 0,
      activeJobControlProtocolVersion: 1 as const,
      activeJobControlActions: [
        "pause" as const,
        "resume" as const,
      ],
      maxJobs: MISSION_SUPERVISOR_MAX_JOBS,
      decisionCount: 0,
      maxDecisions: MISSION_SUPERVISOR_MAX_DECISIONS,
      deadlineAt,
      consecutiveFailures: 0,
      createdAt: now,
      updatedAt: now,
    };
    const stateId = await ctx.db.insert("missionSupervisorState", initialState);
    const [mission, state] = await Promise.all([
      ctx.db.get(missionId),
      ctx.db.get(stateId),
    ]);
    if (!mission || !state) {
      throw new Error("Supervisor command projection source was not persisted");
    }
    await syncMissionSupervisorCommand(
      ctx,
      mission,
      state,
      { mode: "clear" },
    );
    return {
      replayed: false,
      missionId,
      stateId,
      requestDigest,
      deadlineAt,
      wakeTicket: supervisorWakeTicket(initialState),
    };
  },
});

