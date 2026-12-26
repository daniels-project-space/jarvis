import { query, type MutationCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { readAttemptExecutionAuthority } from "../controlPlane";
import { sha256Hex } from "../../src/lib/source-admission";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { TERMINAL_JOB_STATUSES, canonicalJson, truncateUtf8 } from "./safe-key.impl";
import type { JsonValue, Mission, MissionSupervisorState } from "./safe-key.impl";

export function isDue(state: MissionSupervisorState, now: number): boolean {
  if (state.state === "ready" || state.state === "waiting") {
    return typeof state.nextTickAt === "number" && state.nextTickAt <= now;
  }
  return state.state === "leased"
    && typeof state.leaseUntil === "number"
    && state.leaseUntil <= now;
}

function excerpt(value: unknown, maximum: number): string | null {
  return typeof value === "string" ? value.slice(0, maximum) : null;
}

function boundedSnapshotList(value: readonly string[], maximumItems = 8): string[] {
  return value
    .slice(0, maximumItems)
    .map((item) => truncateUtf8(redactSensitiveText(String(item)), 500));
}

export async function terminalAuthorityAndReceipt(
  ctx: Pick<MutationCtx, "db">,
  job: Doc<"jobs">,
): Promise<{ authorityDigest: string | null; receipt: JsonValue }> {
  if (!TERMINAL_JOB_STATUSES.has(job.status)) {
    return { authorityDigest: null, receipt: null };
  }
  const attempt = Number(job.attempt ?? 1);
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    return { authorityDigest: null, receipt: null };
  }
  const [authority, receipts] = await Promise.all([
    readAttemptExecutionAuthority(ctx, job, attempt),
    ctx.db
      .query("workReceipts")
      .withIndex("by_job_attempt", (q) =>
        q.eq("jobId", job._id).eq("attempt", attempt)
      )
      .take(2),
  ]);
  if (receipts.length !== 1) {
    return {
      authorityDigest: authority?.authorityDigest ?? null,
      receipt: null,
    };
  }
  const receipt = receipts[0];
  return {
    authorityDigest: authority?.authorityDigest ?? null,
    receipt: {
      jobId: String(receipt.jobId),
      attempt: receipt.attempt,
      protocolVersion: receipt.protocolVersion ?? null,
      receiptDigest: receipt.receiptDigest ?? null,
      terminalCode: receipt.terminalCode ?? null,
      recoveryDisposition: receipt.recoveryDisposition ?? null,
      observedInputRevision: receipt.observedInputRevision ?? null,
      status: receipt.status,
      verification: receipt.verification,
      authorityDigest: receipt.authorityDigest ?? null,
      schedulingBindingDigest: receipt.schedulingBindingDigest ?? null,
      workOrderRevisionId: receipt.workOrderRevisionId
        ? String(receipt.workOrderRevisionId)
        : null,
      workOrderRevision: receipt.workOrderRevision ?? null,
      workOrderRevisionDigest: receipt.workOrderRevisionDigest ?? null,
      canonicalProjectId: receipt.canonicalProjectId ?? null,
      repository: receipt.repository ?? null,
      resultDigest: receipt.resultDigest ?? null,
      evidenceDigest: receipt.evidenceDigest ?? null,
      acceptanceEvidence: boundedSnapshotList(receipt.acceptanceEvidence),
      artifacts: boundedSnapshotList(receipt.artifacts),
      reviewReceiptDigest: receipt.reviewReceiptDigest ?? null,
    },
  };
}

export async function snapshotJob(
  job: Doc<"jobs">,
  terminal: { authorityDigest: string | null; receipt: JsonValue },
): Promise<JsonValue> {
  const task = String(job.task ?? "");
  const result = typeof job.result === "string" ? job.result : undefined;
  const verificationNote =
    typeof job.verificationNote === "string" ? job.verificationNote : undefined;
  const criteria = Array.isArray(job.acceptanceCriteria)
    ? job.acceptanceCriteria.map(String)
    : [];
  const dependsOn = Array.isArray(job.dependsOn)
    ? job.dependsOn.map(String).sort()
    : [];
  const steer = typeof job.steer === "string" ? job.steer : undefined;
  const evidenceSummary =
    typeof job.evidenceSummary === "string" ? job.evidenceSummary : undefined;
  return {
    jobId: String(job._id),
    supervisorEpoch: job.supervisorEpoch ?? null,
    supervisorDecisionKey: job.supervisorDecisionKey ?? null,
    supervisorJobOrdinal: job.supervisorJobOrdinal ?? null,
    label: excerpt(job.label, 80),
    task: task.slice(0, 600),
    taskDigest: await sha256Hex(task),
    repo: excerpt(job.repo, 120),
    status: String(job.status),
    readonly: job.readonly ?? null,
    agentId: excerpt(job.agentId, 40),
    model: excerpt(job.model, 24),
    reasoningEffort: excerpt(job.reasoningEffort, 24),
    risk: excerpt(job.risk, 24),
    priority: typeof job.priority === "number" ? job.priority : null,
    approvalRequired: job.approvalRequired ?? null,
    approvalStatus: excerpt(job.approvalStatus, 32),
    approvalReason: excerpt(job.approvalReason, 300),
    attempt: job.attempt ?? 1,
    maxAttempts: job.maxAttempts ?? 1,
    steer: steer?.slice(0, 500) ?? null,
    steerDigest: steer ? await sha256Hex(steer) : null,
    steerRevision: job.steerRevision ?? 0,
    dependsOn: dependsOn.slice(0, 16),
    dependsOnDigest: await sha256Hex(canonicalJson(dependsOn)),
    acceptanceCriteria: criteria.slice(0, 8).map((item) => item.slice(0, 500)),
    acceptanceCriteriaDigest: await sha256Hex(canonicalJson(criteria)),
    authorityDigest: terminal.authorityDigest,
    workOrderRevision: job.workOrderRevision ?? null,
    workOrderRevisionDigest: excerpt(job.workOrderRevisionDigest, 64),
    schedulingBindingDigest: excerpt(job.schedulingBindingDigest, 64),
    sourceAdmissionDigest: excerpt(job.sourceAdmissionDigest, 64),
    sourceHeadSha: excerpt(job.sourceHeadSha, 80),
    integrationState: excerpt(job.integrationState, 40),
    deliveryStatus: excerpt(job.deliveryStatus, 32),
    reviewReceiptDigest: excerpt(job.reviewReceiptDigest, 64),
    result: result?.slice(0, 2_000) ?? null,
    resultDigest: result ? await sha256Hex(result) : null,
    verificationVerdict: excerpt(job.verificationVerdict, 32),
    verificationNote: verificationNote?.slice(0, 500) ?? null,
    evidenceDigest: verificationNote ? await sha256Hex(verificationNote) : null,
    evidenceSummary: evidenceSummary?.slice(0, 500) ?? null,
    evidenceSummaryDigest: evidenceSummary
      ? await sha256Hex(evidenceSummary)
      : null,
    stallReason: job.status === "stalled" ? excerpt(job.stallReason, 400) : null,
    completedAt: job.completedAt ?? null,
    receipt: terminal.receipt,
  };
}

export async function pendingInputAuthority(
  ctx: Pick<MutationCtx, "db">,
  mission: Mission,
  state: MissionSupervisorState,
  jobs: Doc<"jobs">[],
  supersessions: Doc<"missionSupervisorSupersessions">[],
): Promise<JsonValue> {
  if (typeof state.lastDecisionKey !== "string") return null;
  const decisions = await ctx.db
    .query("missionSupervisorDecisions")
    .withIndex("by_key", (q) => q.eq("decisionKey", state.lastDecisionKey!))
    .take(2);
  const decision = decisions.length === 1 ? decisions[0] : null;
  if (
    !decision
    || decision.kind !== "request_input"
    || !decision.inputTargetJobId
    || !decision.inputTargetReceiptDigest
  ) return null;
  const target = jobs.find((job) =>
    String(job._id) === String(decision.inputTargetJobId)
  );
  if (
    !target
    || supersessions.some((edge) =>
      String(edge.predecessorJobId) === String(target._id)
    )
  ) return null;
  const terminal = await exactTerminalWorkReceipt(ctx, target);
  if (
    !terminal
    || terminal.receipt.receiptDigest !== decision.inputTargetReceiptDigest
  ) return null;
  const controls = await ctx.db
    .query("missionSupervisorControls")
    .withIndex("by_mission_created", (q) => q.eq("missionId", mission._id))
    .order("desc")
    .take(8);
  const steerDigest = typeof mission.steer === "string"
    ? await sha256Hex(mission.steer)
    : null;
  const control = controls.find((receipt) =>
    receipt.action === "provide_input"
    && receipt.applied
    && !receipt.noop
    && receipt.scope === `terminal_leaf_recovery_input:${String(target._id)}`
    && receipt.expectedInputRevision === decision.observedInputRevision
    && receipt.resultInputRevision === state.inputRevision
    && state.inputRevision === decision.observedInputRevision + 1
    && typeof receipt.inputDigest === "string"
    && receipt.inputDigest === steerDigest
  );
  return {
    requestDecisionKey: decision.decisionKey,
    requestObservedInputRevision: decision.observedInputRevision,
    predecessorJobId: String(target._id),
    predecessorAttempt: terminal.receipt.attempt,
    predecessorReceiptId: String(terminal.receipt._id),
    predecessorReceiptDigest: terminal.receipt.receiptDigest,
    terminalCode: terminal.receipt.terminalCode ?? null,
    recoveryDisposition: terminal.receipt.recoveryDisposition ?? null,
    controlReceiptId: control ? String(control._id) : null,
    controlRequestDigest: control?.requestDigest ?? null,
    controlExpectedInputRevision: control?.expectedInputRevision ?? null,
    controlInputDigest: control?.inputDigest ?? null,
    controlResultInputRevision: control?.resultInputRevision ?? null,
    steerDigest,
    steerDigestMatchesControl: Boolean(
      control?.inputDigest
      && steerDigest
      && control.inputDigest === steerDigest,
    ),
  };
}

