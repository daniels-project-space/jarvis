"use client";
import { useState } from "react";
import { clientMutation } from "@/lib/client-mutation";
import { viewerFetch } from "@/lib/viewer-request";
import { PanelUnavailable } from "./panel-unavailable";
import type { CNode } from "./cnode";

/* ---------------------------------- briefing 2.0 ---------------------------------- */

export function Briefing2View({ value }: { value: string }) {
  let w: any = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  if (!w) return <PanelUnavailable label="briefing" />;
  const tick = (text: string) => {
    setTicked((t) => new Set(t).add(text));
    void viewerFetch("/api/tools", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "todo_done", args: { match: text.slice(0, 60) } }),
    });
  };
  const toPct = (hhmm: string) => {
    const [h, m] = String(hhmm).split(":").map(Number);
    return Math.max(0, Math.min(100, (((h || 12) + (m || 0) / 60 - 7) / 15) * 100));
  };
  // Clustered movements used to stack on top of each other: place each card in
  // the first of four vertical slots with >=14% of horizontal clearance.
  const marks = [...(w.rentals ?? [])]
    .map((r: any) => ({ ...r, pct: toPct(r.time) }))
    .sort((a: any, b: any) => a.pct - b.pct);
  const slotLast = [-99, -99, -99, -99];
  const SLOT_TOP = ["-56px", "20px", "-116px", "78px"];
  for (const m of marks) {
    let best = 0, bestGap = -Infinity;
    for (let sl = 0; sl < 4; sl++) {
      const gap = m.pct - slotLast[sl];
      if (gap >= 14) { best = sl; bestGap = Infinity; break; }
      if (gap > bestGap) { bestGap = gap; best = sl; }
    }
    slotLast[best] = m.pct;
    m.slot = best;
  }
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-2xl font-semibold text-ice">{w.date}</div>
            {w.wealth != null && <div className="text-xs text-slate">net worth ≈ £{Number(w.wealth).toLocaleString("en-GB")}</div>}
          </div>
          {w.weather && (
            <div className="tile flex items-center gap-3 px-4 py-2.5">
              <span className="text-4xl">{w.weather.icon}</span>
              <div>
                <div className="text-2xl font-semibold text-ice">{w.weather.temp}°</div>
                <div className="text-[10px] text-slate">{w.weather.location ? `${w.weather.location} · ` : ""}{w.weather.desc}</div>
              </div>
              <div className="ml-2 hidden gap-1 sm:flex">
                {(w.weather.hours ?? []).map((h: any, i: number) => (
                  <div key={i} className="flex flex-col items-center px-1 text-[9px] text-slate">
                    <span>{h.h}</span>
                    <span className="text-sm">{h.icon}</span>
                    <span className="text-ice">{h.t}°</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="tile rise p-4 pb-2">
          <div className="hud-label mb-[132px]">rentals today · {w.awayCount} out</div>
          <div className="relative mx-2 mb-[128px] h-1 rounded-full bg-gradient-to-r from-white/5 via-white/15 to-white/5">
            {["07", "10", "13", "16", "19", "22"].map((h, i) => (
              <span key={h} className="absolute top-3 -translate-x-1/2 text-[9px] text-slate/70" style={{ left: `${(i / 5) * 100}%` }}>
                {h}:00
              </span>
            ))}
            {marks.map((r: any, i: number) => (
              <div key={i} className="absolute -translate-x-1/2" style={{ left: `${r.pct}%`, top: SLOT_TOP[r.slot ?? 0] }}>
                <span
                  className={`absolute left-1/2 h-2 w-2 -translate-x-1/2 rounded-full ${r.kind === "pickup" ? "bg-amber" : "bg-sky-400"}`}
                  style={(r.slot ?? 0) % 2 === 0 ? { bottom: "-14px" } : { top: "-14px" }}
                />
                <div className={`tile w-max max-w-[150px] px-2.5 py-1.5 text-center ${r.kind === "pickup" ? "!border-amber/40" : ""}`}>
                  <div className={`text-[9px] font-semibold uppercase tracking-widest ${r.kind === "pickup" ? "text-amber" : "text-sky-300"}`}>
                    {r.kind} · {r.time}
                  </div>
                  <div className="truncate text-[11px] text-ice">{r.name}</div>
                </div>
              </div>
            ))}
            {!marks.length && <div className="absolute inset-x-0 -top-8 text-center text-xs text-slate">no movements today</div>}
          </div>
        </div>

        <div className="grid gap-4 @min-[620px]:grid-cols-2">
          <div className="tile rise p-4" style={{ animationDelay: "60ms" }}>
            <div className="hud-label mb-2">picked for today</div>
            <div className="space-y-2">
              {(w.todos ?? []).map((t: any, i: number) => {
                const done = ticked.has(t.text);
                return (
                  <div key={i} className="flex items-start gap-2.5">
                    <button
                      onClick={() => !done && tick(t.text)}
                      className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border text-xs transition-all ${
                        done ? "border-cyan bg-cyan text-black" : "border-white/20 hover:border-cyan/60"
                      }`}
                    >
                      {done ? "✓" : ""}
                    </button>
                    <div className="min-w-0">
                      <div className={`text-[13px] leading-snug ${done ? "text-slate line-through" : "text-ice"}`}>{t.text}</div>
                      {t.why && <div className="text-[10px] text-cyan/70">{t.why}</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="space-y-4">
            <div className="tile rise p-4" style={{ animationDelay: "120ms" }}>
              <div className="hud-label mb-2">coming up</div>
              {(w.calendar ?? []).length ? (
                (w.calendar ?? []).map((e: any, i: number) => (
                  <div key={i} className="flex items-baseline justify-between gap-2 py-1 text-[13px]">
                    <span className="truncate text-ice">{e.title}</span>
                    <span className="shrink-0 text-[11px] text-cyan/80">{e.when}</span>
                  </div>
                ))
              ) : (
                <div className="text-xs text-slate">calendar clear</div>
              )}
            </div>
            <div className="hud-label mb-1">markets</div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {(w.markets ?? []).map((r: any, i: number) => {
                const sp: number[] = Array.isArray(r.spark) ? r.spark : [];
                const min = Math.min(...sp), max = Math.max(...sp);
                // taller chart — the graph is always expanded in the briefing
                const pts = sp.map((v, j) => `${(j / (sp.length - 1)) * 100},${47 - ((v - min) / (max - min || 1)) * 42}`).join(" ");
                const up = r.change >= 0;
                return (
                  <div key={i} className="tile rise flex flex-col px-3.5 py-3" style={{ animationDelay: `${160 + i * 50}ms` }}>
                    <div className="flex items-baseline justify-between">
                      <span className="hud-label !text-[10px]">{r.label}</span>
                      <span className={`text-[11px] ${up ? "text-emerald-400" : "text-red-400"}`}>
                        {up ? "▲" : "▼"} {Math.abs(r.change)}%
                      </span>
                    </div>
                    <div className="mt-0.5 text-lg font-semibold text-ice">
                      {r.unit}
                      {Number(r.price).toLocaleString("en-US")}
                    </div>
                    {sp.length > 1 ? (
                      <svg viewBox="0 0 100 48" preserveAspectRatio="none" className="mt-2 h-20 w-full">
                        <defs>
                          <linearGradient id={`spk${i}`} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={up ? "rgba(52,211,153,0.28)" : "rgba(248,113,113,0.28)"} />
                            <stop offset="100%" stopColor="rgba(0,0,0,0)" />
                          </linearGradient>
                        </defs>
                        <polyline points={`0,48 ${pts} 100,48`} fill={`url(#spk${i})`} stroke="none" />
                        <polyline points={pts} fill="none" stroke={up ? "#34d399" : "#f87171"} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
                      </svg>
                    ) : (
                      <div className="mt-2 flex h-20 items-center justify-center text-[10px] text-slate/60">no chart data</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------- video selection list ---------------------------------- */

export function VideoListView({ value }: { value: string }) {
  let w: { query: string; items: { id: string; title: string; channel: string; length: string }[] } | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  const setPanel = (args: Record<string, unknown>) => clientMutation("ui:setPanel", args);
  if (!w) return <PanelUnavailable label="video list" />;
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-3">
      <div className="hud-label mb-2">youtube · {w.query}</div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {w.items.map((v) => (
          <button
            key={v.id}
            onClick={() =>
              // tap = load it READY to watch (paused) — nothing autoplays
              void setPanel({ type: "video", value: `https://www.youtube.com/embed/${v.id}?enablejsapi=1&rel=0`, title: v.title })
            }
            className="card-lift glass group overflow-hidden rounded-xl text-left"
            title={v.title}
          >
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`https://img.youtube.com/vi/${v.id}/mqdefault.jpg`} alt="" className="aspect-video w-full object-cover" />
              <span className="absolute bottom-1.5 right-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] text-ice">{v.length}</span>
              <span className="absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100">
                <span className="grid h-11 w-11 place-items-center rounded-full bg-cyan/90 pl-0.5 text-lg text-black">▶</span>
              </span>
            </div>
            <div className="p-2">
              <div className="line-clamp-2 text-xs leading-snug text-ice">{v.title}</div>
              <div className="hud-label mt-1 !text-[8px]">{v.channel}</div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

export type CEdge = { from: string; to: string; label?: string };

export const NODE_COLOR: Record<string, string> = {
  green: "#00ff88",
  amber: "#ffb454",
  blue: "#5cc8ff",
  pink: "#ff7ad9",
  slate: "#8fa3bd",
};

export function nodeHeight(n: CNode): number {
  let h = 44;
  if (n.detail) h += 16;
  if (n.image) h += 92;
  if (n.rows?.length) h += 12 + n.rows.length * 17;
  return h;
}

