"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { deriveOrbVisual, type OrbMotionFrame } from "@/lib/orb-motion";
import { macShortcutUrl } from "@/lib/mac-shortcut";
import { WidgetView } from "./mac-setup-widget";

// Ambient arc-reactor ring. Stays mounted and eases WITH the orb: when the orb
// glides aside for an overlay, the ring shrinks toward it and fades; when the
// orb returns to centre, the ring blooms back. Never unmounts (that was the
// abrupt pop). `active` brightens it while JARVIS is engaged.
export function ReactorRing({
  active,
  aside,
  hidden,
  motionRef,
  reduceMotion,
}: {
  active: boolean;
  aside: boolean;
  hidden: boolean;
  motionRef: { current: OrbMotionFrame };
  reduceMotion: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<SVGGElement>(null);
  const firstStopRef = useRef<SVGStopElement>(null);
  const middleStopRef = useRef<SVGStopElement>(null);
  const lastStopRef = useRef<SVGStopElement>(null);
  const ticks = useMemo(
    () =>
      Array.from({ length: 60 }, (_, i) => {
        const a = (i / 60) * Math.PI * 2;
        const r1 = 232, r2 = i % 5 === 0 ? 214 : 223;
        return { x1: 250 + r1 * Math.cos(a), y1: 250 + r1 * Math.sin(a), x2: 250 + r2 * Math.cos(a), y2: 250 + r2 * Math.sin(a), major: i % 5 === 0 };
      }),
    [],
  );
  const initialVisual = deriveOrbVisual(motionRef.current, reduceMotion);
  const opacity = hidden ? 0 : (active ? 0.52 : 0.24) * (1 - 0.38 * initialVisual.aside);
  useEffect(() => {
    const ring = ringRef.current;
    const container = containerRef.current;
    if (!ring || !container) return;
    let frame = 0;
    const paint = () => {
      const motion = motionRef.current;
      const visual = deriveOrbVisual(motion, reduceMotion);
      ring.style.transform = visual.rotation ? `rotate(${visual.rotation}rad)` : "none";
      // The ring reads the orb's own eased aside value instead of running a
      // second CSS clock. Translation, scale, colour and rotation therefore
      // cannot lag behind or snap in a different direction.
      container.style.transform = `translateX(${visual.translateXPercent}%) translateY(-4.5%) scale(${visual.scale})`;
      container.style.opacity = String(hidden ? 0 : (active ? 0.52 : 0.24) * (1 - 0.38 * visual.aside));
      firstStopRef.current?.setAttribute("stop-color", visual.color);
      middleStopRef.current?.setAttribute("stop-color", visual.accent);
      lastStopRef.current?.setAttribute("stop-color", visual.color);
      // Reduced motion freezes rotation but still follows the orb's slowly
      // changing conversation colour.
      frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [active, hidden, motionRef, reduceMotion]);
  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 grid place-items-center will-change-transform"
      style={{ opacity, transform: `translateX(${initialVisual.translateXPercent}%) translateY(-4.5%) scale(${initialVisual.scale})` }}
    >
      <svg viewBox="0 0 500 500" className="h-[min(82vmin,760px)] w-[min(82vmin,760px)]">
        <defs>
          <linearGradient id="jarvis-orb-gradient" x1="65" y1="65" x2="435" y2="435" gradientUnits="userSpaceOnUse">
            <stop ref={firstStopRef} offset="0" stopColor="#00ff88" />
            <stop ref={middleStopRef} offset="0.48" stopColor="#8affc5" />
            <stop ref={lastStopRef} offset="1" stopColor="#00ff88" />
          </linearGradient>
        </defs>
        <g
          ref={ringRef}
          fill="none"
          stroke="url(#jarvis-orb-gradient)"
          style={{ transformBox: "fill-box", transformOrigin: "center", willChange: reduceMotion ? undefined : "transform" }}
        >
          <circle cx="250" cy="250" r="244" strokeWidth="1" strokeOpacity="0.25" strokeDasharray="40 20" />
          <circle cx="250" cy="250" r="200" strokeWidth="1.5" strokeOpacity="0.18" />
          <path d="M250 62 A188 188 0 0 1 438 250" strokeWidth="2" strokeOpacity="0.75" strokeLinecap="round" />
          <path d="M250 438 A188 188 0 0 1 62 250" strokeWidth="1.2" strokeOpacity="0.38" strokeLinecap="round" />
          <g strokeOpacity="0.35">
            {ticks.map((t, i) => (
              <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} strokeWidth={t.major ? 1.6 : 0.8} strokeOpacity={t.major ? 0.5 : 0.28} />
            ))}
          </g>
          <circle cx="250" cy="250" r="170" strokeWidth="1" strokeOpacity="0.12" strokeDasharray="2 8" />
        </g>
      </svg>
    </div>
  );
}

// Animated count-up for KPI tiles.
export function CountUp({ value, prefix = "", suffix = "" }: { value: number; prefix?: string; suffix?: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / 900);
      setN(Math.round(value * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <span>
      {prefix}
      {n.toLocaleString("en-GB")}
      {suffix}
    </span>
  );
}

// Live countdown ring — chimes and glows when done.
export function TimerWidget({ w }: { w: any }) {
  const [left, setLeft] = useState(() => Math.max(0, w.until - Date.now()));
  const chimed = useRef(false);
  useEffect(() => {
    const t = setInterval(() => {
      const l = Math.max(0, w.until - Date.now());
      setLeft(l);
      if (l === 0 && !chimed.current) {
        chimed.current = true;
        import("../../lib/wakeword").then((m) => {
          m.chime();
          setTimeout(m.chime, 500);
          setTimeout(m.chime, 1000);
        });
      }
    }, 250);
    return () => clearInterval(t);
  }, [w.until]);
  const total = Math.max(1, w.total ?? 1);
  const p = Math.min(1, Math.max(0, left / total));
  const R = 84;
  const C = 2 * Math.PI * R;
  const mm = Math.floor(left / 60000);
  const ss = Math.floor((left % 60000) / 1000);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6">
      <div className="hud-label">{w.label}</div>
      <div className={`relative ${left === 0 ? "animate-pulse" : ""}`}>
        <svg width="200" height="200" viewBox="0 0 200 200">
          <circle cx="100" cy="100" r={R} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="8" />
          <circle
            cx="100" cy="100" r={R} fill="none"
            stroke="var(--cyan)" strokeWidth="8" strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={C * (1 - p)}
            transform="rotate(-90 100 100)"
            style={{ transition: "stroke-dashoffset 0.25s linear" }}
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center font-mono text-4xl tabular-nums text-ice">
          {left === 0 ? "done" : `${mm}:${String(ss).padStart(2, "0")}`}
        </div>
      </div>
      {left === 0 && <div className="text-sm text-cyan">Time, sir.</div>}
    </div>
  );
}

// A demoted panel bobbing beside the orb: real mini preview inside (scaled
// live widget / thumbnail / titled chip — never a bare glyph), tap to restore,
// drag left off-screen to dismiss (mobile-friendly).
export function OrbitBubble({
  b, delay, onOpen, onDismiss,
}: {
  b: { type: string; value: string; title?: string };
  delay: number;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const [dx, setDx] = useState(0);
  const startX = useRef<number | null>(null);
  const dragging = useRef(false);
  const yt = b.type === "video" ? (b.value.match(/embed\/([\w-]{11})/)?.[1] ?? null) : null;
  const isImg = b.type === "image";
  const GLYPH: Record<string, string> = { trip: "🌍", board: "🎨", canvas: "🕸", pdf: "📕", fleet: "🚀", site: "🌐", url: "🌐" };
  return (
    <div
      className={`bob group relative ${dx === 0 ? "transition-all duration-300" : ""}`}
      style={{ animationDelay: `${delay}s`, transform: dx ? `translateX(${dx}px)` : undefined, opacity: dx ? Math.max(0.15, 1 - Math.abs(dx) / 90) : undefined }}
    >
      <button
        onClick={(e) => {
          e.stopPropagation();
          onDismiss();
        }}
        className="absolute -right-0.5 -top-0.5 z-10 grid h-5 w-5 place-items-center rounded-full bg-black/85 text-[9px] text-slate ring-1 ring-white/25 transition hover:text-red-300 hover:ring-red-400/50"
        title="close"
      >
        ✕
      </button>
      <button
      onPointerDown={(e) => {
        startX.current = e.clientX;
        dragging.current = false;
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (startX.current == null) return;
        const d = e.clientX - startX.current;
        if (Math.abs(d) > 6) dragging.current = true;
        setDx(d);
      }}
      onPointerUp={() => {
        if (startX.current == null) return;
        startX.current = null;
        if (Math.abs(dx) > 52) onDismiss();
        else setDx(0);
        setTimeout(() => (dragging.current = false), 0);
      }}
      onPointerCancel={() => {
        startX.current = null;
        setDx(0);
        dragging.current = false;
      }}
      onClick={() => {
        if (!dragging.current) onOpen();
      }}
      className="glass relative block h-16 w-16 overflow-hidden rounded-full !border-cyan/30 shadow-xl transition-transform duration-300 hover:scale-110 hover:!border-cyan/70"
      style={{ touchAction: "pan-y" }}
      title={`${b.title ?? b.type} — drag away or ✕ to dismiss`}
    >
      {yt ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`https://img.youtube.com/vi/${yt}/mqdefault.jpg`} alt="" className="h-full w-full object-cover" />
      ) : isImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={b.value} alt="" className="h-full w-full object-cover" />
      ) : b.type === "widget" ? (
        <span className="pointer-events-none absolute left-1/2 top-1/2 block h-[240px] w-[240px] origin-center -translate-x-1/2 -translate-y-1/2 scale-[0.27] overflow-hidden rounded-2xl bg-[#0b1220]">
          <span className="flex h-full w-full flex-col">
            <WidgetView value={b.value} />
          </span>
        </span>
      ) : (
        <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-[#152238] to-[#0a1220] px-1.5 text-center">
          <span className="text-sm leading-none">{GLYPH[b.type] ?? "📄"}</span>
          <span className="line-clamp-2 max-w-full text-[7px] leading-tight text-ice/90">{b.title ?? b.type}</span>
        </span>
      )}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-black/70 px-1 py-0.5 text-center text-[8px] text-ice opacity-0 transition group-hover:opacity-100">
        {b.title ?? b.type}
      </span>
      </button>
    </div>
  );
}

export function MacShortcutAction({ w }: { w: any }) {
  const name = String(w.shortcut ?? "").trim();
  const input = String(w.input ?? "").trim();
  const url = macShortcutUrl(name, input);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="hud-label !text-cyan">Mac action ready · approval required</div>
      <div className="text-2xl font-semibold text-ice">{name || "Apple Shortcut"}</div>
      {input && <div className="glass max-w-lg rounded-xl px-4 py-3 text-sm text-slate">{input}</div>}
      {w.reason && <div className="max-w-lg text-xs leading-relaxed text-slate">{String(w.reason)}</div>}
      <a
        href={url}
        className="rounded-xl bg-cyan/15 px-6 py-3 text-sm font-medium text-cyan ring-1 ring-cyan/50 transition hover:bg-cyan/25"
      >
        Run on this Mac
      </a>
      <div className="max-w-md text-[10px] leading-relaxed text-slate/75">
        Jarvis never opens this link automatically. macOS runs it only after you click and only if that named Shortcut exists.
      </div>
    </div>
  );
}

