import type { LanguageModelV2 } from "@ai-sdk/provider";
import { Agent } from "@mastra/core/agent";
import { task } from "@trigger.dev/sdk/v3";
import type { MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import { TEAM_BY_SLUG } from "../../mastra/team";
import { MAX_AUTONOMOUS_RECOVERIES, MAX_RECOVERY_BATCH, MAX_RECOVERY_GENERATION, SupervisorRuntimeError, canonicalJson, parseWithCode, utf8Bytes } from "./max-jobs";
import type { AuthoritativeSnapshot, ReceiptReadyJob, RecoveryLineageNode, RecoveryOutput, SnapshotJob, SnapshotSupersession } from "./max-jobs";
import { exactTerminalReceipt } from "./validated-recovery-lineage";
import type { ValidatedRecoveryLineage } from "./validated-recovery-lineage";
import { invalidLineage, recoveryModeAllowed, recoveryOutputSchema } from "./canonical-supervisor-digest";
import { DIGEST, MAX_RECOVERY_PROMPT_BYTES, MAX_SYNTHESIS_PROMPT_BYTES } from "./mission-supervisor-queue";
import type { RecoveryInput, SynthesisInput, SynthesisOutput } from "./mission-supervisor-queue";
import { synthesisOutputSchema } from "./snapshot-job-schema";

export function validateRecoveryLineage(
  snapshot: AuthoritativeSnapshot,
): ValidatedRecoveryLineage {
  if (snapshot.supersessions.length > Math.max(0, snapshot.jobs.length - 1)) {
    invalidLineage("Recovery lineage contains more edges than a bounded forest");
  }
  const jobsById = new Map<string, SnapshotJob>();
  for (const job of snapshot.jobs) {
    if (
      jobsById.has(job.jobId)
      || job.supervisorEpoch === null
      || job.supervisorDecisionKey === null
      || !DIGEST.test(job.supervisorDecisionKey)
      || job.supervisorJobOrdinal === null
    ) {
      invalidLineage("Recovery job provenance is missing or ambiguous");
    }
    jobsById.set(job.jobId, job);
  }

  const incoming = new Map<string, SnapshotSupersession>();
  const outgoing = new Map<string, SnapshotSupersession>();
  const supersessionIds = new Set<string>();
  const supersessionKeys = new Set<string>();
  const rootGenerations = new Set<string>();
  for (const edge of snapshot.supersessions) {
    const predecessor = jobsById.get(edge.predecessorJobId);
    const successor = jobsById.get(edge.successorJobId);
    const rootGeneration = `${edge.rootJobId}:${edge.generation}`;
    if (
      !predecessor ||
      !successor ||
      predecessor.jobId === successor.jobId ||
      supersessionIds.has(edge.supersessionId) ||
      supersessionKeys.has(edge.supersessionKey) ||
      rootGenerations.has(rootGeneration) ||
      incoming.has(successor.jobId) ||
      outgoing.has(predecessor.jobId) ||
      edge.observedInputRevision > snapshot.supervisor.inputRevision
    ) {
      invalidLineage("Recovery lineage forks, merges, or references invalid jobs");
    }
    if (
      !exactTerminalReceipt(predecessor)
      || edge.predecessorAttempt !== predecessor.attempt
      || edge.predecessorReceiptDigest !== predecessor.receipt.receiptDigest
      || !recoveryModeAllowed(edge, predecessor)
    ) {
      invalidLineage("Recovery predecessor is not bound to one exact terminal receipt");
    }
    if (
      successor.supervisorDecisionKey !== edge.decisionKey
      || successor.supervisorJobOrdinal !== edge.decisionOrdinal
      || successor.schedulingBindingDigest
        !== edge.successorSchedulingBindingDigest
      || successor.workOrderRevisionDigest
        !== edge.successorWorkOrderRevisionDigest
      || successor.repo !== edge.successorRepository
      || successor.sourceAdmissionDigest
        !== edge.successorSourceAdmissionDigest
    ) {
      invalidLineage("Recovery successor authority does not match its lineage edge");
    }
    if (
      successor.receipt !== null
      && (
        !exactTerminalReceipt(successor)
        || successor.receipt.workOrderRevisionId
          !== edge.successorWorkOrderRevisionId
        || successor.receipt.canonicalProjectId
          !== edge.successorCanonicalProjectId
      )
    ) {
      invalidLineage("Terminal recovery successor does not match admitted authority");
    }
    supersessionIds.add(edge.supersessionId);
    supersessionKeys.add(edge.supersessionKey);
    rootGenerations.add(rootGeneration);
    incoming.set(successor.jobId, edge);
    outgoing.set(predecessor.jobId, edge);
  }

  const nodes = new Map<string, RecoveryLineageNode>();
  const visiting = new Set<string>();
  const resolve = (jobId: string): RecoveryLineageNode => {
    const prior = nodes.get(jobId);
    if (prior) return prior;
    if (visiting.has(jobId)) {
      invalidLineage("Recovery lineage contains a cycle");
    }
    visiting.add(jobId);
    const edge = incoming.get(jobId);
    let node: RecoveryLineageNode;
    if (!edge) {
      node = {
        rootJobId: jobId,
        generation: 0,
        autonomousRecoveryCount: 0,
      };
    } else {
      const parent = resolve(edge.predecessorJobId);
      node = {
        rootJobId: parent.rootJobId,
        generation: parent.generation + 1,
        autonomousRecoveryCount:
          parent.autonomousRecoveryCount
          + (edge.mode === "input_revision" ? 0 : 1),
      };
      if (
        edge.rootJobId !== node.rootJobId
        || edge.generation !== node.generation
        || edge.autonomousRecoveryCount !== node.autonomousRecoveryCount
        || node.generation > MAX_RECOVERY_GENERATION
        || node.autonomousRecoveryCount > MAX_AUTONOMOUS_RECOVERIES
      ) {
        invalidLineage("Recovery lineage resets or exceeds a bounded cap");
      }
    }
    visiting.delete(jobId);
    nodes.set(jobId, node);
    return node;
  };
  for (const job of snapshot.jobs) resolve(job.jobId);

  return {
    nodes,
    incoming,
    outgoing,
    leaves: snapshot.jobs
      .filter((job) => !outgoing.has(job.jobId))
      .sort((left, right) => left.jobId.localeCompare(right.jobId)),
  };
}

export function allowedSynthesisEvidence(jobs: readonly ReceiptReadyJob[]): Set<string> {
  return new Set(
    jobs.flatMap((job) => [
      ...job.receipt.acceptanceEvidence,
      ...job.receipt.artifacts,
    ]),
  );
}

export async function runJarvisReceiptSynthesis(
  input: SynthesisInput,
  options: { model: LanguageModelV2; abortSignal: AbortSignal },
): Promise<SynthesisOutput> {
  const evidence = allowedSynthesisEvidence(input.jobs);
  if (evidence.size === 0) {
    throw new SupervisorRuntimeError(
      "receipt_not_ready",
      "No receipt-bound synthesis evidence is available",
    );
  }
  const promptPayload = {
    protocolVersion: 1,
    missionId: input.missionId,
    goal: input.goal,
    acceptanceCriteria: input.acceptanceCriteria,
    jobs: input.jobs.map((job) => ({
      jobId: job.jobId,
      label: job.label,
      task: job.task,
      result: job.result,
      verificationNote: job.verificationNote,
      receipt: job.receipt,
    })),
  };
  const promptJson = canonicalJson(promptPayload);
  if (utf8Bytes(promptJson) > MAX_SYNTHESIS_PROMPT_BYTES) {
    throw new SupervisorRuntimeError(
      "synthesis_input_too_large",
      "Receipt-bound synthesis input is too large",
    );
  }
  const jarvis = new Agent({
    id: "jarvis-mission-supervisor-synthesis",
    name: TEAM_BY_SLUG.jarvis.name,
    description: TEAM_BY_SLUG.jarvis.description,
    instructions: `${TEAM_BY_SLUG.jarvis.instructions}

Synthesize only the supplied immutable successful work receipts. You have no tools.
Return a concise factual summary and select evidence strings verbatim from receipt acceptanceEvidence or artifacts.
Do not claim work, delivery, or verification that is absent from those receipts.`,
    model: options.model,
  });
  const generated = await jarvis.generate(promptJson, {
    abortSignal: options.abortSignal,
    structuredOutput: { schema: synthesisOutputSchema },
  });
  if (generated.error) throw generated.error;
  const output = parseWithCode(
    synthesisOutputSchema,
    generated.object,
    "synthesis_invalid",
    "Jarvis synthesis output is invalid",
  );
  if (
    utf8Bytes(output.summary) > 4_000 ||
    output.evidence.some(
      (item) => utf8Bytes(item) > 500 || !evidence.has(item),
    )
  ) {
    throw new SupervisorRuntimeError(
      "synthesis_invalid",
      "Jarvis synthesis is not bound to the supplied receipts",
    );
  }
  return output;
}

export async function runJarvisRecovery(
  input: RecoveryInput,
  options: { model: LanguageModelV2; abortSignal: AbortSignal },
): Promise<RecoveryOutput> {
  if (
    input.candidates.length < 1 ||
    input.candidates.length > MAX_RECOVERY_BATCH
  ) {
    throw new SupervisorRuntimeError(
      "recovery_invalid",
      "Recovery model input is outside the bounded candidate count",
    );
  }
  const promptJson = canonicalJson({
    protocolVersion: 1,
    missionId: input.missionId,
    goal: input.goal,
    missionAcceptanceCriteria: input.acceptanceCriteria,
    candidates: input.candidates,
  });
  if (utf8Bytes(promptJson) > MAX_RECOVERY_PROMPT_BYTES) {
    throw new SupervisorRuntimeError(
      "recovery_input_too_large",
      "Recovery model input is too large",
    );
  }
  const jarvis = new Agent({
    id: "jarvis-mission-supervisor-recovery",
    name: TEAM_BY_SLUG.jarvis.name,
    description: TEAM_BY_SLUG.jarvis.description,
    instructions: `${TEAM_BY_SLUG.jarvis.instructions}

Revise only the supplied failed recovery candidates. You have no tools.
Return exactly one revision for every candidateId and preserve its required mode.
Repair the root cause instead of repeating an unchanged task. Never invent or alter job ids, receipt digests, repositories, source authority, read-only scope, approvals, or recovery lineage.
Do not lower the supplied model tier, risk, or acceptance criteria. You may strengthen them.
Use input_revision only when that candidate includes exact targetedInput; otherwise never claim that Daniel supplied an answer.`,
    model: options.model,
  });
  const generated = await jarvis.generate(promptJson, {
    abortSignal: options.abortSignal,
    structuredOutput: { schema: recoveryOutputSchema },
  });
  if (generated.error) throw generated.error;
  return parseWithCode(
    recoveryOutputSchema,
    generated.object,
    "recovery_invalid",
    "Jarvis recovery output is invalid",
  );
}

export function planningTickId(
  payload: MissionSupervisorTickPayload,
  snapshotDigest: string,
): string {
  return [
    "tick",
    payload.missionId,
    payload.expectedEpoch,
    payload.expectedDecisionSequence,
    snapshotDigest.slice(0, 16),
  ].join(":");
}

