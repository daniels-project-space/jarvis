"use client";
import { useEffect, useState } from "react";
import { parseWorkModelTier, workModelLabel } from "@/lib/work-models";
import { viewerFetch } from "@/lib/viewer-request";

export function GmailSendApprovalCard({ token }: { token: string }) {
  const [state, setState] = useState<"ready" | "sending" | "completed" | "error">("ready");
  const [detail, setDetail] = useState("");

  const approve = async () => {
    if (state !== "ready") return;
    setState("sending");
    setDetail("");
    try {
      const response = await viewerFetch("/api/gmail-send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approval: token }),
      });
      const payload = await response.json().catch(() => ({})) as { ok?: unknown; status?: unknown; error?: unknown };
      if (!response.ok || payload.ok !== true || payload.status !== "sent") {
        throw new Error(String(payload.error ?? "Gmail send approval was rejected."));
      }
      setState("completed");
      setDetail("Sent the approved Gmail draft.");
    } catch (error) {
      setState("error");
      setDetail(String(error instanceof Error ? error.message : "Gmail send approval was rejected."));
    }
  };

  return (
    <div data-gmail-send-approval className="mt-1.5 inline-flex max-w-[88%] items-center gap-2 rounded-xl border border-amber/30 bg-amber/[0.06] px-3 py-2 text-xs text-ice">
      {state === "completed" ? (
        <span aria-live="polite">{detail}</span>
      ) : (
        <>
          <button
            type="button"
            onClick={() => void approve()}
            disabled={state === "sending"}
            className="rounded-lg border border-amber/40 bg-amber/10 px-2 py-1 font-medium text-amber transition hover:bg-amber/20 disabled:opacity-50"
          >
            {state === "sending" ? "sending…" : "Send approved email"}
          </button>
          <span aria-live="polite" className={state === "error" ? "text-amber" : "text-slate"}>
            {state === "error" ? detail : "This sends only the Gmail draft you reviewed."}
          </span>
        </>
      )}
    </div>
  );
}

// One speaking tab per Daniel — everyone else stays quiet (voice election).
export function clientId(): string {
  try {
    let id = sessionStorage.getItem("jarvis_client");
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem("jarvis_client", id);
    }
    return id;
  } catch {
    return "anon";
  }
}

const LIVE_LEASE_SEQUENCE_KEY = "jarvis_live_lease_sequence";

let fallbackLiveLeaseSequence = 0;

export function createLiveRemoteLease() {
  const now = Date.now() * 1_000;
  try {
    const stored = Number(sessionStorage.getItem(LIVE_LEASE_SEQUENCE_KEY));
    const previous = Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
    const sequence = Math.max(now, fallbackLiveLeaseSequence + 1, previous + 1);
    sessionStorage.setItem(LIVE_LEASE_SEQUENCE_KEY, String(sequence));
    fallbackLiveLeaseSequence = sequence;
    return {
      id: globalThis.crypto?.randomUUID?.() ?? `live-${sequence.toString(36)}-${Math.random().toString(36).slice(2)}`,
      sequence,
    };
  } catch {
    const sequence = Math.max(now, fallbackLiveLeaseSequence + 1);
    fallbackLiveLeaseSequence = sequence;
    return {
      id: `live-${sequence.toString(36)}-${Math.random().toString(36).slice(2)}`,
      sequence,
    };
  }
}

// Minimal, safe markdown for result panels: escape everything, then linkify
// [title](url) + headers + bold. No raw HTML ever passes through.
export function mdToHtml(src: string): string {
  const esc = src.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer" class="text-cyan underline decoration-cyan/40 hover:decoration-cyan">$1</a>')
    .replace(/^###? (.+)$/gm, '<div class="mb-2 mt-1 text-base font-semibold text-ice">$1</div>')
    .replace(/^(\d+)\. (.*)$/gm, '<span class="text-cyan/70">$1.</span> $2')
    .replace(/^[-•] (.*)$/gm, '<span class="text-cyan/70">›</span> $1')
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br/>");
}

export function Clock() {
  const [now, setNow] = useState("");
  useEffect(() => {
    const f = () =>
      setNow(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    f();
    const t = setInterval(f, 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="font-mono text-xs tabular-nums text-slate">{now}</span>;
}

export function ModelBadge({ model }: { model?: string | null }) {
  if (!model) return null;
  const tier = parseWorkModelTier(model);
  const c =
    tier === "sol"
      ? "text-purple-300"
      : tier === "luna"
        ? "text-slate"
        : model === "live"
          ? "text-cyan"
          : "text-sky-300";
  const label = tier ? `Codex · ${workModelLabel(tier)}` : model;
  return <span className={`hud-label !text-[9px] ${c}`}>{label}</span>;
}

// Ambient arc-reactor HUD ring — concentric SVG rings (a segmented outer ring,
// a counter-rotating scanner, radial ticks) framing the orb when the stage is
// clear. Subtle by default; brightens when JARVIS is engaged.
// A calculation, shown big: the expression small on top, the answer huge.
export function CalcView({ w }: { w: any }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      {w.label && <div className="hud-label !text-cyan">{w.label}</div>}
      <div className="font-mono text-lg text-slate">{w.expression}</div>
      <div className="h-px w-24 bg-gradient-to-r from-transparent via-cyan/40 to-transparent" />
      <div className="font-display text-6xl font-bold tracking-tight text-ice md:text-7xl" style={{ textShadow: "0 0 40px rgba(0,255,136,0.25)" }}>
        {w.result}
      </div>
    </div>
  );
}

// Options panel — a frosted-glass sheet dropping from the top right. Voice lane,
// speaking voice, motion, and a manual mood override.
export const OPTION_MOODS: { k: string; c: string }[] = [
  { k: "calm", c: "#00ff88" }, { k: "focused", c: "#4a9eed" }, { k: "dreamy", c: "#9775fa" },
  { k: "warm", c: "#ffb454" }, { k: "tender", c: "#ff9ec4" }, { k: "playful", c: "#ff7ad9" },
  { k: "curious", c: "#33e0d0" }, { k: "serious", c: "#8fa3bd" }, { k: "excited", c: "#ff5470" },
];

