"use client";
import { useRef, useState } from "react";
import { viewerFetch } from "../../lib/viewer-request";
import { supervisorInputValidationError } from "../../lib/supervisor-control";
import type { CompactWorkSnapshot, FleetControl, FleetMission, FleetNode } from "../../lib/active-work";
import { LazyWorkerLog, STATE_STYLE, isSupervisorControlAction, preserveSupervisorRequestKey, progressStamp, supervisorControlPayload, supervisorRequestIdentity, workModelLabel, workStatusLabel, workTaskTitle } from "./work-task-title";
import type { ControlTarget, PendingSupervisorRequest, SupervisorControlFetcher, SupervisorControlSubmission, SupervisorRequestContent } from "./work-task-title";
import { agentName } from "./agent-name";

export async function submitSupervisorControlRequest({
  current,
  request,
  exactRetry,
  replayAmbiguous = false,
  createUuid,
  fetcher = viewerFetch,
}: {
  current: PendingSupervisorRequest | null;
  request: SupervisorRequestContent;
  exactRetry?: PendingSupervisorRequest;
  replayAmbiguous?: boolean;
  createUuid?: () => string;
  fetcher?: SupervisorControlFetcher;
}): Promise<SupervisorControlSubmission> {
  const effectiveRequest = exactRetry?.request ?? request;
  const inputError = supervisorInputValidationError(effectiveRequest.input);
  if (inputError) {
    return {
      ok: false,
      error: inputError,
      pendingRequest: null,
      responseStatus: 400,
      submitted: false,
    };
  }
  const identity = exactRetry ?? supervisorRequestIdentity(
    current,
    effectiveRequest,
    createUuid,
    replayAmbiguous,
  );
  try {
    const response = await fetcher("/api/work-control", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        supervisorControlPayload(identity.request, identity.requestKey),
      ),
    });
    const payload = await response.json().catch(() => ({}));
    const ok = response.ok && payload?.ok === true;
    return {
      ok,
      error: ok
        ? null
        : String(
          payload?.error
            ?? `The controller rejected ${identity.request.action}.`,
        ),
      pendingRequest: preserveSupervisorRequestKey(response.status)
        ? identity
        : null,
      responseStatus: response.status,
      submitted: true,
    };
  } catch (error) {
    return {
      ok: false,
      error: String(
        error instanceof Error
          ? error.message
          : "The authenticated controller could not be reached.",
      ),
      pendingRequest: identity,
      responseStatus: null,
      submitted: true,
    };
  }
}

export function Controls({ controls, target, onError }: { controls: FleetControl[]; target: ControlTarget; onError: (value: string) => void }) {
  const [acting, setActing] = useState("");
  const [steering, setSteering] = useState(false);
  const [steeringInput, setSteeringInput] = useState("");
  const [answerInput, setAnswerInput] = useState("");
  const pendingSupervisorRequest = useRef<PendingSupervisorRequest | null>(null);
  const [retryableSupervisorRequest, setRetryableSupervisorRequest] =
    useState<PendingSupervisorRequest | null>(null);
  const clearPendingSupervisorRequest = () => {
    pendingSupervisorRequest.current = null;
    setRetryableSupervisorRequest(null);
  };
  const apply = async (
    action: FleetControl,
    exactRetry?: PendingSupervisorRequest,
  ) => {
    const input = exactRetry?.request.input ?? (action === "steer"
      ? steeringInput.trim()
      : action === "provide_input"
        ? answerInput.trim()
        : undefined);
    if (action === "steer" && !input) { setSteering(true); return; }
    if (action === "provide_input" && !input) {
      onError("Answer Jarvis before sending this control.");
      return;
    }
    const supervisor = target.supervisor;
    const supervisorRequest = supervisor !== undefined
      || exactRetry !== undefined;
    if (supervisorRequest) {
      if (!target.missionId || !isSupervisorControlAction(action)) {
        onError("This control is outside the supervised mission authority.");
        return;
      }
      if (
        exactRetry
        && exactRetry.request.missionId !== target.missionId
      ) {
        onError("This retry belongs to a different supervised mission.");
        return;
      }
      if (!exactRetry && !supervisor) {
        onError("The current supervisor authority has not loaded.");
        return;
      }
      const request = exactRetry?.request ?? {
        missionId: target.missionId,
        action,
        expectedInputRevision: supervisor!.inputRevision,
        ...(input === undefined ? {} : { input }),
      };
      setActing(action);
      onError("");
      try {
        const submission = await submitSupervisorControlRequest({
          current: pendingSupervisorRequest.current,
          request,
          exactRetry,
          replayAmbiguous: retryableSupervisorRequest !== null,
        });
        // A local validation failure and every definitive HTTP response clear
        // any prior ambiguous key. Only a transport/503 outcome retains it.
        pendingSupervisorRequest.current = submission.pendingRequest;
        setRetryableSupervisorRequest(submission.pendingRequest);
        if (!submission.ok) {
          onError(
            submission.error ?? `The controller rejected ${action}.`,
          );
        } else {
          setSteering(false);
          setSteeringInput("");
          setAnswerInput("");
        }
      } finally {
        setActing("");
      }
      return;
    }
    if (action === "provide_input") {
      onError("Supervisor input requires an exact mission authority.");
      return;
    }
    const body = {
      ...target,
      action,
      ...(action === "steer" ? { input } : {}),
    };
    setActing(action);
    onError("");
    try {
      const response = await viewerFetch("/api/work-control", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload?.ok !== true) onError(String(payload?.error ?? `The controller rejected ${action}.`));
      else {
        setSteering(false);
        setSteeringInput("");
        setAnswerInput("");
      }
    } catch (error) {
      onError(String(error instanceof Error ? error.message : "The authenticated controller could not be reached."));
    } finally { setActing(""); }
  };
  return <div className="space-y-2">
    {retryableSupervisorRequest && <div data-supervisor-retry className="flex items-center gap-2 rounded-lg border border-amber/25 bg-amber/[0.07] px-2 py-1.5 text-[9px] text-amber"><span className="min-w-0 flex-1">The last control may already be recorded.</span><button type="button" disabled={Boolean(acting)} onClick={() => void apply(retryableSupervisorRequest.request.action, retryableSupervisorRequest)} className="shrink-0 rounded-md border border-amber/30 px-2 py-1 disabled:opacity-40">{acting ? "retrying…" : "retry exact control"}</button></div>}
    {target.supervisor && <div data-supervisor-authority={`${target.supervisor.state}:${target.supervisor.inputRevision}`} className="rounded-lg border border-cyan/15 bg-cyan/[0.035] p-2">
      <div className="font-mono text-[7px] uppercase tracking-[0.1em] text-cyan/60">supervisor · {target.supervisor.state} · revision {target.supervisor.inputRevision}</div>
      {controls.includes("provide_input") && <div data-supervisor-answer className="mt-1.5">
        <div data-supervisor-question className="mb-1 text-[10px] leading-snug text-amber">{target.supervisor.question?.trim() || "Jarvis needs your answer before planning can continue."}</div>
        <div className="flex gap-1"><input aria-label="Answer Jarvis" value={answerInput} disabled={Boolean(acting)} onChange={(event) => { clearPendingSupervisorRequest(); setAnswerInput(event.target.value); }} maxLength={2000} placeholder="Answer this planning question…" className="min-w-0 flex-1 rounded-lg border border-amber/20 bg-black/25 px-2 py-1 text-[10px] text-ice outline-none focus:border-amber/45 disabled:opacity-50" /><button type="button" disabled={!answerInput.trim() || Boolean(acting)} onClick={() => void apply("provide_input")} className="rounded-lg border border-amber/25 px-2 text-[9px] text-amber disabled:opacity-40">{acting === "provide_input" ? "sending…" : "send answer"}</button></div>
      </div>}
    </div>}
    {steering && <div className="flex gap-1"><input aria-label="Steering instruction" value={steeringInput} disabled={Boolean(acting)} onChange={(event) => { clearPendingSupervisorRequest(); setSteeringInput(event.target.value); }} maxLength={2000} placeholder="Adjust the unfinished boundary…" className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/25 px-2 py-1 text-[10px] text-ice outline-none focus:border-cyan/40 disabled:opacity-50" /><button type="button" disabled={!steeringInput.trim() || Boolean(acting)} onClick={() => void apply("steer")} className="rounded-lg border border-cyan/25 px-2 text-[9px] text-cyan disabled:opacity-40">send steer</button></div>}
    <div className="flex flex-wrap justify-end gap-1">
      {controls.filter((control) => control !== "provide_input").map((control) => <button key={control} type="button" disabled={Boolean(acting)} onClick={() => void apply(control)} className={`rounded-lg border px-2 py-1 text-[8px] uppercase tracking-[0.12em] disabled:opacity-40 ${control === "cancel" || control === "decline" ? "border-rose-400/20 text-rose-300" : "border-white/10 text-slate hover:border-cyan/30 hover:text-cyan"}`}>{acting === control ? "working…" : control.replaceAll("_", " ")}</button>)}
    </div>
  </div>;
}

const SUPERVISED_CHILD_CONTROLS = new Set<FleetControl>([
  "provide_input",
  "approve",
  "decline",
]);

export function workerDetailControls(
  controls: readonly FleetControl[],
  {
    workerMissionId,
    mission,
  }: {
    workerMissionId: string | null;
    mission: Pick<FleetMission, "id" | "mode" | "supervisor">;
  },
): FleetControl[] {
  const supervisedMissionChild = workerMissionId === mission.id
    && (
      mission.mode === "supervised"
      || mission.supervisor?.protocolVersion === 1
    );
  return supervisedMissionChild
    ? controls.filter((control) => SUPERVISED_CHILD_CONTROLS.has(control))
    : [...controls];
}

export function WorkerDetail({
  node,
  onBack,
  workerMissionId,
  mission,
}: {
  node: FleetNode;
  onBack: () => void;
  workerMissionId: string | null;
  mission: Pick<FleetMission, "id" | "mode" | "supervisor">;
}) {
  const [error, setError] = useState("");
  const controls = workerDetailControls(node.controls, {
    workerMissionId,
    mission,
  });
  return <section data-fleet-worker-detail className="flex min-h-0 flex-1 flex-col gap-2 rounded-xl border border-white/[0.08] bg-black/20 p-3">
    <div className="flex min-w-0 items-start gap-2">
      <button type="button" onClick={onBack} className="shrink-0 text-xs text-cyan" aria-label="Back to fleet">←</button>
      <div className="min-w-0 flex-1"><div className="truncate text-xs text-ice">{workTaskTitle(node.label)}</div><div className="mt-0.5 truncate font-mono text-[8px] uppercase tracking-[0.12em] text-slate">{agentName(node.agent)} · {workModelLabel(node.model, node.reasoningEffort)} · attempt {node.attempt}/{node.maxAttempts}</div>{node.modelReason && <div className="mt-1 text-[9px] leading-snug text-slate">Why this model · {node.modelReason}</div>}</div>
      <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[8px] ${STATE_STYLE[node.state]}`}>{node.state.replace("_", " ")}</span>
    </div>
    <div className="grid grid-cols-2 gap-1 text-[9px] text-slate"><div className="truncate">status · <span className="text-ice">{workStatusLabel(node)}</span></div><div className="truncate">merge · <span className="text-ice">{node.mergeState}</span></div><div className="truncate">handoffs · <span className="text-ice">{node.dependenciesReady}/{node.dependencyCount}</span></div><div className="truncate">runtime · <span className="text-ice">{node.workerRuntime ?? "not assigned"}</span></div><div className="col-span-2 truncate">last meaningful progress · <span className="font-mono text-ice">{progressStamp(node.progressAt)}</span></div></div>
    {node.recoverySummary && <div className="rounded-lg border border-blue-400/15 bg-blue-400/[0.05] px-2 py-1 text-[9px] text-blue-200">Recovery · {node.recoverySummary}</div>}
    {node.attentionReason && <div className={`rounded-lg border px-2 py-1 text-[9px] ${node.needsDaniel ? "border-amber/20 bg-amber/[0.06] text-amber" : "border-sky-400/20 bg-sky-400/[0.06] text-sky-200"}`}>{node.attentionLabel ?? (node.needsDaniel ? "Your input is needed" : "Jarvis is recovering")} · {node.attentionReason}</div>}
    <LazyWorkerLog node={node} />
    {error && <div role="alert" data-control-error className="rounded-lg border border-rose-400/25 bg-rose-400/[0.07] px-2 py-1 text-[9px] text-rose-300">{error}</div>}
    <Controls key={`job:${node.jobId}`} controls={controls} target={{ jobId: node.jobId }} onError={setError} />
  </section>;
}

export function liveWorkNodes(snapshot: CompactWorkSnapshot) {
  const hierarchyNodes = snapshot.hierarchy.flatMap((mission) =>
    mission.projects.flatMap((project) => project.jobs)
  );
  return hierarchyNodes.length ? hierarchyNodes : snapshot.fleet?.nodes ?? [];
}

export function isLiveWorkCardNode(node: FleetNode) {
  if (node.state === "done" || node.projectionKind === "supervisor_planning") return false;
  // A deliberate pause is history, not realtime work. Keep it visible only
  // when the pause represents an actual operator or system attention item.
  return node.state !== "paused" || node.needsDaniel || Boolean(node.attentionKind);
}

