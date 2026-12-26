import { randomBytes } from "node:crypto";
import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import type { MissionSupervisorTickPayload } from "../../lib/mission-supervisor-dispatch";
import { MAX_RECOVERY_BATCH, SupervisorRuntimeError, boundedString, canonicalJson, claimSuccessSchema, digest, parseWithCode, sha256Hex, utf8Bytes } from "./max-jobs";
import type { AuthoritativeSnapshot, ExactTerminalJob, ReceiptReadyJob, RequestPayload, SnapshotJob, SnapshotSupersession, SupervisorLeaseFence } from "./max-jobs";
import { MAX_REQUEST_BYTES, MAX_SNAPSHOT_BYTES, requestPayloadSchema } from "./mission-supervisor-queue";
import { authoritativeSnapshotSchema } from "./snapshot-job-schema";
import { exactTerminalReceipt } from "./validated-recovery-lineage";

export const recoveryRevisionSchema = z.object({
  candidateId: digest,
  mode: z.enum(["remediate", "input_revision"]),
  task: boundedString(4_000).min(12),
  label: boundedString(80).min(3),
  model: z.enum(["luna", "terra", "sol"]),
  agentId: z.enum(["paul", "atlas", "iris", "maya", "sentry"]),
  risk: z.enum(["low", "medium", "high", "consequential"]),
  acceptanceCriteria: z.array(boundedString(500).min(1)).min(1).max(8),
}).strict();

export const recoveryOutputSchema = z.object({
  revisions: z.array(recoveryRevisionSchema).min(1).max(MAX_RECOVERY_BATCH),
  rationale: boundedString(2_000).min(12),
}).strict();

export function canonicalSupervisorDigest(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

function parseRequestPayload(snapshot: AuthoritativeSnapshot): RequestPayload {
  const json = snapshot.supervisor.requestPayloadJson;
  if (
    utf8Bytes(json) > MAX_REQUEST_BYTES ||
    sha256Hex(json) !== snapshot.supervisor.requestDigest
  ) {
    throw new SupervisorRuntimeError(
      "invalid_snapshot",
      "Supervisor request digest does not match",
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new SupervisorRuntimeError(
      "invalid_snapshot",
      "Supervisor request payload is not valid JSON",
    );
  }
  const request = parseWithCode(
    requestPayloadSchema,
    value,
    "invalid_snapshot",
    "Supervisor request payload is invalid",
  );
  if (
    request.goal !== snapshot.mission.goal ||
    request.originThreadId !== snapshot.mission.originThreadId ||
    request.priority !== snapshot.mission.priority ||
    request.risk !== snapshot.mission.risk ||
    canonicalJson(request.acceptanceCriteria) !==
      canonicalJson(snapshot.mission.acceptanceCriteria) ||
    canonicalJson(request.projectAdmissions) !==
      canonicalJson(snapshot.mission.projectAdmissions)
  ) {
    throw new SupervisorRuntimeError(
      "invalid_snapshot",
      "Supervisor request does not bind the mission",
    );
  }
  if (
    snapshot.mission.acceptanceCriteriaDigest !==
      canonicalSupervisorDigest(snapshot.mission.acceptanceCriteria) ||
    snapshot.jobs.some(
      (job) =>
        job.acceptanceCriteriaDigest !==
          canonicalSupervisorDigest(job.acceptanceCriteria) ||
        job.dependsOnDigest !== canonicalSupervisorDigest(job.dependsOn),
    )
  ) {
    throw new SupervisorRuntimeError(
      "invalid_snapshot",
      "Supervisor snapshot contains an inconsistent bounded digest",
    );
  }
  return request;
}

export function parseAuthoritativeSnapshot(
  claim: z.infer<typeof claimSuccessSchema>,
  payload: MissionSupervisorTickPayload,
): { snapshot: AuthoritativeSnapshot; request: RequestPayload } {
  const encoded = canonicalJson(claim.snapshot);
  if (
    utf8Bytes(encoded) > MAX_SNAPSHOT_BYTES ||
    sha256Hex(encoded) !== claim.snapshotDigest
  ) {
    throw new SupervisorRuntimeError(
      "invalid_snapshot",
      "Authoritative snapshot digest does not match",
    );
  }
  const snapshot = parseWithCode(
    authoritativeSnapshotSchema,
    claim.snapshot,
    "invalid_snapshot",
    "Authoritative snapshot is invalid",
  );
  if (
    snapshot.mission.missionId !== payload.missionId ||
    claim.missionId !== payload.missionId ||
    snapshot.supervisor.epoch !== claim.epoch ||
    snapshot.supervisor.nextDecisionSequence !== claim.nextDecisionSequence ||
    snapshot.supervisor.inputRevision !== claim.inputRevision ||
    claim.epoch !== payload.expectedEpoch ||
    claim.nextDecisionSequence !== payload.expectedDecisionSequence ||
    claim.inputRevision !== payload.expectedInputRevision ||
    snapshot.supervisor.totalJobs !== snapshot.jobs.length
  ) {
    throw new SupervisorRuntimeError(
      "invalid_snapshot",
      "Authoritative snapshot fences do not match",
    );
  }
  return { snapshot, request: parseRequestPayload(snapshot) };
}

export function missionSupervisorLeaseOwner(runId: string): string {
  const run = runId.trim();
  if (!run || run.length > 500) {
    throw new SupervisorRuntimeError(
      "invalid_run_context",
      "Trigger run identity is invalid",
    );
  }
  const readable = run.replace(/[^A-Za-z0-9._/-]/g, "-").slice(0, 120);
  return `trigger:${readable}:${sha256Hex(run).slice(0, 16)}`;
}

export function freshLeaseToken(): string {
  return randomBytes(32).toString("base64url");
}

export function exactFence(
  payload: MissionSupervisorTickPayload,
  claim: z.infer<typeof claimSuccessSchema>,
  leaseOwner: string,
  leaseToken: string,
): SupervisorLeaseFence {
  return {
    missionId: payload.missionId,
    leaseOwner,
    leaseToken,
    leaseVersion: claim.leaseVersion,
    expectedEpoch: claim.epoch,
    expectedDecisionSequence: claim.nextDecisionSequence,
    expectedInputRevision: claim.inputRevision,
  };
}

export function invalidLineage(message: string): never {
  throw new SupervisorRuntimeError("invalid_recovery_lineage", message);
}

export function receiptReady(job: SnapshotJob): job is ReceiptReadyJob {
  return exactTerminalReceipt(job) && job.status === "done";
}

export function recoveryModeAllowed(
  edge: SnapshotSupersession,
  predecessor: ExactTerminalJob,
): boolean {
  const disposition = predecessor.receipt.recoveryDisposition;
  if (edge.mode === "retry") return disposition === "retryable";
  if (edge.mode === "remediate") {
    return disposition === "retryable" || disposition === "remediable";
  }
  return [
    "retryable",
    "remediable",
    "needs_input",
    "operator_stop",
  ].includes(disposition)
    && edge.observedInputRevision > predecessor.receipt.observedInputRevision;
}

