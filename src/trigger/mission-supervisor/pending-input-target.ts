import { task } from "@trigger.dev/sdk/v3";
import { SupervisorRuntimeError, modelMetadata, parseWithCode, policyMetadata, safeBoundedText, sha256Hex, utf8Bytes } from "./max-jobs";
import type { AuthoritativeSnapshot, ExactTerminalJob, PreparedDecision, ReceiptReadyJob } from "./max-jobs";
import { exactTerminalReceipt, lineageNode, recoveryAuthoritySchema } from "./validated-recovery-lineage";
import type { ModelRecoveryTarget, ValidatedRecoveryLineage } from "./validated-recovery-lineage";
import { synthesisOutputSchema } from "./snapshot-job-schema";
import type { PendingInputAuthority } from "./snapshot-job-schema";
import { invalidPendingInput } from "./active-decision";
import { MISSION_SUPERVISOR_MODEL_TIMEOUT_MS } from "./mission-supervisor-queue";
import type { MissionSupervisorTickDependencies } from "./mission-supervisor-queue";
import { allowedSynthesisEvidence } from "./run-jarvis-receipt-synthesis";

export function pendingInputTarget(
  snapshot: AuthoritativeSnapshot,
  lineage: ValidatedRecoveryLineage,
): ModelRecoveryTarget | null {
  const pending: PendingInputAuthority | null = snapshot.pendingInputAuthority;
  if (!pending) return null;
  const job = lineage.leaves.find((candidate) =>
    candidate.jobId === pending.predecessorJobId
  );
  if (
    !job
    || !exactTerminalReceipt(job)
    || pending.predecessorAttempt !== job.attempt
    || pending.predecessorReceiptDigest !== job.receipt.receiptDigest
    || pending.terminalCode !== job.receipt.terminalCode
    || pending.recoveryDisposition !== job.receipt.recoveryDisposition
  ) {
    invalidPendingInput(
      "Pending input does not target one exact terminal recovery leaf",
    );
  }
  const steer = snapshot.mission.steer;
  const steerDigest = steer ? sha256Hex(steer) : null;
  if (
    !pending.controlReceiptId
    || !pending.controlRequestDigest
    || !pending.controlInputDigest
    || pending.controlResultInputRevision === null
    || !pending.steerDigestMatchesControl
    || !steer
    || !steerDigest
    || pending.requestDecisionKey !== snapshot.supervisor.lastDecisionKey
    || pending.requestObservedInputRevision
      !== snapshot.supervisor.handledInputRevision
    || pending.controlExpectedInputRevision
      !== snapshot.supervisor.handledInputRevision
    || pending.controlResultInputRevision !== snapshot.supervisor.inputRevision
    || snapshot.supervisor.handledInputRevision + 1
      !== snapshot.supervisor.inputRevision
    || job.receipt.observedInputRevision
      !== snapshot.supervisor.handledInputRevision
    || pending.controlResultInputRevision
      <= job.receipt.observedInputRevision
    || pending.steerDigest !== steerDigest
    || pending.controlInputDigest !== steerDigest
    || snapshot.mission.steerDigest !== steerDigest
    || snapshot.mission.steerRevision < 1
  ) {
    invalidPendingInput(
      "Pending input control, revision, and steer digests are not exact",
    );
  }
  const authority = parseWithCode(
    recoveryAuthoritySchema,
    {
      model: job.model,
      agentId: job.agentId,
      risk: job.risk,
    },
    "recovery_authority_invalid",
    "Input revision workstream authority is invalid",
  );
  return {
    job,
    node: lineageNode(lineage, job),
    mode: "input_revision",
    authority,
    targetedInput: steer,
  };
}

export function targetedInputDecision(
  job: ExactTerminalJob,
  detail: string,
): PreparedDecision {
  const label = job.label ?? job.task.slice(0, 80);
  const requested = job.status === "needs_input" && job.result
    ? ` Answer the agent's exact blocker: ${job.result}`
    : "";
  const question = safeBoundedText(
    `For "${label}", provide one explicit revised instruction or scope that resolves ${detail}.${requested} Your answer will be bound only to receipt ${job.receipt.receiptDigest.slice(0, 16)} and used to create a new successor; the terminal job will not be revived. If no safe revision exists, start a new mission instead.`,
    1_000,
    `Provide one explicit revised instruction for "${label}", or start a new mission instead.`,
  );
  const reason = safeBoundedText(
    `${label} requires Daniel-directed input before any new successor can be admitted (${job.receipt.terminalCode}).`,
    500,
    "Exact terminal recovery requires Daniel-directed input.",
  );
  return {
    decision: {
      kind: "request_input",
      question,
      reason,
      target: {
        predecessorJobId: job.jobId,
        predecessorReceiptDigest: job.receipt.receiptDigest,
      },
    },
    rationale: reason,
    metadata: policyMetadata(
      "Deterministic exact-target input policy; no model was invoked",
    ),
  };
}

export async function synthesisDecision(
  snapshot: AuthoritativeSnapshot,
  jobs: ReceiptReadyJob[],
  signal: AbortSignal,
  dependencies: MissionSupervisorTickDependencies,
): Promise<PreparedDecision> {
  if (jobs.length === 1) {
    const job = jobs[0];
    const result = safeBoundedText(
      job.result ?? job.evidenceSummary ?? job.verificationNote ?? "The workstream completed with an exact verified receipt.",
      3_500,
      "The workstream completed with an exact verified receipt.",
    );
    const label = safeBoundedText(job.label ?? "Mission outcome", 120, "Mission outcome");
    return {
      decision: { kind: "synthesize", summary: `${label}: ${result}` },
      rationale: "A single exact succeeded/pass receipt was projected deterministically; no synthesis model was needed.",
      metadata: policyMetadata("Single receipt-bound outcome needs no model synthesis"),
    };
  }
  const model = dependencies.createLanguageModel(
    "sol",
    MISSION_SUPERVISOR_MODEL_TIMEOUT_MS,
  );
  const output = await dependencies.runSynthesis(
    {
      missionId: snapshot.mission.missionId,
      goal: snapshot.mission.goal,
      acceptanceCriteria: snapshot.mission.acceptanceCriteria,
      jobs,
    },
    { model, abortSignal: signal },
  );
  const parsed = parseWithCode(
    synthesisOutputSchema,
    output,
    "synthesis_invalid",
    "Jarvis synthesis output is invalid",
  );
  const allowedEvidence = allowedSynthesisEvidence(jobs);
  if (
    utf8Bytes(parsed.summary) > 4_000 ||
    parsed.evidence.some(
      (item) => utf8Bytes(item) > 500 || !allowedEvidence.has(item),
    )
  ) {
    throw new SupervisorRuntimeError(
      "synthesis_invalid",
      "Jarvis synthesis is not receipt-bound",
    );
  }
  return {
    decision: { kind: "synthesize", summary: parsed.summary },
    rationale: safeBoundedText(
      `Jarvis synthesized ${jobs.length} exact succeeded/pass work receipt(s); Convex independently validates and derives persisted evidence.`,
      1_000,
      "Jarvis synthesized exact succeeded/pass work receipts.",
    ),
    metadata: modelMetadata(
      "Sol synthesized the complete receipt-bound mission result",
      "jarvis-receipt-synthesis-v1",
    ),
  };
}

