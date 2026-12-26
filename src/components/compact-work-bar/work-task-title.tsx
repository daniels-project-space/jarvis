"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRealtimeRun } from "@trigger.dev/react-hooks";
import { parseTerminalOutput, type TerminalTone } from "../../lib/terminal-output";
import type { FleetControl, FleetNode, FleetSupervisorAuthority } from "../../lib/active-work";
import { agentName } from "./agent-name";
import { mergeRealtimeWorkNode, useDocumentVisible, useRealtimeStreamRecovery, useWorkRealtimeTicket } from "./live-work-signal-node";

const TONE: Record<TerminalTone, string> = {
  neutral: "text-slate-200/90", muted: "text-slate-500", command: "text-sky-300",
  info: "text-blue-300", accent: "text-violet-300", value: "text-amber-300",
  success: "text-emerald-300", warning: "text-amber-300", error: "text-rose-300",
};

export const STATE_STYLE: Record<string, string> = {
  queued: "border-slate-500/25 bg-slate-500/10 text-slate-300",
  dependency_held: "border-slate-500/20 bg-black/20 text-slate-500",
  dispatching: "border-sky-400/30 bg-sky-400/10 text-sky-300",
  running: "border-cyan/35 bg-cyan/[0.09] text-cyan",
  reviewing: "border-violet-400/35 bg-violet-400/10 text-violet-300",
  integrating: "border-blue-400/35 bg-blue-400/10 text-blue-300",
  paused: "border-amber/35 bg-amber/[0.08] text-amber",
  done: "border-emerald-400/30 bg-emerald-400/[0.08] text-emerald-300",
  blocked: "border-rose-400/35 bg-rose-400/[0.08] text-rose-300",
  needs_input: "border-amber/50 bg-amber/[0.13] text-amber",
};

export const COMPACT_WORK_CARD_LIMIT = 2;

export const EXECUTING_WORK_STATES = new Set<FleetNode["state"]>(["dispatching", "running", "reviewing", "integrating"]);

export function workTaskTitle(label: string): string {
  const cleaned = String(label || "Jarvis task")
    .replace(/^(?:jarvis|paul|atlas|iris|maya|sentry)\s*[·:—-]\s*/i, "")
    .replace(/^planning\s*[·:—-]\s*/i, "")
    .replace(/^(?:in|for)\s+(?:daniels-project-space\/)?[a-z0-9._-]+\s*[·:—-]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "Jarvis task";
}

export function workModelLabel(model: string | null, effort: string | null): string {
  const tier = model ? `${model.charAt(0).toUpperCase()}${model.slice(1)}` : "Auto";
  return `${tier} · ${effort || "adaptive"} effort`;
}

export function workStatusLabel(node: Pick<FleetNode, "state" | "stage" | "needsDaniel" | "attentionKind" | "attentionLabel">): string {
  if (node.attentionLabel) return node.attentionLabel;
  if (node.needsDaniel) return "Your input is needed";
  if (node.attentionKind === "system") return "Waiting for secure worker";
  if (node.attentionKind === "recovery") return "Jarvis is recovering";
  return ({
    queued: "Queued",
    dependency_held: "Waiting for earlier work",
    dispatching: "Preparing the specialist",
    running: "Working",
    reviewing: "Checking the result",
    integrating: "Delivering changes",
    paused: "Paused",
    done: "Complete",
    blocked: "Recovery in progress",
    needs_input: "Your input is needed",
  } as Record<string, string>)[node.state] ?? node.stage.replace(/[_-]+/g, " ");
}

export function workPhaseLabel(phase: string, nodes: readonly FleetNode[]): string {
  if (nodes.some((node) => node.needsDaniel)) return phase;
  if (nodes.some((node) => node.attentionKind === "system")) return "Secure worker recovery";
  if (/needs\s+daniel/i.test(phase)) return "Jarvis recovery";
  return phase;
}

export function progressStamp(value: number | null) {
  return value ? new Date(value).toISOString().replace("T", " ").slice(0, 19) + "Z" : "not recorded";
}

function LiveLog({ node, metadata }: { node: FleetNode; metadata?: Record<string, unknown> }) {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [following, setFollowing] = useState(true);
  const progress = typeof metadata?.progress === "string" ? metadata.progress : node.progress;
  const log = typeof metadata?.logTail === "string" ? metadata.logTail : "";
  const lines = useMemo(() => parseTerminalOutput(log, progress || "Waiting for meaningful progress…"), [log, progress]);
  useEffect(() => {
    if (ref.current && pinned.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);
  return (
    <div ref={ref} role="log" aria-label={`${agentName(node.agent)} live work terminal`} aria-live="off"
      onScroll={() => {
        const el = ref.current;
        if (!el) return;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        setFollowing(pinned.current);
      }}
      className="scrollbar-thin min-h-[150px] flex-1 overflow-auto rounded-xl border border-white/[0.08] bg-[#05070a]/95 font-mono text-[10px] leading-[1.65]">
      <div className="sticky top-0 z-10 flex items-center border-b border-white/[0.07] bg-[#080b10]/95 px-3 py-2">
        <span className="min-w-0 flex-1 truncate uppercase tracking-[0.14em] text-slate-400">agent://{node.agent}/{node.stage}</span>
        <button type="button" onClick={() => { pinned.current = true; setFollowing(true); if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }} className={following ? "text-cyan/65" : "text-amber"}>{following ? "● follow" : "resume ↓"}</button>
      </div>
      <ol className="py-2">
        {lines.map((line) => <li key={line.id} className="grid grid-cols-[2.5rem_minmax(0,1fr)] px-2">
          <span aria-hidden="true" className="pr-2 text-right text-slate-700">{String(line.number).padStart(2, "0")}</span>
          <span className="whitespace-pre-wrap break-words">{line.spans.map((span, index) => <span key={`${line.id}:${index}`} className={TONE[span.tone]}>{span.text}</span>)}</span>
        </li>)}
      </ol>
    </div>
  );
}

function SubscribedWorker({ node, accessToken, runId, onHealthy, onFailed }: { node: FleetNode; accessToken: string; runId: string; onHealthy: () => void; onFailed: () => void }) {
  const { run, error } = useRealtimeRun(runId, { accessToken });
  const metadata = (run?.metadata ?? {}) as Record<string, unknown>;
  const valid = !error && metadata.jobId === node.jobId;
  useEffect(() => {
    if (error) onFailed();
    else if (valid) onHealthy();
  }, [error, onFailed, onHealthy, valid]);
  return <>
    {error && <div className="mb-2 rounded-lg border border-amber/20 bg-amber/[0.06] px-2 py-1 text-[9px] text-amber">Live stream disconnected; reconnecting with durable progress preserved.</div>}
    <LiveLog node={mergeRealtimeWorkNode(node, valid ? metadata : null)} metadata={valid ? metadata : undefined} />
  </>;
}

export function LazyWorkerLog({ node }: { node: FleetNode }) {
  const visible = useDocumentVisible();
  const recovery = useRealtimeStreamRecovery(`${node.jobId}:${node.workerRunId ?? "durable"}`);
  const stream = useWorkRealtimeTicket(node, visible, recovery.revision);
  return <>
    {stream.state === "durable" && <div className="mb-2 rounded-lg border border-amber/20 bg-amber/[0.06] px-2 py-1 text-[9px] text-amber">Realtime stream is unavailable; showing the last durable progress.</div>}
    {stream.accessToken && stream.runId ? <SubscribedWorker key={`${stream.runId}:${recovery.revision}`} node={node} accessToken={stream.accessToken} runId={stream.runId} onHealthy={recovery.healthy} onFailed={recovery.failed} /> : <LiveLog node={node} />}
  </>;
}

type SupervisorControlAction = Extract<
  FleetControl,
  "pause" | "resume" | "cancel" | "steer" | "provide_input"
>;

export type ControlTarget = {
  jobId?: string;
  missionId?: string;
  supervisor?: FleetSupervisorAuthority;
};

export type PendingSupervisorRequest = {
  signature: string;
  contentSignature: string;
  requestKey: string;
  request: SupervisorRequestContent;
};

export type SupervisorRequestContent = {
  missionId: string;
  action: SupervisorControlAction;
  expectedInputRevision: number;
  input?: string;
};

const SUPERVISOR_CONTROL_ACTIONS = new Set<FleetControl>([
  "pause",
  "resume",
  "cancel",
  "steer",
  "provide_input",
]);

export function isSupervisorControlAction(
  action: FleetControl,
): action is SupervisorControlAction {
  return SUPERVISOR_CONTROL_ACTIONS.has(action);
}

function supervisorRequestSignature(request: SupervisorRequestContent) {
  return JSON.stringify([
    request.missionId,
    request.action,
    request.expectedInputRevision,
    request.input?.trim() ?? null,
  ]);
}

function supervisorRequestContentSignature(request: SupervisorRequestContent) {
  return JSON.stringify([
    request.missionId,
    request.action,
    request.input?.trim() ?? null,
  ]);
}

export function supervisorRequestIdentity(
  current: PendingSupervisorRequest | null,
  request: SupervisorRequestContent,
  createUuid: () => string = () => crypto.randomUUID(),
  replayAmbiguous = false,
): PendingSupervisorRequest {
  const normalized = {
    ...request,
    ...(request.input === undefined ? {} : { input: request.input.trim() }),
  };
  const signature = supervisorRequestSignature(normalized);
  const contentSignature = supervisorRequestContentSignature(normalized);
  return current?.signature === signature
    || (
      replayAmbiguous
      && current?.contentSignature === contentSignature
    )
    ? current
    : {
      signature,
      contentSignature,
      requestKey: `ui:${createUuid()}`,
      request: normalized,
    };
}

export function preserveSupervisorRequestKey(
  responseStatus: number | null,
): boolean {
  return responseStatus === null || responseStatus === 503;
}

export function supervisorControlPayload(
  request: SupervisorRequestContent,
  requestKey: string,
) {
  const acceptsInput = request.action === "steer"
    || request.action === "provide_input";
  return {
    protocol: "supervisor_v1" as const,
    missionId: request.missionId,
    action: request.action,
    requestKey,
    expectedInputRevision: request.expectedInputRevision,
    ...(acceptsInput ? { input: request.input?.trim() ?? "" } : {}),
  };
}

export type SupervisorControlFetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type SupervisorControlSubmission = {
  ok: boolean;
  error: string | null;
  pendingRequest: PendingSupervisorRequest | null;
  responseStatus: number | null;
  submitted: boolean;
};

