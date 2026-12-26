import { query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { sha256Hex } from "../../src/lib/source-admission";
import { canonicalSupervisorControlBatchDigest } from "../../src/lib/supervisor-fleet-manifest";
import { SAFE_KEY, boundedText, canonicalJson, utf8Bytes, validFenceInteger } from "./safe-key.impl";
import type { JsonValue, Mission, MissionSupervisorControl, MissionSupervisorState } from "./safe-key.impl";
import { pendingInputAuthority, snapshotJob, terminalAuthorityAndReceipt } from "./is-due.impl";
import { FAILURE_ESCALATION_COUNT, MISSION_SUPERVISOR_MAX_JOBS, SNAPSHOT_MAX_BYTES } from "./mission-supervisor-lease-ms.impl";
import type { SupervisorControlAction } from "./mission-supervisor-lease-ms.impl";
import { sortedAdmissions } from "./normalize-supervisor-decision.impl";
import { canonicalControlJobIds } from "./hold-mission-for-input.impl";
import type { NormalizedControlRequest } from "./hold-mission-for-input.impl";

export async function authoritativeSnapshot(
  ctx: Pick<MutationCtx, "db">,
  mission: Mission,
  state: MissionSupervisorState,
  jobs: Doc<"jobs">[],
): Promise<{ snapshot: JsonValue; snapshotJson: string; snapshotDigest: string }> {
  const missionCriteria = Array.isArray(mission.acceptanceCriteria)
    ? mission.acceptanceCriteria.map(String)
    : [];
  const missionSteer = typeof mission.steer === "string" ? mission.steer : undefined;
  const failureReason =
    typeof mission.failureReason === "string" ? mission.failureReason : undefined;
  const orderedJobs = [...jobs]
    .sort((left, right) => String(left._id).localeCompare(String(right._id)));
  const [terminalBindings, supersessionRows] = await Promise.all([
    Promise.all(
      orderedJobs.map((job) => terminalAuthorityAndReceipt(ctx, job)),
    ),
    ctx.db
      .query("missionSupervisorSupersessions")
      .withIndex("by_mission_created", (q) =>
        q.eq("missionId", mission._id)
      )
      .take(MISSION_SUPERVISOR_MAX_JOBS + 1),
  ]);
  if (supersessionRows.length > MISSION_SUPERVISOR_MAX_JOBS - 1) {
    throw new Error("supervisor_supersession_ledger_too_large");
  }
  const jobSnapshots = await Promise.all(
    orderedJobs.map((job, index) => snapshotJob(job, terminalBindings[index])),
  );
  const pendingInput =
    state.inputRevision > state.handledInputRevision
      && typeof mission.steer === "string"
    ? await pendingInputAuthority(
      ctx,
      mission,
      state,
      orderedJobs,
      supersessionRows,
    )
    : null;
  const snapshot: JsonValue = {
    protocolVersion: 1,
    mission: {
      missionId: String(mission._id),
      goal: mission.goal,
      mode: mission.mode ?? null,
      status: mission.status,
      originThreadId: mission.originThreadId ?? "main",
      priority: mission.priority ?? 50,
      risk: mission.risk ?? "low",
      acceptanceCriteria: missionCriteria.slice(0, 8).map((item) =>
        item.slice(0, 500)
      ),
      acceptanceCriteriaDigest: await sha256Hex(canonicalJson(missionCriteria)),
      projectAdmissions: sortedAdmissions(mission.projectAdmissions ?? []),
      controlRequested: mission.controlRequested ?? null,
      steer: missionSteer?.slice(0, 2_000) ?? null,
      steerDigest: missionSteer ? await sha256Hex(missionSteer) : null,
      steerRevision: mission.steerRevision ?? 0,
      failureReason: failureReason?.slice(0, 600) ?? null,
      failureReasonDigest: failureReason ? await sha256Hex(failureReason) : null,
    },
    supervisor: {
      requestDigest: state.requestDigest,
      requestPayloadJson: state.requestPayloadJson,
      epoch: state.epoch,
      nextDecisionSequence: state.nextDecisionSequence,
      inputRevision: state.inputRevision,
      handledInputRevision: state.handledInputRevision,
      dirtyJobIds: [...state.dirtyJobIds].map(String).sort(),
      totalJobs: state.totalJobs,
      maxJobs: state.maxJobs,
      decisionCount: state.decisionCount,
      maxDecisions: state.maxDecisions,
      deadlineAt: state.deadlineAt,
      lastDecisionKey: state.lastDecisionKey ?? null,
      lastDecisionDigest: state.lastDecisionDigest ?? null,
    },
    jobs: jobSnapshots,
    pendingInputAuthority: pendingInput,
    supersessions: supersessionRows
      .sort((left, right) =>
        left.createdAt - right.createdAt
        || String(left._id).localeCompare(String(right._id))
      )
      .map((row) => ({
        supersessionId: String(row._id),
        supersessionKey: row.supersessionKey,
        supersessionDigest: row.supersessionDigest,
        decisionKey: row.decisionKey,
        decisionOrdinal: row.decisionOrdinal,
        mode: row.mode,
        rootJobId: String(row.rootJobId),
        generation: row.generation,
        autonomousRecoveryCount: row.autonomousRecoveryCount,
        predecessorJobId: String(row.predecessorJobId),
        predecessorAttempt: row.predecessorAttempt,
        predecessorReceiptDigest: row.predecessorReceiptDigest,
        successorJobId: String(row.successorJobId),
        successorSchedulingBindingDigest:
          row.successorSchedulingBindingDigest,
        successorWorkOrderRevisionId:
          String(row.successorWorkOrderRevisionId),
        successorWorkOrderRevisionDigest:
          row.successorWorkOrderRevisionDigest,
        successorCanonicalProjectId: row.successorCanonicalProjectId,
        successorRepository: row.successorRepository ?? null,
        successorSourceAdmissionDigest: row.successorSourceAdmissionDigest,
        observedInputRevision: row.observedInputRevision,
        inputControlReceiptId: row.inputControlReceiptId
          ? String(row.inputControlReceiptId)
          : null,
        inputControlRequestDigest: row.inputControlRequestDigest ?? null,
        inputControlDigest: row.inputControlDigest ?? null,
      })),
  };
  const snapshotJson = canonicalJson(snapshot);
  if (utf8Bytes(snapshotJson) > SNAPSHOT_MAX_BYTES) {
    throw new Error("supervisor_snapshot_too_large");
  }
  return {
    snapshot,
    snapshotJson,
    snapshotDigest: await sha256Hex(snapshotJson),
  };
}

export async function upsertSupervisorAttention(
  ctx: Pick<MutationCtx, "db">,
  mission: Mission,
  code: string,
  failures: number,
  detail: string,
  now: number,
  options: {
    fingerprintSuffix?: string;
    titlePrefix?: string;
    severity?: "medium" | "high";
  } = {},
) {
  const fingerprint =
    `mission-supervisor:${String(mission._id)}:${options.fingerprintSuffix ?? "needs-input"}`;
  const existing = await ctx.db
    .query("attentionItems")
    .withIndex("by_fingerprint", (q) => q.eq("fingerprint", fingerprint))
    .first();
  const value = {
    fingerprint,
    project: mission.primaryRepo,
    title: `${options.titlePrefix ?? "Supervisor needs input"} · ${mission.goal.slice(0, 96)}`,
    detail: detail.slice(0, 2_000),
    evidence: [code, `failures:${failures}`],
    severity: options.severity
      ?? (failures >= FAILURE_ESCALATION_COUNT ? "high" : "medium"),
    impact: Math.min(100, 55 + failures * 8),
    urgency: Math.min(100, 50 + failures * 10),
    confidence: 1,
    actionClass: "ask",
    authority: "mission-supervisor",
    status: "open",
    updatedAt: now,
  };
  if (existing) {
    await ctx.db.patch(existing._id, value);
    return existing._id;
  }
  return await ctx.db.insert("attentionItems", { ...value, createdAt: now });
}

export async function resolveSupervisorAttention(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  now: number,
  includeTerminalFailure: boolean,
) {
  const suffixes = includeTerminalFailure
    ? ["needs-input", "failed"]
    : ["needs-input"];
  for (const suffix of suffixes) {
    const rows = await ctx.db
      .query("attentionItems")
      .withIndex("by_fingerprint", (q) =>
        q.eq(
          "fingerprint",
          `mission-supervisor:${String(missionId)}:${suffix}`,
        )
      )
      .take(2);
    if (rows.length > 1) {
      throw new Error("Supervisor attention authority is not unique");
    }
    const attention = rows[0];
    if (
      attention
      && attention.authority === "mission-supervisor"
      && attention.status !== "resolved"
      && attention.status !== "dismissed"
    ) {
      await ctx.db.patch(attention._id, { status: "resolved", updatedAt: now });
    }
  }
}

export async function normalizedControlRequest(args: {
  missionId: Id<"missions">;
  requestKey: string;
  action: SupervisorControlAction;
  expectedInputRevision: number;
  input?: string;
}): Promise<NormalizedControlRequest> {
  const requestKey = args.requestKey.trim();
  if (!SAFE_KEY.test(requestKey)) {
    throw new Error("requestKey has an invalid format");
  }
  validFenceInteger(args.expectedInputRevision, "expectedInputRevision");
  const expectsInput =
    args.action === "steer" || args.action === "provide_input";
  const input = expectsInput
    ? boundedText(args.input ?? "", "input", 1, 2_000)
    : undefined;
  if (!expectsInput && typeof args.input === "string" && args.input.trim()) {
    throw new Error(`${args.action} does not accept input`);
  }
  const requestDigest = await sha256Hex(canonicalJson({
    protocolVersion: 1,
    missionId: String(args.missionId),
    action: args.action,
    expectedInputRevision: args.expectedInputRevision,
    input: input ?? null,
  }));
  return {
    requestKey,
    requestDigest,
    action: args.action,
    expectedInputRevision: args.expectedInputRevision,
    input,
    inputDigest: input === undefined ? undefined : await sha256Hex(input),
  };
}

export async function supervisorControlBatchDigest(args: {
  missionId: Id<"missions">;
  action: "pause" | "resume";
  requestKey: string;
  requestDigest: string;
  expectedInputRevision: number;
  resultInputRevision: number;
  affectedJobIds: readonly Id<"jobs">[];
  sourcePauseControlReceiptId?: Id<"missionSupervisorControls">;
}): Promise<string> {
  return await canonicalSupervisorControlBatchDigest({
    missionId: String(args.missionId),
    action: args.action,
    requestKey: args.requestKey,
    requestDigest: args.requestDigest,
    expectedInputRevision: args.expectedInputRevision,
    resultInputRevision: args.resultInputRevision,
    affectedJobIds: canonicalControlJobIds(args.affectedJobIds).map(String),
    sourcePauseControlReceiptId:
      args.sourcePauseControlReceiptId === undefined
        ? undefined
        : String(args.sourcePauseControlReceiptId),
  });
}

export type PauseCohortAuthority =
  | {
      ok: true;
      receipt: MissionSupervisorControl;
      affectedJobIds: Id<"jobs">[];
    }
  | { ok: false; reason: "missing_or_invalid_pause_cohort" };

