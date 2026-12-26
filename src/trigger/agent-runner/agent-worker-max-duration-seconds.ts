import { task } from "@trigger.dev/sdk/v3";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { routeWork } from "../../mastra/routing";
import { codexReviewExecPrefix } from "../model-policy";
import type { BackgroundExecutionProfile } from "../../lib/background-execution-profile";
import { redactSensitiveText } from "../../lib/secret-redaction";
import { wakeAgentFleet } from "../../lib/agent-fleet-dispatch";
import { dispatchMissionSupervisorWakeTicket, missionSupervisorDispatchEnabled } from "../../lib/mission-supervisor-dispatch-runtime";
import type { NovitaPatchProposerResult, NovitaProposalSourceFile } from "../novita-qwen-patch-proposer";
import { canonicalNovitaPatchProposalOutcome, canonicalNovitaPatchProposalRequest, canonicalNovitaPatchProposalReservation, novitaPatchProposalFailureClass, type NovitaPatchProposalOutcome } from "../../lib/novita-patch-proposal-receipt";
import type { GitReviewBinding, GitReviewEnvelope } from "../git-review-receipt";
import { CloudWorkspaceError, sha256Bytes, type HistoricalCloudWorkspaceProviderName } from "../cloud-workspace";
import { BoundedProcessError, runBoundedProcess } from "../agent-process-bounds";
import { AGENT_CHILD_LIMITS, convexQuery, kib } from "./convex-url";

// A worker performs one bounded Codex segment and then checkpoints. Keep the
// Trigger envelope finite as a last-resort watchdog, but stop two minutes
// earlier so the running segment can checkpoint and release its cloud
// workspace rather than being killed with a live lease.
export const AGENT_WORKER_MAX_DURATION_SECONDS = 30 * 60;

export const AGENT_WORKER_CHECKPOINT_MARGIN_MS = 2 * 60_000;

export const AGENT_WORKER_SOFT_DEADLINE_MS =
  AGENT_WORKER_MAX_DURATION_SECONDS * 1_000 - AGENT_WORKER_CHECKPOINT_MARGIN_MS;

// Provider teardown can spend up to its control deadline. Keep this small and
// concurrent so a provider outage cannot consume the fleet supervisor window.
export const CLOUD_WORKSPACE_CLEANUP_BATCH_SIZE = 2;

export const CLOUD_WORKSPACE_CLEANUP_TIMEOUT_MS = 20_000;

export async function awaitCloudWorkspaceCleanup<T>(
  operation: Promise<T>,
  provider: HistoricalCloudWorkspaceProviderName,
  timeoutMs = CLOUD_WORKSPACE_CLEANUP_TIMEOUT_MS,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timeout = setTimeout(() => {
        reject(new CloudWorkspaceError(
          provider,
          "timeout",
          `Cloud workspace cleanup exceeded ${timeoutMs}ms`,
        ));
      }, timeoutMs);
      operation.then(resolve, reject);
    });
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

async function plainPrompt(bin: string, env: NodeJS.ProcessEnv, prompt: string, tier: string, timeoutMs: number): Promise<string> {
  const result = await runBoundedProcess({
    command: bin,
    args: [...codexReviewExecPrefix(tier), "-"],
    env,
    input: prompt,
    maxInputBytes: 64 * kib,
    timeoutMs,
    stdout: AGENT_CHILD_LIMITS.plainStdout,
    stderr: AGENT_CHILD_LIMITS.plainStderr,
  });
  if (result.code !== 0) throw new BoundedProcessError("process_exit");
  return redactSensitiveText(result.stdout.toString("utf8"), env);
}

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const normalizeCompletion = (result: string, verificationNote: string) => ({
  result: String(result).slice(0, 4_000),
  verificationNote: String(verificationNote).slice(0, 1_000),
});

export const completionEvidence = (result: string, verificationNote: string, gitReview?: { envelope: GitReviewEnvelope; binding: GitReviewBinding }) => {
  const normalized = normalizeCompletion(result, verificationNote);
  // This recomputes SHA-256 from the exact post-truncation strings sent to
  // Convex. A caller cannot reuse a digest computed for a longer/tampered body.
  return {
  resultDigest: sha256(normalized.result),
  evidenceDigest: sha256(normalized.verificationNote),
  // These values are controller-created; Convex validates their exact
  // cryptographic form before making an immutable completion receipt.
  reviewReceiptSignature: gitReview?.envelope.signature,
  reviewReceiptKeyId: gitReview?.envelope.keyId,
  reviewDiffSha256: gitReview?.envelope.receipt.diffSha256,
  reviewReceiptJson: gitReview ? JSON.stringify(gitReview.envelope.receipt) : undefined,
  };
};

export interface AgentWorkerCompletionHandoffDependencies {
  query(path: string, args: unknown): Promise<unknown>;
  dispatchWakeTicket(value: unknown): Promise<{ dispatched: boolean }>;
  wakeFleet(reason: string): Promise<boolean>;
}

/**
 * Wake the exact supervised mission that owns a completed worker, then retain
 * the generic fleet wake as a fail-soft fallback. Dormant and rollback releases
 * skip the supervisor Convex query entirely. The query returns only public
 * scheduler fences; worker and Trigger capabilities never enter the ticket or
 * this result.
 */
export async function handoffCompletedAgentWorker(
  jobId: string,
  dependencies: AgentWorkerCompletionHandoffDependencies = {
    query: convexQuery,
    dispatchWakeTicket: dispatchMissionSupervisorWakeTicket,
    wakeFleet: wakeAgentFleet,
  },
): Promise<{ supervisorContinued: boolean; continued: boolean }> {
  let supervisorContinued = false;
  if (missionSupervisorDispatchEnabled()) {
    try {
      const ticket = await dependencies.query(
        "missionSupervisorHandoff:completionWakeTicketV1",
        { jobId },
      );
      if (ticket !== null) {
        supervisorContinued = (
          await dependencies.dispatchWakeTicket(ticket)
        ).dispatched;
      }
    } catch {
      // The periodic supervisor sweep and generic fleet wake remain authoritative
      // liveness fallbacks for query, network, or ambiguous Trigger failures.
    }
  }
  const continued = await dependencies
    .wakeFleet(`worker-complete:${jobId}`)
    .catch(() => false);
  return { supervisorContinued, continued };
}

// Weaves land wherever Daniel is actually chatting.
export async function chatThread(): Promise<string> {
  const t = await convexQuery("ui:getActiveThread", {});
  return typeof t === "string" && t ? t : "main";
}

// Sub-agent model routing uses the same Codex subscription tiers as the
// conversational supervisor.
export function pickAgentModel(task: string): string {
  return routeWork(task).model;
}

export function novitaSourceFilesForTask(
  repoDir: string,
  task: string,
  maxInputBytes: number,
): readonly NovitaProposalSourceFile[] {
  const taskText = String(task ?? "");
  // Never send a user instruction or checked-in source that contains a known
  // credential pattern or a value from this controller environment. Skipping
  // the optional draft is safer than redacting code the proposal might edit.
  if (redactSensitiveText(taskText, process.env) !== taskText) return Object.freeze([]);
  const candidate = /(?:^|[\s`'"(])((?:src|app|convex|scripts)\/[A-Za-z0-9_./-]+\.(?:[cm]?[jt]sx?))(?=$|[\s`'"),.:;])/g;
  const paths = new Set<string>();
  for (const match of taskText.matchAll(candidate)) {
    const path = match[1];
    if (!path.includes("..")) paths.add(path);
    if (paths.size === 3) break;
  }
  let bytes = 0;
  const files: NovitaProposalSourceFile[] = [];
  let root: string;
  try { root = realpathSync(repoDir); } catch { return Object.freeze(files); }
  for (const path of paths) {
    const fullPath = join(repoDir, path);
    if (!existsSync(fullPath)) continue;
    try {
      const stat = lstatSync(fullPath);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const resolved = realpathSync(fullPath);
      if (!resolved.startsWith(`${root}/`)) continue;
      const content = readFileSync(fullPath, "utf8");
      const next = Buffer.byteLength(path, "utf8") + Buffer.byteLength(content, "utf8") + 32;
      if (content.includes("\0") || redactSensitiveText(content, process.env) !== content || bytes + next > maxInputBytes) continue;
      bytes += next;
      files.push(Object.freeze({ path, content }));
    } catch {
      // A proposal is optional. Codex retains the verified delivery path.
    }
  }
  return Object.freeze(files);
}

type NovitaPatchProposalReservation = Readonly<{
  receiptId: string;
  policyTaskDigest: string;
  requestDigest: string;
  reservationDigest: string;
  sourceFileCount: number;
  inputBytes: number;
}>;

export function novitaPatchProposalReservation(
  workOrderRevisionId: string,
  workOrderRevisionDigest: string,
  task: string,
  files: readonly NovitaProposalSourceFile[],
  attestation: Extract<BackgroundExecutionProfile, { version: 2 }>["novitaPatchProposer"],
): NovitaPatchProposalReservation | null {
  const sourceFileCount = files.length;
  const inputBytes = Buffer.byteLength(task, "utf8") + files.reduce(
    (total, file) => total + Buffer.byteLength(file.path, "utf8") + Buffer.byteLength(file.content, "utf8") + 32,
    0,
  );
  if (!task || sourceFileCount < 1 || sourceFileCount > 3 || inputBytes > attestation.requestLimits.maxInputBytes) return null;
  const policyTaskDigest = sha256Bytes(task);
  const requestDigest = sha256Bytes(canonicalNovitaPatchProposalRequest({
    attestation,
    policyTaskDigest,
    sourceFiles: files.map((file) => ({ path: file.path, contentDigest: sha256Bytes(file.content) })),
  }));
  const reservationDigest = sha256Bytes(canonicalNovitaPatchProposalReservation({
    workOrderRevisionDigest,
    attestation,
    policyTaskDigest,
    requestDigest,
    sourceFileCount,
    inputBytes,
  }));
  return Object.freeze({
    receiptId: sha256Bytes([
      "jarvis-novita-patch-proposal-receipt-v1",
      workOrderRevisionId,
      reservationDigest,
    ].join(":")),
    policyTaskDigest,
    requestDigest,
    reservationDigest,
    sourceFileCount,
    inputBytes,
  });
}

export function novitaPatchProposalOutcome(result: NovitaPatchProposerResult, reservationDigest: string): Readonly<{
  outcome: NovitaPatchProposalOutcome;
  outputBytes: number;
  failureClass?: ReturnType<typeof novitaPatchProposalFailureClass>;
  outcomeDigest: string;
}> {
  const outcome: NovitaPatchProposalOutcome = result.status === "proposed"
    ? result.proposal.kind === "no_change" ? "no_change" : "proposed"
    : result.status;
  const outputBytes = result.status === "proposed"
    ? Buffer.byteLength(JSON.stringify(result.proposal), "utf8")
    : 0;
  const failureClass = result.status === "proposed"
    ? undefined
    : novitaPatchProposalFailureClass(outcome, result.reason);
  return Object.freeze({
    outcome,
    outputBytes,
    failureClass,
    outcomeDigest: sha256Bytes(canonicalNovitaPatchProposalOutcome({
      reservationDigest,
      outcome,
      failureClass,
      outputBytes,
    })),
  });
}

// The weave: a short spoken report that CONTAINS the answer — Daniel complained
// that "it's done, sir" told him nothing after he sent an agent off to research.
export async function weaveLine(bin: string, env: NodeJS.ProcessEnv, task: string, result: string): Promise<string> {
  const prompt =
    "You are JARVIS, Daniel's British AI companion. A background agent you dispatched just finished. " +
    "Report back like a colleague leaning over: 1-3 short spoken sentences (max 60 words) that DELIVER THE ACTUAL " +
    "ANSWER — the concrete findings, numbers, names or recommendation — not just that the work happened. " +
    "End by mentioning the full detail is on his screen. No markdown, no emoji, no preamble. " +
    "If it failed, say what failed honestly in one sentence.\n\n" +
    `The task was: ${task.slice(0, 300)}\nThe result:\n${result.slice(0, 3500)}`;
  const out = await plainPrompt(bin, env, prompt, "luna", 60_000);
  const line = out.trim().replace(/\s+/g, " ").replace(/[*#`_]/g, "");
  return line.length > 4 && line.length < 400 ? line : "";
}

