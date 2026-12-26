import { query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { readJobSchedulingAuthority } from "../controlPlane";
import { sha256Hex, type ProjectSourceAdmission } from "../../src/lib/source-admission";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import type { RecoveryLedger } from "./release-failure-v1.impl";
import { canonicalJson } from "./safe-key.impl";

export function exactQualityFailureCount(
  predecessorJobId: Id<"jobs">,
  currentTerminal: NonNullable<
    Awaited<ReturnType<typeof exactTerminalWorkReceipt>>
  >,
  ledger: RecoveryLedger,
): number {
  let jobKey = String(predecessorJobId);
  let terminal: Awaited<ReturnType<typeof exactTerminalWorkReceipt>> =
    currentTerminal;
  let failures = 0;
  const visited = new Set<string>();
  while (terminal && !visited.has(jobKey)) {
    visited.add(jobKey);
    if (
      terminal.receipt.terminalCode === "verification_exhausted"
      && terminal.receipt.recoveryDisposition === "remediable"
    ) {
      failures += 1;
    }
    const incoming = ledger.incoming.get(jobKey);
    if (!incoming) break;
    jobKey = String(incoming.predecessorJobId);
    terminal = ledger.terminalReceipts.get(jobKey) ?? null;
  }
  return failures;
}

function supersessionDigestPayload(
  row: Omit<
    Doc<"missionSupervisorSupersessions">,
    "_id" | "_creationTime" | "createdAt" | "supersessionDigest"
  >,
) {
  return {
    protocolVersion: row.protocolVersion,
    supersessionKey: row.supersessionKey,
    missionId: String(row.missionId),
    decisionKey: row.decisionKey,
    decisionOrdinal: row.decisionOrdinal,
    mode: row.mode,
    rootJobId: String(row.rootJobId),
    generation: row.generation,
    autonomousRecoveryCount: row.autonomousRecoveryCount,
    predecessorJobId: String(row.predecessorJobId),
    predecessorAttempt: row.predecessorAttempt,
    predecessorReceiptId: String(row.predecessorReceiptId),
    predecessorReceiptDigest: row.predecessorReceiptDigest,
    successorJobId: String(row.successorJobId),
    successorSchedulingBindingDigest: row.successorSchedulingBindingDigest,
    successorWorkOrderRevisionId: String(row.successorWorkOrderRevisionId),
    successorWorkOrderRevisionDigest: row.successorWorkOrderRevisionDigest,
    successorCanonicalProjectId: row.successorCanonicalProjectId,
    successorRepository: row.successorRepository ?? null,
    successorSourceAdmissionDigest: row.successorSourceAdmissionDigest,
    observedInputRevision: row.observedInputRevision,
    inputControlReceiptId: row.inputControlReceiptId
      ? String(row.inputControlReceiptId)
      : null,
    inputControlRequestDigest: row.inputControlRequestDigest ?? null,
    inputControlDigest: row.inputControlDigest ?? null,
  };
}

export async function supersessionDigest(
  row: Parameters<typeof supersessionDigestPayload>[0],
): Promise<string> {
  return await sha256Hex(canonicalJson(supersessionDigestPayload(row)));
}

export function sourceAdmissionMatchesAuthority(
  admission: ProjectSourceAdmission,
  authority: NonNullable<Awaited<ReturnType<typeof readJobSchedulingAuthority>>>,
): boolean {
  const binding = authority.binding;
  return admission.canonicalProjectId === binding.canonicalProjectId
    && admission.repository === binding.projectRepository
    && admission.sourceProvider === binding.sourceProvider
    && admission.sourceBranch === binding.sourceBranch
    && admission.sourceRef === binding.sourceRef
    && admission.sourceHeadSha === binding.sourceHeadSha
    && admission.sourceObservedAt === binding.sourceObservedAt
    && admission.sourceAdmissionDigest === binding.sourceAdmissionDigest;
}

export async function exactAppliedInputControl(
  ctx: Pick<MutationCtx, "db">,
  missionId: Id<"missions">,
  predecessorJobId: Id<"jobs">,
  observedInputRevision: number,
  missionInput: unknown,
): Promise<Doc<"missionSupervisorControls"> | null> {
  if (typeof missionInput !== "string" || !missionInput.trim()) return null;
  const inputDigest = await sha256Hex(missionInput);
  const controls = await ctx.db
    .query("missionSupervisorControls")
    .withIndex("by_mission_created", (q) => q.eq("missionId", missionId))
    .order("desc")
    .take(8);
  const exact = controls.filter((control) =>
    control.protocolVersion === 1
    && control.action === "provide_input"
    && control.applied
    && !control.noop
    && control.scope
      === `terminal_leaf_recovery_input:${String(predecessorJobId)}`
    && control.expectedInputRevision + 1 === observedInputRevision
    && control.resultState === "ready"
    && control.resultInputRevision === observedInputRevision
    && control.inputDigest === inputDigest
  );
  return exact.length === 1 ? exact[0] : null;
}

