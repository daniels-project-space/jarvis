"use client";
import { useState } from "react";
import { usePaginatedQuery } from "convex/react";
import dynamic from "next/dynamic";
import { api } from "../../../convex/_generated/api";
import { sanitizeAssistantText } from "../../lib/sanitize";
import { canSubmitICloudCalendarApproval, iCloudCalendarApprovalFailureState, iCloudCalendarApprovalButtonLabel, iCloudCalendarApprovalSuccessDetail, type ICloudCalendarApprovalCardState } from "@/lib/icloud-calendar-approval-card";
import type { Attachment } from "../MediaCard";
import { visibleTurnText, type JarvisHostContext } from "@/lib/host-context";
import { viewerFetch } from "@/lib/viewer-request";
import { isGuestViewerSession, useViewerSession } from "@/lib/viewer-session";
import { GuestSafeAttachment } from "../GuestSafeAttachment";
import type { ChatFileManifest } from "@/lib/chat-files";
import type { VoiceTurnTrace } from "@/lib/voice-turn-metrics";

export const EMBED_COMMAND_TTL_MS = 30_000;

export const MAX_PENDING_EMBED_COMMANDS = 4;

export const ThreeOrb = dynamic(() => import("../ThreeOrb"), { ssr: false });

export const TripView = dynamic(() => import("../TripView"), {
  ssr: false,
  loading: () => <div className="flex min-h-0 flex-1 items-center justify-center text-xs text-cyan">loading travel workspace…</div>,
});

export const BoardView = dynamic(() => import("../BoardView"), {
  ssr: false,
  loading: () => <div className="flex min-h-0 flex-1 items-center justify-center text-xs text-cyan">loading drawing workspace…</div>,
});

export const VisualSceneView = dynamic(() => import("../VisualSceneView"), {
  ssr: false,
  loading: () => <div className="flex min-h-0 flex-1 items-center justify-center text-xs text-cyan">assembling visual workspace…</div>,
});

export type JarvisPrefs = { reduceMotion: boolean; liveDefault: boolean };

export type LiveMicrophoneResources = {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  aecEnabled: boolean;
};

export type Msg = {
  _id: string;
  role: string;
  text: string;
  status: string;
  model?: string;
  delivery?: "foreground" | "notification";
  parentMessageId?: string;
  attachment?: Attachment;
  files?: ChatFileManifest[];
  createdAt: number;
};

export type Caption = {
  who: "you" | "jarvis";
  text: string;
  phase?: "streaming" | "ready" | "speaking";
  exiting?: boolean;
} | null;

export type StagePanel = { type: string; value: string; title?: string; updatedAt: number };

export type HostActionResult = { ok: boolean; detail?: string };

type BrowserSpeechRecognitionAlternative = { transcript?: string; confidence?: number };

type BrowserSpeechRecognitionResult = {
  readonly length: number;
  readonly isFinal?: boolean;
  readonly [index: number]: BrowserSpeechRecognitionAlternative;
};

type BrowserSpeechRecognitionEvent = {
  readonly resultIndex?: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: BrowserSpeechRecognitionResult;
  };
};

export type BrowserSpeechRecognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};

export type BrowserSpeechRecognizerConstructor = new () => BrowserSpeechRecognizer;

export type StreamingSpeechState = {
  id: string;
  scheduledChars: number;
  spokenChars: number;
  failed: boolean;
  chain: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
  pendingPrefix: string;
  pendingCaption: string;
};

export type SubmitOptions = {
  requestId?: string;
  researchReceipt?: string;
  interruptCurrent?: boolean;
  hostContext?: JarvisHostContext | null;
  voiceTrace?: VoiceTurnTrace;
};

export type LiveResearchResponse = {
  receipt: string;
  query: string;
  sources: Array<{ title: string; url: string }>;
  expiresAt: number;
};

export type LiveResearchState = {
  phase: "idle" | "researching" | "ready";
  sourceCount: number;
};

const EMBEDDED_OPERATIONAL_LOG_LINE = /^\s*(?:```(?:json|text|log)?\s*)?(?:[⚠️🚨❌]\s*)?(?:error(?:\[[^\]]+\])?:|(?:type|reference|syntax|range|network|abort|tool)[_ ]?error\b|traceback\b|npm err!|(?:stdout|stderr)\s*:|at\s+\S.*\([^)]*:\d+:\d+\)|.*:\s*error\s+TS\d+\b|\{\s*["']?(?:error|stack|code)["']?\s*:|\{\s*["']?type["']?\s*:\s*["']error["']|\[(?:error|debug|warn|info|tool)\])/i;

/** Keep implementation diagnostics in telemetry, never in the compact host UI. */
export function safeEmbeddedMessageText(args: {
  role: string;
  text: string;
  status?: string;
}): string {
  if (args.role === "user") return visibleTurnText(args.text);
  const sanitized = sanitizeAssistantText(args.text);
  const lines = sanitized.split(/\r?\n/);
  const logLine = lines.findIndex((line) => EMBEDDED_OPERATIONAL_LOG_LINE.test(line));
  const summary = (logLine >= 0 ? lines.slice(0, logLine) : lines).join("\n").trim();
  if (args.status === "error" || args.status === "failed" || logLine === 0 || !summary) {
    return "That reply hit a technical problem. Use recover or retry.";
  }
  return summary;
}

export function MessageFileBadges({ files, align = "left" }: { files?: ChatFileManifest[]; align?: "left" | "right" }) {
  if (!files?.length) return null;
  return (
    <div className={`mt-1 flex flex-wrap gap-1 ${align === "right" ? "justify-end" : "justify-start"}`} aria-label="Files used by this message">
      {files.map((file) => {
        const ready = file.status === "ready" || file.status === "stored_only";
        const storedOnly = file.status === "stored_only";
        const status = storedOnly ? "saved only" : !ready ? file.status : "";
        const title = storedOnly
          ? `${file.relativePath || file.name} — saved only; Jarvis could not inspect this file's contents.`
          : file.relativePath || file.name;
        const label = <><span aria-hidden="true">{file.mimeType.startsWith("image/") ? "▧" : "▤"}</span> <span className="max-w-40 truncate">{file.name}</span>{status && <span className={storedOnly ? "text-slate-400" : "text-amber-300"}> · {status}</span>}</>;
        return ready ? (
          <a key={file.fileId} href={`/api/files/${encodeURIComponent(file.fileId)}`} target="_blank" rel="noreferrer" className="inline-flex max-w-52 items-center gap-1 rounded-full border border-cyan/20 bg-cyan/[0.05] px-2 py-1 text-[10px] text-cyan/80 hover:border-cyan/45 hover:text-cyan" title={title}>{label}</a>
        ) : (
          <span key={file.fileId} className="inline-flex max-w-52 items-center gap-1 rounded-full border border-white/10 bg-white/[0.025] px-2 py-1 text-[10px] text-slate-400" title={title}>{label}</span>
        );
      })}
    </div>
  );
}

export function ChatHistoryArchive({ threadId }: { threadId: string }) {
  const viewerToken = useViewerSession();
  const guest = isGuestViewerSession(viewerToken);
  const { results, status, loadMore } = usePaginatedQuery(
    api.chatQueue.paginatedMessages,
    viewerToken ? { threadId, viewerToken } : "skip",
    { initialNumItems: 20 },
  );
  const rows = [...(results as Msg[])].reverse();
  return <section aria-label="Paginated chat history" className="mt-2 border-t border-white/5 pt-2">
    <div className="hud-label px-2 text-slate">current chat history</div>
    <ol className="mt-1 space-y-1 px-2">
      {rows.map((message) => <li key={message._id} data-history-message={message._id} data-parent-message={message.parentMessageId ?? undefined} className="rounded-lg border border-white/[0.05] bg-black/15 px-2 py-1.5 text-[10px] text-slate">
        <div className="font-mono text-[7px] uppercase tracking-[0.1em] text-cyan/60">{message.role}</div>
        <GuestSafeAttachment
          guest={guest}
          attachment={message.attachment}
          renderAttachment={(attachment) => <div className="truncate text-ice">{attachment.title ?? attachment.type}</div>}
        >
          <div className="line-clamp-3 whitespace-pre-wrap text-ice/85">{message.role === "user" ? visibleTurnText(message.text) : sanitizeAssistantText(message.text)}</div>
        </GuestSafeAttachment>
        {message.role === "user" && <MessageFileBadges files={message.files} />}
      </li>)}
    </ol>
    {status === "CanLoadMore" && <button type="button" onClick={() => loadMore(20)} className="mx-2 mt-2 w-[calc(100%-16px)] rounded-lg border border-cyan/20 px-2 py-1 text-[9px] text-cyan">load older messages</button>}
    {status === "LoadingMore" && <div className="px-2 py-2 text-center text-[9px] text-cyan">loading older messages…</div>}
  </section>;
}

export function ICloudCalendarApprovalCard({ token }: { token: string }) {
  const [state, setState] = useState<ICloudCalendarApprovalCardState>("ready");
  const [detail, setDetail] = useState("");

  const approve = async () => {
    if (!canSubmitICloudCalendarApproval(state)) return;
    setState("approving");
    setDetail("");
    try {
      const response = await viewerFetch("/api/icloud-calendar/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = await response.json().catch(() => ({})) as { ok?: unknown; action?: unknown; created?: unknown; error?: unknown };
      if (!response.ok || payload.ok !== true) {
        const failureState = iCloudCalendarApprovalFailureState(response.status);
        if (failureState === "expired") {
          setState(failureState);
          setDetail("This approval has expired or is no longer valid. Ask Jarvis to prepare a new event.");
          return;
        }
        throw new Error(String(payload.error ?? "iCloud Calendar approval was rejected."));
      }
      setState("completed");
      setDetail(iCloudCalendarApprovalSuccessDetail(payload.action, payload.created));
    } catch (error) {
      setState("error");
      setDetail(String(error instanceof Error ? error.message : "iCloud Calendar approval was rejected."));
    }
  };

  return (
    <div data-icloud-calendar-approval className="mt-1.5 inline-flex max-w-[88%] items-center gap-2 rounded-xl border border-cyan/30 bg-cyan/[0.06] px-3 py-2 text-xs text-ice">
      {state === "completed" ? (
        <span aria-live="polite">{detail}</span>
      ) : state === "expired" ? (
        <span aria-live="polite" className="text-amber">{detail}</span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => void approve()}
            disabled={!canSubmitICloudCalendarApproval(state)}
            className="rounded-lg border border-cyan/40 bg-cyan/10 px-2 py-1 font-medium text-cyan transition hover:bg-cyan/20 disabled:opacity-50"
          >
            {iCloudCalendarApprovalButtonLabel(state)}
          </button>
          <span aria-live="polite" className={state === "error" ? "text-amber" : "text-slate"}>
            {state === "error" ? detail : "Nothing changes until you click."}
          </span>
        </>
      )}
    </div>
  );
}

