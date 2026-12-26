import { z } from "zod";
import { workReceiptSchema } from "./max-jobs";
import type { SnapshotJob } from "./max-jobs";

export function expectedReceiptStatus(status: SnapshotJob["status"]): string | null {
  if (status === "done") return "succeeded";
  if (status === "error") return "failed";
  if (status === "needs_input") return "needs_input";
  if (status === "cancelled") return "cancelled";
  return null;
}

export function terminalDispositionMatches(
  job: SnapshotJob,
  receipt: z.infer<typeof workReceiptSchema>,
): boolean {
  if (job.status === "done") {
    return receipt.verification === "pass"
      && receipt.recoveryDisposition === "none";
  }
  if (job.status === "error") {
    return ["retryable", "remediable", "operator_stop"].includes(
      String(receipt.recoveryDisposition),
    );
  }
  if (job.status === "needs_input") {
    return receipt.verification === "needs_input"
      && receipt.recoveryDisposition === "needs_input";
  }
  if (job.status === "cancelled") {
    return receipt.recoveryDisposition === "operator_stop";
  }
  return false;
}

