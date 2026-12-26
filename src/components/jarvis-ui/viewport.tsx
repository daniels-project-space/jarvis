"use client";
import { useEffect, useRef, useState } from "react";
import { CanvasView, LaunchView, PdfView, CreationsView, TravelLibraryView, StructuredListView, GoalModeLauncherView, DocView } from "../Views";
import { PrivateVideoPlayer } from "../PrivateVideoPlayer";
import { resolvePanelRoute } from "@/lib/panel-contract";
import { SPOKEN_CAPTION_TEXT_CLASS } from "@/lib/spoken-caption-layout";
import { SiteView, WidgetView } from "./mac-setup-widget";
import { BoardView, TripView, VisualSceneView } from "./safe-embedded-message-text";
import type { Caption, LiveResearchState } from "./safe-embedded-message-text";
import { mdToHtml } from "./gmail-send-approval-card";

export function Viewport({
  panel,
  onClose,
  onMinimize,
  full,
  onToggleFull,
}: {
  panel: { type: string; value: string; title?: string };
  onClose: () => void;
  onMinimize: () => void;
  full: boolean;
  onToggleFull: () => void;
}) {
  const route = resolvePanelRoute(panel);
  return (
    <div
      data-jarvis-panel-frame
      data-panel-presentation={route.presentation}
      className="@container materialize frost-shell relative flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden rounded-2xl"
    >
      <div className="flex items-center justify-between border-b border-white/8 px-3 py-2">
        <span className="hud-label truncate !text-cyan-dim">{panel.title ?? panel.type}</span>
        <span className="flex shrink-0 gap-1">
          <button onClick={onToggleFull} className="hud-label rounded px-2 py-1 hover:text-cyan" title={full ? "shrink" : "full screen"}>
            {full ? "◱ shrink" : "⛶ expand"}
          </button>
          <button onClick={onMinimize} className="hud-label rounded px-2 py-1 hover:text-cyan" title="fold away, keep handy">
            ▾ orb
          </button>
          <button onClick={onClose} className="hud-label rounded px-2 py-1 hover:text-cyan">
            close
          </button>
        </span>
      </div>
      {route.renderer === "site" ? (
        <SiteView url={panel.value} />
      ) : route.renderer === "widget" ? (
        <WidgetView value={panel.value} />
      ) : route.renderer === "canvas" ? (
        <CanvasView value={panel.value} />
      ) : route.renderer === "trip" ? (
        <TripView value={panel.value} />
      ) : route.renderer === "doc" ? (
        <DocView value={panel.value} />
      ) : route.renderer === "launch" ? (
        <LaunchView value={panel.value} />
      ) : route.renderer === "pdf" ? (
        <PdfView url={panel.value} title={panel.title} />
      ) : route.renderer === "creations" ? (
        <CreationsView value={panel.value} />
      ) : route.renderer === "travel" ? (
        <TravelLibraryView />
      ) : route.renderer === "fleet" ? (
        <GoalModeLauncherView />
      ) : route.renderer === "board" ? (
        <BoardView value={panel.value} />
      ) : route.renderer === "scene" ? (
        <VisualSceneView value={panel.value} />
      ) : route.renderer === "private_video" ? (
        <PrivateVideoPlayer url={panel.value} title={panel.title} />
      ) : route.renderer === "iframe" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <iframe
            src={panel.value}
            className={`w-full flex-1 ${panel.type === "video" ? "bg-black" : "bg-white"}`}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
            allow="autoplay; encrypted-media; picture-in-picture"
          />
        </div>
      ) : route.renderer === "image" ? (
        <img src={panel.value} alt={panel.title ?? ""} className="h-full min-h-0 w-full max-w-full flex-1 object-contain" />
      ) : route.renderer === "code" ? (
        <pre className="scrollbar-thin min-h-0 flex-1 overflow-auto whitespace-pre p-4 font-mono text-xs leading-relaxed text-cyan/90">
          {panel.value}
        </pre>
      ) : route.renderer === "list" ? (
        <StructuredListView value={panel.value} />
      ) : (
        <div
          className="scrollbar-thin min-h-0 flex-1 overflow-auto p-4 text-sm leading-relaxed text-ice"
          dangerouslySetInnerHTML={{ __html: mdToHtml(panel.value) }}
        />
      )}
    </div>
  );
}

// The video window: ONE iframe that never remounts (playback survives), whose
// geometry morphs between "fill the stage, 16:9" and "picture-in-picture pill"
// with a smooth animated transition.
export function VideoDock({
  panel,
  pip,
  setPip,
  onClose,
  stageRef,
  iframeRef,
}: {
  panel: { value: string; title?: string };
  pip: boolean;
  setPip: (v: boolean) => void;
  onClose: () => void;
  stageRef: React.RefObject<HTMLDivElement | null>;
  iframeRef: React.MutableRefObject<HTMLIFrameElement | null>;
}) {
  const [rect, setRect] = useState<{ t: number; l: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const upd = () => {
      const el = stageRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setRect((p) => (p && Math.abs(p.t - r.top) < 1 && Math.abs(p.l - r.left) < 1 && Math.abs(p.w - r.width) < 1 && Math.abs(p.h - r.height) < 1 ? p : { t: r.top, l: r.left, w: r.width, h: r.height }));
    };
    upd();
    const ro = new ResizeObserver(upd);
    if (stageRef.current) ro.observe(stageRef.current);
    window.addEventListener("resize", upd);
    window.addEventListener("scroll", upd, true);
    const iv = setInterval(upd, 300); // track the chat-collapse animation
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", upd);
      window.removeEventListener("scroll", upd, true);
      clearInterval(iv);
    };
  }, [stageRef]);
  if (!rect) return null;
  // PiP pins inside the stage's bottom-right corner — never over the chat.
  const style: React.CSSProperties = pip
    ? (() => { const w = Math.min(356, window.innerWidth - 24); return { top: Math.max(8, rect.t + rect.h - 252), left: Math.max(8, rect.l + rect.w - w - 16), width: w, height: Math.round((w * 9) / 16) + 40 }; })()
    : { top: rect.t + 4, left: rect.l + 4, width: rect.w - 8, height: rect.h - 8 };
  return (
    <div className="glass fixed z-40 flex flex-col overflow-hidden rounded-2xl shadow-2xl transition-all duration-500 ease-in-out" style={style}>
      <div className="flex items-center justify-between border-b border-white/5 px-3 py-1.5">
        <span className="hud-label truncate !text-cyan-dim">{panel.title ?? "video"}</span>
        <span className="flex shrink-0 gap-1">
          <button onClick={() => setPip(!pip)} className="hud-label rounded px-2 py-0.5 hover:text-cyan" title={pip ? "back to the big screen" : "shrink to mini player"}>
            {pip ? "⛶ big" : "▾ mini"}
          </button>
          <button onClick={onClose} className="hud-label rounded px-2 py-0.5 hover:text-red-300" title="close video">
            ✕
          </button>
        </span>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center bg-black">
        <iframe
          ref={iframeRef}
          src={panel.value}
          className="block"
          style={{ aspectRatio: "16/9", height: "100%", width: "auto", maxWidth: "100%" }}
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
          allow="autoplay; encrypted-media; picture-in-picture"
          allowFullScreen
        />
      </div>
    </div>
  );
}

// The spoken caption. Short text just shows; a long reply that overflows the
// field scrolls top→bottom over the narration's estimated duration (teleprompter),
// so Daniel can read along with the voice instead of it clipping.
export function SpokenCaption({ caption }: { caption: NonNullable<Caption> }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || caption.exiting) return;
    el.scrollTop = 0;
    if (caption.phase === "streaming") {
      // Follow the newest streamed words without repeatedly restarting the
      // narration animation from the top.
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
      return;
    }
    if (caption.phase !== "speaking") return;
    const overflow = el.scrollHeight - el.clientHeight;
    if (overflow <= 4) return; // fits — no scroll
    // pace to the narration: ~2.7 spoken words/sec, with a lead-in and tail so it
    // doesn't start or finish jammed against an edge
    const words = caption.text.trim().split(/\s+/).length;
    const durMs = Math.max(1800, (words / 2.7) * 1000);
    const lead = 550, tail = 800;
    let raf = 0, start = 0;
    const step = (ts: number) => {
      if (!start) start = ts;
      const t = ts - start;
      const p = Math.min(1, Math.max(0, (t - lead) / Math.max(1, durMs - lead - tail)));
      el.scrollTop = overflow * p;
      if (t < durMs) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [caption.text, caption.phase, caption.exiting]);
  return (
    <div
      ref={boxRef}
      data-jarvis-caption
      data-caption-phase={caption.phase ?? "ready"}
      className={`${caption.exiting ? "cap-fade-out" : "cap-bloom"} max-h-[24vh] max-w-[min(780px,86%)] overflow-hidden text-center ${SPOKEN_CAPTION_TEXT_CLASS} ${caption.who === "you" ? "text-amber" : "text-ice"}`}
    >
      {caption.text}
    </div>
  );
}

export function LiveResearchIndicator({ state }: { state: LiveResearchState }) {
  if (state.phase === "idle") return null;
  const ready = state.phase === "ready";
  return (
    <div
      data-jarvis-live-research={state.phase}
      className="glass flex items-center gap-2 rounded-full border border-cyan/20 px-3 py-1.5 font-mono text-[9px] uppercase tracking-[0.12em] text-cyan shadow-[0_0_28px_rgba(34,211,238,0.12)]"
      aria-live="polite"
    >
      <span className={`h-1.5 w-1.5 rounded-full ${ready ? "bg-emerald-300" : "animate-pulse bg-cyan"}`} aria-hidden="true" />
      {ready
        ? `${state.sourceCount} source${state.sourceCount === 1 ? "" : "s"} ready`
        : "checking sources while you finish"}
    </div>
  );
}

type VoiceActionPresentation = {
  action: "interrupt" | "toggle-live" | "finish-recording";
  ariaLabel: string;
  title: string;
  label: string;
  glyph: string;
  tone: "idle" | "connecting" | "listening" | "recording" | "interrupt";
};

/**
 * Every composer has one voice affordance. The action follows the actual
 * capture/playback state rather than making Daniel choose between two related
 * microphone buttons whose ownership can change underneath him.
 */
export function voiceActionPresentation(args: {
  live: "off" | "connecting" | "live";
  recording: boolean;
  speaking: boolean;
}): VoiceActionPresentation {
  if (args.speaking) {
    return { action: "interrupt", ariaLabel: "Interrupt Jarvis", title: "Stop Jarvis speaking", label: "hush", glyph: "■", tone: "interrupt" };
  }
  if (args.live === "connecting") {
    return { action: "toggle-live", ariaLabel: "Cancel Jarvis voice connection", title: "Cancel voice connection", label: "connecting", glyph: "…", tone: "connecting" };
  }
  if (args.live === "live") {
    return { action: "toggle-live", ariaLabel: "Stop Jarvis live listening", title: "Stop live listening", label: "listening", glyph: "●", tone: "listening" };
  }
  if (args.recording) {
    return { action: "finish-recording", ariaLabel: "Finish recording your voice message", title: "Finish recording", label: "done", glyph: "■", tone: "recording" };
  }
  return { action: "toggle-live", ariaLabel: "Start Jarvis live listening", title: "Start live voice", label: "voice", glyph: "●", tone: "idle" };
}

