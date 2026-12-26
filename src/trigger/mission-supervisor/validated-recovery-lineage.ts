import { z } from "zod";
import type { ExactTerminalJob, RecoveryLineageNode, RecoveryMode, SnapshotJob, SnapshotSupersession } from "./max-jobs";
import { expectedReceiptStatus, terminalDispositionMatches } from "./expected-receipt-status";
import { invalidLineage } from "./canonical-supervisor-digest";

export type ValidatedRecoveryLineage = {
  leaves: SnapshotJob[];
  nodes: Map<string, RecoveryLineageNode>;
  incoming: Map<string, SnapshotSupersession>;
  outgoing: Map<string, SnapshotSupersession>;
};

export function exactTerminalReceipt(job: SnapshotJob): job is ExactTerminalJob {
  const receipt = job.receipt;
  const receiptStatus = expectedReceiptStatus(job.status);
  if (
    !receiptStatus ||
    !receipt ||
    receipt.protocolVersion !== 2 ||
    !receipt.receiptDigest ||
    !receipt.terminalCode ||
    receipt.recoveryDisposition === null ||
    receipt.observedInputRevision === null ||
    !job.authorityDigest ||
    !job.schedulingBindingDigest ||
    job.workOrderRevision === null ||
    !job.workOrderRevisionDigest ||
    !receipt.authorityDigest ||
    !receipt.schedulingBindingDigest ||
    !receipt.workOrderRevisionId ||
    receipt.workOrderRevision === null ||
    !receipt.workOrderRevisionDigest ||
    !receipt.canonicalProjectId ||
    !receipt.resultDigest ||
    !receipt.evidenceDigest
  ) {
    return false;
  }
  return receipt.jobId === job.jobId
    && receipt.attempt === job.attempt
    && receipt.status === receiptStatus
    && terminalDispositionMatches(job, receipt)
    && receipt.authorityDigest === job.authorityDigest
    && receipt.schedulingBindingDigest === job.schedulingBindingDigest
    && receipt.workOrderRevision === job.workOrderRevision
    && receipt.workOrderRevisionDigest === job.workOrderRevisionDigest
    && receipt.repository === job.repo
    && (job.resultDigest === null || receipt.resultDigest === job.resultDigest)
    && (job.evidenceDigest === null || receipt.evidenceDigest === job.evidenceDigest)
    && receipt.artifacts.length > 0
    && (job.status !== "done"
      || (
        job.verificationVerdict === "pass"
        && Boolean(job.result)
        && Boolean(job.completedAt)
        && Boolean(job.resultDigest)
        && Boolean(job.evidenceDigest)
        && receipt.acceptanceEvidence.length > 0
        && (job.repo === null
          ? receipt.reviewReceiptDigest === job.reviewReceiptDigest
          : Boolean(
              job.reviewReceiptDigest
              && receipt.reviewReceiptDigest === job.reviewReceiptDigest
            ))
      ));
}

export function lineageNode(
  lineage: ValidatedRecoveryLineage,
  job: SnapshotJob,
): RecoveryLineageNode {
  const node = lineage.nodes.get(job.jobId);
  if (!node) invalidLineage("Recovery leaf is missing a derived lineage node");
  return node;
}

export const recoveryAuthoritySchema = z.object({
  model: z.enum(["luna", "terra", "sol"]),
  agentId: z.enum(["paul", "atlas", "iris", "maya", "sentry"]),
  risk: z.enum(["low", "medium", "high", "consequential"]),
}).strict();

export type ModelRecoveryTarget = {
  job: ExactTerminalJob;
  node: RecoveryLineageNode;
  mode: RecoveryMode;
  authority: z.infer<typeof recoveryAuthoritySchema>;
  targetedInput: string | null;
};

