import { query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { readAttemptExecutionAuthority } from "../controlPlane";
import { sha256Hex } from "../../src/lib/source-admission";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { terminalWorkReceiptDigest } from "../workReceiptAuthority";
import { MISSION_SUPERVISOR_MAX_JOBS, SYNTHESIS_SUMMARY_MAX_BYTES } from "./mission-supervisor-lease-ms.impl";
import { validateRecoveryLedger } from "./validate-recovery-ledger.impl";
import { truncateUtf8, utf8Bytes } from "./safe-key.impl";

type SynthesisGate =
  | { ok: true; evidence: string[]; leafCount: number }
  | { ok: false; reason: string; jobId?: Id<"jobs"> };

export async function synthesisEvidence(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  jobs: Doc<"jobs">[],
): Promise<SynthesisGate> {
  if (jobs.length === 0) {
    return { ok: false, reason: "synthesis_requires_jobs" };
  }
  const supersessions = await ctx.db
    .query("missionSupervisorSupersessions")
    .withIndex("by_mission_created", (q) => q.eq("missionId", missionId))
    .take(MISSION_SUPERVISOR_MAX_JOBS + 1);
  if (supersessions.length > MISSION_SUPERVISOR_MAX_JOBS - 1) {
    return { ok: false, reason: "recovery_lineage_too_large" };
  }
  const recovery = await validateRecoveryLedger(
    ctx,
    missionId,
    jobs,
    supersessions,
  );
  if (!recovery.ok) return recovery;
  const evidence: string[] = [];
  const leaves = [...recovery.ledger.leaves].sort((left, right) =>
    String(left._id).localeCompare(String(right._id))
  );
  for (const job of leaves) {
    const attempt = Number(job.attempt ?? 1);
    if (
      job.status !== "done"
      || job.verificationVerdict !== "pass"
      || !Number.isSafeInteger(attempt)
      || attempt < 1
      || !Number.isSafeInteger(job.supervisorEpoch)
      || typeof job.supervisorDecisionKey !== "string"
      || !Number.isSafeInteger(job.supervisorJobOrdinal)
    ) {
      return {
        ok: false,
        reason: "synthesis_job_not_verified",
        jobId: job._id,
      };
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
    if (!authority || receipts.length !== 1) {
      return {
        ok: false,
        reason: "synthesis_receipt_missing_or_ambiguous",
        jobId: job._id,
      };
    }
    const receipt = receipts[0];
    const resultDigest = await sha256Hex(String(job.result ?? ""));
    const evidenceDigest = await sha256Hex(String(job.verificationNote ?? ""));
    if (
      receipt.status !== "succeeded"
      || receipt.verification !== "pass"
      || receipt.authorityDigest !== authority.authorityDigest
      || receipt.schedulingBindingDigest !== authority.schedulingBindingDigest
      || receipt.workOrderRevisionId !== authority.workOrderRevisionId
      || receipt.workOrderRevision !== authority.workOrderRevision
      || receipt.workOrderRevisionDigest !== authority.workOrderRevisionDigest
      || receipt.canonicalProjectId !== authority.canonicalProjectId
      || receipt.repository !== authority.repository
      || receipt.resultDigest !== resultDigest
      || receipt.evidenceDigest !== evidenceDigest
      || receipt.acceptanceEvidence.length < 1
      || receipt.protocolVersion !== 2
      || typeof receipt.receiptDigest !== "string"
      || receipt.receiptDigest !== await terminalWorkReceiptDigest(receipt)
    ) {
      return {
        ok: false,
        reason: "synthesis_receipt_binding_mismatch",
        jobId: job._id,
      };
    }
    const label = truncateUtf8(job.label ?? job.task, 80);
    const accepted = truncateUtf8(
      redactSensitiveText(receipt.acceptanceEvidence[0]),
      300,
    );
    evidence.push(
      truncateUtf8(
        `${label} · receipt ${resultDigest.slice(0, 16)} · ${accepted}`,
        500,
      ),
    );
  }
  const recoveries = [...supersessions].sort((left, right) =>
    String(left.rootJobId).localeCompare(String(right.rootJobId))
    || left.generation - right.generation
  );
  for (const edge of recoveries) {
    const predecessor = jobs.find((job) =>
      String(job._id) === String(edge.predecessorJobId)
    );
    const successor = jobs.find((job) =>
      String(job._id) === String(edge.successorJobId)
    );
    if (!predecessor || !successor) {
      return { ok: false, reason: "recovery_lineage_binding_invalid" };
    }
    evidence.push(truncateUtf8(
      `${truncateUtf8(predecessor.label ?? predecessor.task, 70)} · `
        + `${edge.mode} recovery g${edge.generation} · terminal `
        + `${edge.predecessorReceiptDigest.slice(0, 16)} · successor `
        + `${String(successor._id).slice(-12)}`,
      500,
    ));
  }
  return { ok: true, evidence, leafCount: leaves.length };
}

export function boundedSynthesisSummary(summary: string, evidence: readonly string[]) {
  if (evidence.length === 0) {
    return truncateUtf8(summary, SYNTHESIS_SUMMARY_MAX_BYTES);
  }
  const header = "\n\nVerified evidence:\n";
  const evidenceBudget = 3_000;
  const itemBudget = Math.max(
    40,
    Math.floor(
      (evidenceBudget - utf8Bytes(header) - evidence.length * 3)
        / evidence.length,
    ),
  );
  const evidenceBlock = `${header}${evidence
    .map((item) => `- ${truncateUtf8(item, itemBudget)}`)
    .join("\n")}`;
  const summaryBudget = Math.max(
    0,
    SYNTHESIS_SUMMARY_MAX_BYTES - utf8Bytes(evidenceBlock),
  );
  return `${truncateUtf8(summary, summaryBudget)}${evidenceBlock}`;
}

