"use client";
import { useEffect, useRef, useState } from "react";
import { useRealtimeRun } from "@trigger.dev/react-hooks";
import { retainedFleetSelection, type CompactJobDetail, type CompactWorkSnapshot, type FleetNode } from "../../lib/active-work";
import { compactWorkCardSelection, liveWorkFreshnessLabel, liveWorkSignalNode, mergeRealtimeWorkNode, realtimeWorkSignalState, useDocumentVisible, useRealtimeStreamRecovery, useWorkRealtimeTicket } from "./live-work-signal-node";
import { STATE_STYLE, workModelLabel, workPhaseLabel, workStatusLabel, workTaskTitle } from "./work-task-title";
import { agentName } from "./agent-name";
import type { WorkRealtimeTicket } from "./agent-name";
import { Controls, WorkerDetail } from "./submit-supervisor-control-request";

function LiveWorkFreshness({ progressAt, realtime }: { progressAt: number | null; realtime: boolean }) {
  // This is a local display clock, not polling. Convex still pushes every real
  // work update; the timer only tells Daniel how fresh the last signal is.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (realtime) return;
    const refresh = () => setNow(Date.now());
    refresh();
    if (!progressAt) return;
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [progressAt, realtime]);
  if (realtime) return <span aria-hidden="true" data-work-signal-freshness>connected</span>;
  const freshness = liveWorkFreshnessLabel(progressAt, now);
  return <span aria-hidden="true" data-work-signal-freshness>{freshness.replace("waiting for signal", "waiting for checkpoint").replace("live signal", "last checkpoint").replace("live now", "checkpoint now").replace("updated ", "checkpoint ")}</span>;
}

function CompactLiveWorkBubbleView({
  snapshot,
  signalNode,
  realtimeState,
  onOpen,
}: {
  snapshot: CompactWorkSnapshot;
  signalNode: FleetNode | null;
  realtimeState: "durable" | "connecting" | "realtime";
  onOpen: (jobId?: string) => void;
}) {
  const active = snapshot.active!;
  const { allCards, visibleCards, hiddenCount } = compactWorkCardSelection(snapshot, signalNode);
  const circumference = 100;

  if (!visibleCards.length) return null;

  return (
    <aside
      data-fleet-surface="collapsed"
      data-work-id={active.id}
      data-work-realtime={realtimeState}
      aria-live="off"
      aria-label={`${allCards.length} active Jarvis task${allCards.length === 1 ? "" : "s"}${hiddenCount ? `; ${visibleCards.length} shown` : ""}`}
      className="scrollbar-thin absolute left-2 top-2 z-30 max-h-[42vh] w-[min(360px,calc(100%-16px))] overflow-y-auto pr-0.5 sm:left-3 sm:top-3 sm:max-h-[calc(100vh-96px)]"
    >
      <div className="space-y-1.5">{visibleCards.map((durableNode) => {
        const node = signalNode?.jobId === durableNode.jobId ? signalNode : durableNode;
        const percent = Math.max(0, Math.min(100, node.percent));
        const progress = node.progress.trim() || node.stage;
        const title = workTaskTitle(node.label);
        const status = workStatusLabel(node);
        const personal = node.needsDaniel;
        const system = node.attentionKind === "system" || node.attentionKind === "recovery";
        const ringClass = personal ? "stroke-amber" : system ? "stroke-sky-400" : "stroke-cyan";
        const textClass = personal ? "text-amber" : system ? "text-sky-300" : "text-cyan";
        const meterClass = personal ? "bg-amber" : system ? "bg-sky-400" : "bg-cyan";
        const cardRealtime = signalNode?.jobId === node.jobId ? realtimeState : "durable";
        return <button
          key={node.jobId}
          type="button"
          data-work-card={node.jobId}
          data-work-progress={percent}
          onClick={() => onOpen(node.projectionKind === "supervisor_planning" ? undefined : node.jobId)}
          aria-expanded="false"
          aria-label={`Open ${title}: ${percent}% ${status}. ${progress}`}
          className={`work-progress-button glass group relative grid min-h-[68px] w-full grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-2 overflow-hidden rounded-xl bg-[#071019]/94 px-2 py-1.5 pr-2.5 text-left shadow-[0_8px_28px_rgba(0,0,0,.34)] transition-[border-color,box-shadow,transform] duration-200 ease-out hover:-translate-y-px hover:shadow-[0_10px_32px_rgba(0,0,0,.4)] motion-reduce:transform-none motion-reduce:transition-none ${
            personal ? "!border-amber/35 hover:!border-amber/60" : system ? "!border-sky-400/30 hover:!border-sky-400/55" : "!border-cyan/25 hover:!border-cyan/50"
          }`}
        >
          <span className="relative grid h-10 w-10 shrink-0 place-items-center" role="progressbar" aria-label={`${title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <svg aria-hidden="true" viewBox="0 0 40 40" className="absolute inset-0 h-full w-full -rotate-90 overflow-visible">
              <circle cx="20" cy="20" r="16" fill="rgba(3,10,16,.82)" stroke="rgba(255,255,255,.09)" strokeWidth="2.5" />
              <circle data-work-progress-ring className={`work-progress-ring ${ringClass}`} cx="20" cy="20" r="16" fill="none" pathLength={circumference} strokeDasharray={circumference} strokeDashoffset={circumference - percent} strokeLinecap="round" strokeWidth="2.5" />
            </svg>
            <span className={`relative font-mono text-[9px] font-semibold ${textClass}`}>{percent}<span className="text-[6px]">%</span></span>
          </span>
          <span className="min-w-0 self-center">
            <span className={`flex items-center gap-1 truncate font-mono text-[7px] uppercase tracking-[0.1em] ${textClass}`}><span>{agentName(node.agent)}</span><span className="text-white/20">·</span><span>{status}</span></span>
            <span className="mt-0.5 block truncate text-[11px] font-medium text-ice" title={node.label}>{title}</span>
            <span key={`${node.jobId}:${node.progressAt ?? 0}:${progress}`} data-work-progress-update className="work-progress-update mt-0.5 block truncate text-[8px] text-slate" title={progress}>{progress}</span>
          </span>
          <span className="flex max-w-[90px] flex-col items-end gap-1" aria-hidden="true">
            <span className="truncate font-mono text-[7px] uppercase tracking-[0.08em] text-slate">{workModelLabel(node.model, node.reasoningEffort)}</span>
            <span className={`font-mono text-[7px] ${textClass}`}>{cardRealtime === "realtime" ? "live" : cardRealtime === "connecting" ? "syncing" : <LiveWorkFreshness progressAt={node.progressAt} realtime={false} />}</span>
            <span className="work-progress-arrow text-[11px] text-cyan/50 transition-transform duration-200 group-hover:translate-x-px motion-reduce:transform-none">›</span>
          </span>
          <span className="absolute inset-x-2 bottom-0 h-px overflow-hidden rounded-full bg-white/[0.06]" aria-hidden="true"><span data-work-progress-meter className={`work-progress-meter block h-full rounded-full ${meterClass}`} style={{ width: `${percent}%` }} /></span>
        </button>;
      })}
        {hiddenCount > 0 && <button
          type="button"
          data-work-more
          onClick={() => onOpen()}
          aria-label={`Open all ${allCards.length} active Jarvis tasks; ${hiddenCount} more available`}
          className="glass flex w-full items-center justify-between rounded-xl !border-cyan/20 bg-[#071019]/86 px-3 py-2 text-left transition hover:!border-cyan/50 hover:bg-cyan/[0.05] motion-reduce:transition-none"
        >
          <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-cyan">+{hiddenCount} more work</span>
          <span className="font-mono text-[8px] text-slate">view all ›</span>
        </button>}
      </div>
      <span className="sr-only" aria-live="polite" aria-atomic="true">{allCards.length} active tasks. {hiddenCount ? `${visibleCards.length} shown; ${hiddenCount} more available in the full work view.` : "Latest progress is shown on each card."}</span>
    </aside>
  );
}

function SubscribedLiveWorkBubble({
  snapshot,
  node,
  ticket,
  onHealthy,
  onFailed,
  onOpen,
}: {
  snapshot: CompactWorkSnapshot;
  node: FleetNode;
  ticket: WorkRealtimeTicket;
  onHealthy: () => void;
  onFailed: () => void;
  onOpen: (jobId?: string) => void;
}) {
  const { run, error } = useRealtimeRun(ticket.runId, { accessToken: ticket.accessToken });
  const metadata = (run?.metadata ?? {}) as Record<string, unknown>;
  const realtimeState = realtimeWorkSignalState(node.jobId, metadata, {
    hasError: Boolean(error),
    finished: Boolean(run?.finishedAt),
  });
  const valid = realtimeState !== "connecting";
  useEffect(() => {
    if (error) onFailed();
    else if (valid) onHealthy();
  }, [error, onFailed, onHealthy, valid]);
  const signalNode = mergeRealtimeWorkNode(node, valid ? metadata : null);
  return <CompactLiveWorkBubbleView snapshot={snapshot} signalNode={signalNode} realtimeState={realtimeState} onOpen={onOpen} />;
}

function CompactLiveWorkBubble({ snapshot, onOpen }: { snapshot: CompactWorkSnapshot; onOpen: (jobId?: string) => void }) {
  const signalNode = liveWorkSignalNode(snapshot);
  const visible = useDocumentVisible();
  const streamKey = `${signalNode?.jobId ?? ""}:${signalNode?.workerRunId ?? "durable"}`;
  const recovery = useRealtimeStreamRecovery(streamKey);
  const ticket = useWorkRealtimeTicket(signalNode ?? { jobId: "", workerRunId: null }, visible, recovery.revision);
  if (signalNode && ticket.accessToken && ticket.runId) {
    return <SubscribedLiveWorkBubble key={`${ticket.runId}:${recovery.revision}`} snapshot={snapshot} node={signalNode} ticket={ticket} onHealthy={recovery.healthy} onFailed={recovery.failed} onOpen={onOpen} />;
  }
  return <CompactLiveWorkBubbleView
    snapshot={snapshot}
    signalNode={signalNode}
    realtimeState={ticket.state === "connecting" ? "connecting" : "durable"}
    onOpen={onOpen}
  />;
}

export type FleetOpenRequest = {
  sequence: number;
  jobId?: string;
};

export function FleetCommandCenter({ snapshot, detail, hidden = false, onExpandedChange, onSelectedJobChange, initialExpanded = false, externalOpenRequest, onExternalOpenHandled }: { snapshot: CompactWorkSnapshot; detail?: CompactJobDetail | null; hidden?: boolean; onExpandedChange?: (expanded: boolean) => void; onSelectedJobChange?: (jobId: string | null) => void; initialExpanded?: boolean; externalOpenRequest?: FleetOpenRequest | null; onExternalOpenHandled?: () => void }) {
  const [expanded, setExpanded] = useState(initialExpanded);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const handledExternalRequest = useRef<number | null>(null);
  const retainedSelectedId = retainedFleetSelection(selectedId, snapshot);
  const [controlError, setControlError] = useState("");
  const active = snapshot.active;
  const fleet = snapshot.fleet;
  // Old Convex and new application releases may overlap briefly. Keep one
  // hierarchy surface during that additive rollout, but never render both the
  // legacy flat nodes and the canonical mission/project tree.
  const hierarchy = snapshot.hierarchy?.length ? snapshot.hierarchy : fleet ? [{
    id: fleet.id,
    label: fleet.goal,
    status: fleet.status,
    phase: fleet.phase,
    projects: [...new Set(fleet.nodes.filter((node) => node.state !== "done").map((node) => node.repository ?? "evidence"))].map((repository) => ({
      id: `legacy:${repository}`,
      canonicalProjectId: repository,
      repository: repository === "evidence" ? null : repository,
      jobs: fleet.nodes.filter((node) => node.state !== "done" && (node.repository ?? "evidence") === repository),
    })),
  }] : [];
  const hierarchyJobs = hierarchy.flatMap((mission) => mission.projects.flatMap((project) => project.jobs));
  const selectedHierarchyMissionId = retainedSelectedId
    ? hierarchy.find((mission) => mission.projects.some((project) =>
      project.jobs.some((node) => node.jobId === retainedSelectedId)
    ))?.id ?? null
    : null;
  const selectedMissionId = retainedSelectedId
    && fleet?.nodes.some((node) => node.jobId === retainedSelectedId)
    ? fleet.id
    : selectedHierarchyMissionId;
  const selectedSummary = retainedSelectedId ? hierarchyJobs.find((node) => node.jobId === retainedSelectedId)
    ?? fleet?.nodes.find((node) => node.jobId === retainedSelectedId) ?? null : null;
  const selected = selectedSummary && detail?.jobId === retainedSelectedId ? {
    ...selectedSummary,
    jobId: detail.jobId, label: detail.label, agent: detail.agentId ?? selectedSummary.agent,
    repository: detail.repo, status: detail.status, stage: detail.stage, percent: detail.percent,
    progress: detail.progress, progressAt: detail.progressAt, model: detail.model,
    reasoningEffort: detail.reasoningEffort, modelReason: detail.modelReason,
    workerRuntime: detail.workerRuntime,
    workerRunId: detail.workerRunId, generation: detail.generation, attempt: detail.attempt,
    maxAttempts: detail.maxAttempts, integrationState: detail.integrationState ?? selectedSummary.integrationState,
    deliveryStatus: detail.deliveryStatus, startedAt: detail.startedAt,
    recoverySummary: detail.stallReason ?? selectedSummary.recoverySummary,
  } : null;
  const selectJob = (jobId: string | null) => { setSelectedId(jobId); onSelectedJobChange?.(jobId); };
  const setOpen = (next: boolean) => { setExpanded(next); if (!next) selectJob(null); onExpandedChange?.(next); };
  useEffect(() => {
    if (!selectedId || retainedSelectedId) return;
    const timer = setTimeout(() => {
      setSelectedId(null);
      onSelectedJobChange?.(null);
    }, 0);
    return () => clearTimeout(timer);
  }, [onSelectedJobChange, retainedSelectedId, selectedId]);
  useEffect(() => {
    if (!externalOpenRequest || handledExternalRequest.current === externalOpenRequest.sequence) return;
    handledExternalRequest.current = externalOpenRequest.sequence;
    setExpanded(true);
    setSelectedId(externalOpenRequest.jobId ?? null);
    onExpandedChange?.(true);
    onSelectedJobChange?.(externalOpenRequest.jobId ?? null);
    onExternalOpenHandled?.();
  }, [externalOpenRequest, onExpandedChange, onExternalOpenHandled, onSelectedJobChange]);
  if (!active || !fleet || hidden) return null;
  if (!expanded) return <CompactLiveWorkBubble snapshot={snapshot} onOpen={(jobId) => { if (jobId) selectJob(jobId); setOpen(true); }} />;

  const projectCount = hierarchy.reduce((count, mission) => count + mission.projects.length, 0);
  const planningCount = hierarchyJobs.filter((node) => node.projectionKind === "supervisor_planning").length;
  const activeJobCount = hierarchyJobs.length - planningCount;
  const fleetPhase = workPhaseLabel(fleet.phase, hierarchyJobs);
  return (
    <aside data-fleet-surface="expanded" aria-label="Live Jarvis fleet" className="materialize glass absolute inset-x-1 bottom-1 z-40 flex h-[min(78vh,680px)] min-h-0 flex-col overflow-hidden rounded-2xl !border-cyan/25 bg-[#071019]/96 p-3 shadow-2xl md:inset-y-2 md:left-2 md:right-auto md:h-auto md:w-[min(760px,62%)]">
      <header className="flex min-w-0 shrink-0 items-start gap-2 border-b border-white/[0.07] pb-2">
        <div className="min-w-0 flex-1"><div className="hud-label text-cyan">Jarvis live work</div><h2 className="mt-0.5 truncate text-sm text-ice">{workTaskTitle(fleet.goal)}</h2><div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[8px] uppercase tracking-[0.1em] text-slate"><span>{fleetPhase} · {fleet.percent}%</span><span>{hierarchy.length} missions · {projectCount} projects · {activeJobCount} active tasks{planningCount > 0 ? ` · ${planningCount} planning` : ""}</span></div></div>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2 py-1 text-[9px] text-slate hover:text-cyan" aria-label="Collapse live fleet">minimize</button>
      </header>
      <div className="mt-2 flex min-h-0 flex-1 gap-2 overflow-hidden">
        {retainedSelectedId ? (selected ? <WorkerDetail node={selected} workerMissionId={selectedMissionId} mission={fleet} onBack={() => selectJob(null)} /> : <div data-fleet-detail-loading className="flex flex-1 items-center justify-center text-xs text-cyan">loading exact work detail…</div>) : <div className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-auto pr-0.5">
          <section data-work-hierarchy aria-label="Active mission and project hierarchy" className="space-y-2">
            {hierarchy.map((mission) => <article key={mission.id} data-mission-group={mission.id} className="rounded-xl border border-cyan/15 bg-cyan/[0.025] p-2">
              <header className="flex min-w-0 items-start gap-2"><div className="min-w-0 flex-1"><div className="truncate text-[11px] text-ice">{workTaskTitle(mission.label)}</div><div className="truncate font-mono text-[7px] text-cyan/55">Mission progress</div></div><span className="shrink-0 font-mono text-[8px] uppercase text-slate">{workPhaseLabel(mission.phase, mission.projects.flatMap((project) => project.jobs))}</span></header>
              <div className="mt-2 space-y-1.5">{mission.projects.map((project) => <section key={project.id} data-project-group={project.id} className="rounded-lg border border-white/[0.07] bg-black/20 p-1.5">
                <header className="flex min-w-0 items-center gap-2 px-0.5"><div className="min-w-0 flex-1 truncate font-mono text-[8px] text-sky-200">{project.repository?.replace(/^daniels-project-space\//, "") ?? "Read-only evidence"}</div><span className="shrink-0 font-mono text-[7px] text-slate">{project.jobs.length} task{project.jobs.length === 1 ? "" : "s"}</span></header>
                <div className="mt-1 grid gap-1 sm:grid-cols-2">{project.jobs.map((node) => {
                  const planning = node.projectionKind === "supervisor_planning";
                  const content = <><div className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate text-[10px] text-ice">{workTaskTitle(node.label)}</span><span className="shrink-0 font-mono text-[8px]">{node.percent}%</span></div><div className="mt-1 truncate font-mono text-[8px] uppercase tracking-[0.08em] opacity-75">{agentName(node.agent)} · {workStatusLabel(node)}</div><div className="mt-1 truncate text-[8px] text-slate" title={node.modelReason ?? (planning ? "Supervisor authority" : "Policy route")}>{workModelLabel(node.model, node.reasoningEffort)}</div>{node.needsDaniel && <div className="mt-1 text-[8px] text-amber">{node.attentionLabel ?? "Your input is needed"}</div>}{!node.needsDaniel && node.attentionLabel && <div className="mt-1 text-[8px] text-sky-300">{node.attentionLabel}</div>}</>;
                  return planning
                    ? <div key={node.jobId} data-supervisor-planning={node.jobId} role="status" className={`min-w-0 rounded-lg border p-2 text-left ${STATE_STYLE[node.state]}`} aria-label={`${agentName(node.agent)} planning ${node.label}`}>{content}</div>
                    : <button type="button" key={node.jobId} data-active-job={node.jobId} onClick={() => selectJob(node.jobId)} className={`min-w-0 rounded-lg border p-2 text-left transition hover:border-cyan/40 ${STATE_STYLE[node.state]}`} aria-label={`Open ${agentName(node.agent)} detail for ${node.label}`}>{content}</button>;
                })}</div>
              </section>)}</div>
            </article>)}
          </section>
        </div>}
      </div>
      {!retainedSelectedId && (fleet.controls.length > 0 || fleet.supervisor) && <footer data-fleet-controls className="mt-2 shrink-0 border-t border-white/[0.07] pt-2">{controlError && <div role="alert" data-control-error className="mb-2 rounded-lg border border-rose-400/25 bg-rose-400/[0.07] px-2 py-1 text-[9px] text-rose-300">{controlError}</div>}<Controls key={fleet.id.startsWith("work:") ? `job:${active.id}` : `mission:${fleet.id}`} controls={fleet.controls} target={fleet.id.startsWith("work:") ? { jobId: active.id } : { missionId: fleet.id, supervisor: fleet.supervisor }} onError={setControlError} /></footer>}
    </aside>
  );
}

