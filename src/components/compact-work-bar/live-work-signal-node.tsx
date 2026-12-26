"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { viewerFetch } from "../../lib/viewer-request";
import type { CompactWorkSnapshot, FleetNode } from "../../lib/active-work";
import { isLiveWorkCardNode, liveWorkNodes } from "./submit-supervisor-control-request";
import { COMPACT_WORK_CARD_LIMIT, EXECUTING_WORK_STATES } from "./work-task-title";
import { WORK_REALTIME_RETRY_MS, workRealtimeTicketCache } from "./agent-name";
import type { WorkRealtimeTicket } from "./agent-name";

export function liveWorkSignalNode(snapshot: CompactWorkSnapshot) {
  const nodes = liveWorkNodes(snapshot);
  const candidates = nodes.filter(isLiveWorkCardNode);
  const attentionNode = snapshot.active?.needsDaniel
    ? [...candidates].filter((node) => node.needsDaniel).sort((left, right) =>
        (right.progressAt ?? 0) - (left.progressAt ?? 0)
      )[0] ?? null
    : null;
  const executing = candidates.filter((node) => EXECUTING_WORK_STATES.has(node.state));
  const freshestExecuting = [...executing].sort((left, right) =>
    Number(Boolean(right.workerRunId)) - Number(Boolean(left.workerRunId))
      || (right.progressAt ?? 0) - (left.progressAt ?? 0)
  )[0] ?? null;
  const activeNode = candidates.find((node) => node.jobId === snapshot.active?.id) ?? null;
  const freshestFallback = [...candidates].sort((left, right) =>
    (right.progressAt ?? 0) - (left.progressAt ?? 0)
  )[0] ?? null;
  return attentionNode ?? freshestExecuting ?? activeNode ?? freshestFallback;
}

function meaningfulCompactSecondary(node: FleetNode) {
  return node.needsDaniel || Boolean(node.attentionKind) || EXECUTING_WORK_STATES.has(node.state);
}

export function compactWorkCardSelection(
  snapshot: CompactWorkSnapshot,
  signalNode: FleetNode | null = liveWorkSignalNode(snapshot),
) {
  const nodes = liveWorkNodes(snapshot);
  const liveCards = nodes.filter(isLiveWorkCardNode);
  const allCards = liveCards.length
    ? liveCards
    : nodes.filter((node) => node.state !== "done" && node.projectionKind === "supervisor_planning");
  const primary = signalNode
    ? allCards.find((node) => node.jobId === signalNode.jobId) ?? null
    : null;
  const first = primary ?? allCards[0] ?? null;
  if (!first) return { allCards, visibleCards: [] as FleetNode[], hiddenCount: 0 };

  // Keep one current task in view. A second card earns its place only when it
  // needs attention or is actively moving; the full fleet remains one click away.
  const secondary = allCards.find((node) => node.jobId !== first.jobId && meaningfulCompactSecondary(node)) ?? null;
  const visibleCards = [first, ...(secondary ? [secondary] : [])].slice(0, COMPACT_WORK_CARD_LIMIT);
  return {
    allCards,
    visibleCards,
    hiddenCount: Math.max(0, allCards.length - visibleCards.length),
  };
}

export function liveWorkFreshnessLabel(progressAt: number | null, now: number | null) {
  if (!progressAt) return "waiting for signal";
  if (now === null) return "live signal";
  const ageMs = Math.max(0, now - progressAt);
  if (ageMs < 20_000) return "live now";
  if (ageMs < 60_000) return `updated ${Math.max(1, Math.floor(ageMs / 1_000))}s ago`;
  if (ageMs < 3_600_000) return `updated ${Math.floor(ageMs / 60_000)}m ago`;
  return `updated ${Math.floor(ageMs / 3_600_000)}h ago`;
}

export function mergeRealtimeWorkNode(
  node: FleetNode,
  metadata: Record<string, unknown> | null | undefined,
  observedAt: number | null = null,
) {
  if (!metadata || metadata.jobId !== node.jobId) return node;
  const realtimePercent = typeof metadata.percent === "number" && Number.isFinite(metadata.percent)
    ? Math.max(0, Math.min(100, metadata.percent))
    : node.percent;
  const realtimeStage = typeof metadata.stage === "string" && metadata.stage.trim()
    ? metadata.stage.trim().slice(0, 80)
    : node.stage;
  const realtimeProgress = typeof metadata.progress === "string" && metadata.progress.trim()
    ? metadata.progress.trim().slice(0, 400)
    : node.progress;
  return {
    ...node,
    percent: realtimePercent,
    stage: realtimeStage,
    progress: realtimeProgress,
    progressAt: observedAt ?? node.progressAt,
  };
}

export function realtimeWorkSignalState(
  jobId: string,
  metadata: Record<string, unknown> | null | undefined,
  options: { hasError?: boolean; finished?: boolean } = {},
): "connecting" | "realtime" | "durable" {
  if (options.hasError || metadata?.jobId !== jobId) return "connecting";
  return options.finished ? "durable" : "realtime";
}

const EMPTY_REALTIME_TICKET: WorkRealtimeTicket = { key: "", runId: "", accessToken: "", state: "idle" };

const WORK_REALTIME_TOKEN_REUSE_MS = 48 * 60_000;

const WORK_REALTIME_TOKEN_REFRESH_MS = 50 * 60_000;

const WORK_REALTIME_TOKEN_VALID_MS = 59 * 60_000;

const WORK_REALTIME_RECOVERY_MS = 60_000;

type WorkRealtimeFetchResult =
  | { kind: "connected"; runId: string; accessToken: string }
  | { kind: "retryable" }
  | { kind: "forbidden" };

type WorkRealtimeFetcher = (input: string, init: RequestInit) => Promise<Response>;

export async function fetchWorkRealtimeTicket(
  jobId: string,
  signal: AbortSignal,
  fetcher: WorkRealtimeFetcher = viewerFetch,
): Promise<WorkRealtimeFetchResult> {
  try {
    const response = await fetcher("/api/work-realtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId }),
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    if ([400, 403].includes(response.status)) return { kind: "forbidden" };
    if (!response.ok || typeof payload?.accessToken !== "string" || typeof payload?.runId !== "string") {
      return { kind: "retryable" };
    }
    return { kind: "connected", runId: payload.runId, accessToken: payload.accessToken };
  } catch {
    return { kind: "retryable" };
  }
}

export function workRealtimeRetryDelay(attempt: number) {
  return WORK_REALTIME_RETRY_MS[attempt] ?? WORK_REALTIME_RECOVERY_MS;
}

export function shouldRemintWorkRealtimeTicket(consecutiveFailures: number) {
  return consecutiveFailures >= WORK_REALTIME_RETRY_MS.length;
}

function rememberWorkRealtimeTicket(key: string, ticket: WorkRealtimeTicket & { acquiredAt: number }) {
  const now = Date.now();
  for (const [cachedKey, cached] of workRealtimeTicketCache) {
    if (now - cached.acquiredAt >= WORK_REALTIME_TOKEN_VALID_MS) workRealtimeTicketCache.delete(cachedKey);
  }
  if (!workRealtimeTicketCache.has(key) && workRealtimeTicketCache.size >= 12) {
    const oldest = [...workRealtimeTicketCache.entries()].sort((left, right) => left[1].acquiredAt - right[1].acquiredAt)[0];
    if (oldest) workRealtimeTicketCache.delete(oldest[0]);
  }
  workRealtimeTicketCache.set(key, ticket);
}

export function useDocumentVisible() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const refresh = () => setVisible(document.visibilityState === "visible");
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  return visible;
}

export function useRealtimeStreamRecovery(key: string) {
  const [revision, setRevision] = useState(0);
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stableTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const healthy = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!stableTimer.current) {
      stableTimer.current = setTimeout(() => {
        failures.current = 0;
        stableTimer.current = null;
      }, 30_000);
    }
  }, []);
  const failed = useCallback(() => {
    if (timer.current) return;
    if (stableTimer.current) clearTimeout(stableTimer.current);
    stableTimer.current = null;
    const delay = workRealtimeRetryDelay(failures.current);
    failures.current += 1;
    timer.current = setTimeout(() => {
      timer.current = null;
      if (shouldRemintWorkRealtimeTicket(failures.current)) workRealtimeTicketCache.delete(key);
      setRevision((value) => value + 1);
    }, delay);
  }, [key]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    if (stableTimer.current) clearTimeout(stableTimer.current);
    timer.current = null;
    stableTimer.current = null;
    failures.current = 0;
  }, [key]);
  return { revision, healthy, failed };
}

export function useWorkRealtimeTicket(node: Pick<FleetNode, "jobId" | "workerRunId">, enabled: boolean, recoveryRevision = 0) {
  const key = `${node.jobId}:${node.workerRunId ?? "durable"}`;
  const [ticket, setTicket] = useState<WorkRealtimeTicket>(EMPTY_REALTIME_TICKET);
  useEffect(() => {
    if (!enabled || !node.workerRunId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const scheduleRefresh = (delayMs: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void acquire(0, true);
      }, Math.max(1_000, delayMs));
    };
    const acquire = async (attempt: number, force = false): Promise<void> => {
      if (stopped) return;
      const cached = workRealtimeTicketCache.get(key);
      const age = cached ? Date.now() - cached.acquiredAt : Number.POSITIVE_INFINITY;
      if (!force && cached && age < WORK_REALTIME_TOKEN_REUSE_MS) {
        setTicket(cached);
        scheduleRefresh(WORK_REALTIME_TOKEN_REFRESH_MS - age);
        return;
      }
      if (!cached || age >= WORK_REALTIME_TOKEN_VALID_MS) {
        workRealtimeTicketCache.delete(key);
        setTicket({ key, runId: "", accessToken: "", state: "connecting" });
      }
      controller?.abort();
      controller = new AbortController();
      const result = await fetchWorkRealtimeTicket(node.jobId, controller.signal);
      if (stopped || controller.signal.aborted) return;
      if (result.kind === "forbidden") {
        workRealtimeTicketCache.delete(key);
        setTicket({ key, runId: "", accessToken: "", state: "durable" });
        return;
      }
      if (result.kind === "connected") {
        const next = {
          key,
          runId: result.runId,
          accessToken: result.accessToken,
          state: "connected" as const,
          acquiredAt: Date.now(),
        };
        rememberWorkRealtimeTicket(key, next);
        setTicket(next);
        scheduleRefresh(WORK_REALTIME_TOKEN_REFRESH_MS);
        return;
      }
      const retained = workRealtimeTicketCache.get(key);
      const retainedAge = retained ? Date.now() - retained.acquiredAt : Number.POSITIVE_INFINITY;
      if (retained && retainedAge < WORK_REALTIME_TOKEN_VALID_MS) setTicket(retained);
      else setTicket({ key, runId: "", accessToken: "", state: "durable" });
      const delay = workRealtimeRetryDelay(attempt);
      const nextAttempt = attempt < WORK_REALTIME_RETRY_MS.length ? attempt + 1 : attempt;
      timer = setTimeout(() => void acquire(nextAttempt, true), delay);
    };

    void acquire(0);
    return () => {
      stopped = true;
      controller?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [enabled, key, node.jobId, node.workerRunId, recoveryRevision]);
  return enabled && ticket.key === key ? ticket : EMPTY_REALTIME_TICKET;
}

