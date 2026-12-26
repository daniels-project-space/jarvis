import { join } from "node:path";
import { codexModelFor, codexReviewExecPrefix, normalizeReasoningEffort } from "../model-policy";
import { canonicalizeRepository } from "../../lib/workflow-contract";
import type { GoalPlan } from "../../lib/goal-mode";
import { redactSensitiveText } from "../../lib/secret-redaction";
import { commandEvidenceFromCodexEvent, type GitCommandEvidence } from "../git-review-receipt";
import type { TriggerAgentDispatchPhase, TriggerAgentMachinePreset, TriggerAgentMachineReason } from "../../lib/trigger-machine";
import { BoundedProcessError, runBoundedProcess } from "../agent-process-bounds";
import { BoundedAgentRunnerDecoder, type AgentRunnerEvent } from "../agent-runner-protocol";
import { isJsonRecord } from "../../lib/bounded-json";
import { evidenceProjectSourceAdmission, observeGitHubProjectSource, type ProjectSourceAdmission } from "../../lib/source-admission";
import { AGENT_CHILD_LIMITS, kib } from "./convex-url";

export async function runAgent(
  bin: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  prompt: string,
  model: string,
  onProgress?: (s: string, log?: string, stage?: string, percent?: number) => void,
  _mcpConfig?: string | null,
  executionState?: () => Promise<string>,
  timeoutMs = 900_000,
  reasoningEffort?: unknown,
): Promise<{
  text: string;
  timedOut: boolean;
  stopped: "paused" | "cancelled" | "stalled" | "steered" | null;
  checkpointLog: string;
  commands: GitCommandEvidence[];
}> {
  // Mission synthesis is controller reasoning, not repository execution. Its
  // model process has no tools, hooks, or child agents; the bounded protocol
  // below keeps its access snapshot inside the trusted Codex parent.
  const args = [...codexReviewExecPrefix(model, reasoningEffort), "--json", "-"];
  const codexSelection = codexModelFor(model);
  const runtimeLabel = `${codexSelection.model} · ${normalizeReasoningEffort(reasoningEffort, codexSelection.effort)}`;
  const protocol = new BoundedAgentRunnerDecoder();
  const controlAbort = new AbortController();
  let stopped: "paused" | "cancelled" | "stalled" | "steered" | null = null;
  let finalText = "";
  let latest = "starting up…";
  let stage = "starting";
  let percent = 4;
  let workUnits = 0;
  let dirty = false;
  const commands: GitCommandEvidence[] = [];
  const logLines: string[] = [];
  const pushLog = (line: string) => {
    const safe = redactSensitiveText(line, env).replace(/\0/g, "").slice(-600);
    if (!safe) return;
    logLines.push(safe);
    if (logLines.length > 120) logLines.shift();
    dirty = true;
  };
  const safeText = (value: string) => redactSensitiveText(value, env);
  const oneLine = (value: string, maximum: number) => safeText(value).trim().replace(/\s+/g, " ").slice(-maximum);
  const itemOf = (event: AgentRunnerEvent) => isJsonRecord(event.item) ? event.item : null;
  const handleEvent = (event: AgentRunnerEvent) => {
    const item = itemOf(event);
    if (event.type === "thread.started") {
      latest = `session started · ${runtimeLabel}`;
      stage = "understanding";
      percent = Math.max(percent, 8);
      pushLog(`▸ ${runtimeLabel} session started`);
    } else if (event.type === "item.started" && item?.type === "command_execution") {
      latest = `Running ${oneLine(String(item.command ?? "command"), 120)}`;
      stage = "executing";
      workUnits += 1;
      percent = Math.max(percent, Math.min(78, 14 + workUnits * 5));
      pushLog(`▸ ${latest}`);
    } else if (event.type === "item.completed" && item?.type === "command_execution") {
      const evidence = commandEvidenceFromCodexEvent(event, env);
      if (evidence) {
        commands.push(evidence);
        if (commands.length > 64) commands.shift();
        const exit = evidence.exitCode === null ? evidence.status : `exit ${evidence.exitCode}`;
        pushLog(`${evidence.exitCode === 0 ? "✓" : "!"} ${exit} · ${evidence.command.slice(0, 140)}`);
        if (evidence.output) pushLog(evidence.output.slice(-400));
      }
    } else if (event.type === "item.completed" && item?.type === "agent_message") {
      if (typeof item.text === "string") {
        finalText = safeText(item.text);
        latest = oneLine(item.text, 160);
        stage = "reviewing";
        percent = Math.max(percent, 84);
        pushLog(item.text.trim().slice(0, 400));
      }
    } else if (event.type === "assistant" && isJsonRecord(event.message) && Array.isArray(event.message.content)) {
      for (const block of event.message.content) {
        if (!isJsonRecord(block)) continue;
        if (block.type === "tool_use") {
          const input = isJsonRecord(block.input) ? block.input : {};
          const name = oneLine(String(block.name ?? "tool"), 80);
          const detail = input.command
            ? `: ${oneLine(String(input.command), 80)}`
            : input.file_path
              ? `: ${oneLine(String(input.file_path), 120)}`
              : "";
          latest = `Using ${name}${detail}`;
          stage = "executing";
          workUnits += 1;
          percent = Math.max(percent, Math.min(78, 14 + workUnits * 5));
          pushLog(`▸ ${latest}`);
        } else if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          latest = oneLine(block.text, 160);
          stage = "reasoning";
          percent = Math.max(percent, Math.min(80, 18 + workUnits * 5));
          pushLog(block.text.trim().slice(0, 400));
        }
      }
    } else if (event.type === "result" && typeof event.result === "string") {
      finalText = safeText(event.result);
      stage = "reviewing";
      percent = Math.max(percent, 88);
    } else if (event.type === "turn.failed" || event.type === "error") {
      const error = isJsonRecord(event.error) ? event.error.message : event.error;
      const message = oneLine(String(error ?? event.message ?? "agent turn failed"), 2_000);
      finalText = `error: ${message}`;
      latest = message.slice(-180);
      stage = "error";
      pushLog(`! ${message}`);
    }
  };

  let lastHeartbeat = Date.now();
  const progressTimer = onProgress
    ? setInterval(() => {
        if (dirty || Date.now() - lastHeartbeat >= 30_000) {
          dirty = false;
          lastHeartbeat = Date.now();
          try { onProgress(latest, logLines.join("\n").slice(-12_000), stage, percent); }
          catch { /* progress reporting cannot escape the bounded controller */ }
        }
      }, 1_500)
    : undefined;
  progressTimer?.unref?.();

  let controlBusy = false;
  const controlTimer = executionState
    ? setInterval(async () => {
        if (controlBusy || controlAbort.signal.aborted) return;
        controlBusy = true;
        try {
          const state = await executionState().catch(() => "unknown");
          if (state === "paused" || state === "cancelled" || state === "stalled" || state === "steered") {
            stopped = state;
            controlAbort.abort();
          }
        } finally {
          controlBusy = false;
        }
      }, 12_000)
    : undefined;
  controlTimer?.unref?.();

  try {
    const result = await runBoundedProcess({
      command: bin,
      args,
      cwd,
      env,
      input: prompt,
      maxInputBytes: 512 * kib,
      timeoutMs,
      signal: controlAbort.signal,
      stdout: AGENT_CHILD_LIMITS.agentStdout,
      stderr: AGENT_CHILD_LIMITS.agentStderr,
      onStdoutChunk: (chunk) => {
        for (const event of protocol.push(chunk)) handleEvent(event);
      },
      onStdoutEnd: () => protocol.finish(),
      onStderrChunk: (chunk) => {
        const tail = chunk.subarray(Math.max(0, chunk.byteLength - 4 * kib));
        const line = oneLine(tail.toString("utf8"), 180);
        if (line) {
          latest = line;
          pushLog(`! ${line}`);
        }
      },
    });
    if (result.code !== 0) throw new BoundedProcessError("process_exit");
    return {
      text: finalText || "(no output)",
      timedOut: false,
      stopped: null,
      checkpointLog: logLines.join("\n").slice(-12_000),
      commands,
    };
  } catch (error) {
    if (stopped && error instanceof BoundedProcessError && error.reason === "aborted") {
      return {
        text: finalText || `(agent ${stopped})`,
        timedOut: false,
        stopped,
        checkpointLog: logLines.join("\n").slice(-12_000),
        commands,
      };
    }
    throw error;
  } finally {
    if (progressTimer) clearInterval(progressTimer);
    if (controlTimer) clearInterval(controlTimer);
  }
}

// A malformed remote must never reach git. Short product names remain a
// convenience at the runner boundary, but persistence and transport use only
// the canonical owner/repo identity.
export function resolveRepo(name: string | undefined): string {
  return canonicalizeRepository(name, { allowShortName: true }) ?? "";
}

export async function goalPlanProjectAdmissions(
  plan: GoalPlan,
  primaryRepo: string | undefined,
  token: string,
  alreadyAdmitted: readonly string[] = [],
): Promise<ProjectSourceAdmission[]> {
  const existing = new Set(alreadyAdmitted);
  const repositories = new Set<string>();
  let needsEvidence = false;
  for (const stream of plan.workstreams) {
    const requested = stream.repo || (!stream.readonly ? primaryRepo || plan.primaryRepo : undefined);
    if (requested) {
      const canonical = canonicalizeRepository(requested, { allowShortName: true });
      if (canonical && !existing.has(canonical)) repositories.add(canonical);
    } else if (!existing.has("evidence")) needsEvidence = true;
  }
  const admitted = await Promise.all([...repositories].map((repository) =>
    observeGitHubProjectSource({ repository, token: token || undefined })));
  if (needsEvidence) admitted.push(await evidenceProjectSourceAdmission());
  return admitted;
}

export function workBranch(job: any): string {
  if (typeof job.workerBranch === "string" && /^jarvis\/work\/[a-z0-9._/-]+$/i.test(job.workerBranch)
    && job.branch === job.workerBranch) return job.workerBranch;
  return "";
}

export type AgentWorkerPayload = {
  jobId: string;
  dispatchId: string;
  expectedAttempt: number;
  dispatchGeneration: number;
  dispatchPhase: TriggerAgentDispatchPhase;
  dispatchReceiptDigest: string;
  dispatchPayloadDigest: string;
  authorityDigest: string;
  workOrderRevisionDigest: string;
  triggerMachinePreset: TriggerAgentMachinePreset;
  triggerMachineReason: TriggerAgentMachineReason;
  triggerObservedMachinePreset?: TriggerAgentMachinePreset;
  triggerPlatformAttempt?: number;
  reason?: string;
};

export type AgentProgress = {
  jobId: string;
  missionId?: string | null;
  agentId?: string | null;
  progress: string;
  log?: string;
  stage?: string;
  percent?: number;
};

export type AgentRunnerAuthorityPhase =
  | "source_checkout" | "provider_create" | "codex_start" | "codex_resume"
  | "novita_delegate" | "checkpoint" | "review_receipt" | "integration" | "delivery";

export type AgentRunnerEffectBoundary =
  | "subscription_acquire" | "source_checkout" | "provider_create"
  | "novita_delegate" | "codex_process" | "checkpoint_persist" | "review_receipt"
  | "integration_effect" | "delivery_effect";

