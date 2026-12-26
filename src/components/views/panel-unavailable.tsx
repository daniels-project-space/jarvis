"use client";
import { useState } from "react";
import { viewerFetch } from "@/lib/viewer-request";

// The richer panel views: frosted-glass calendar, live mind-map canvas,
// app launcher, PDF viewer, creations library.

export function PanelUnavailable({ label = "panel" }: { label?: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_50%_35%,rgba(0,255,136,.08),transparent_38%)] p-8 text-center">
      <div className="grid h-12 w-12 place-items-center rounded-2xl border border-cyan/20 bg-cyan/[0.06] text-xl text-cyan">✦</div>
      <div className="text-sm font-medium text-ice">This {label} could not be rendered safely.</div>
      <div className="max-w-sm text-xs leading-relaxed text-slate">Close it and ask Jarvis to recreate the view. The underlying data was not shown as raw code.</div>
    </div>
  );
}

/* ---------------------------------- calendar ---------------------------------- */

type CalEvent = { title: string; time?: string; kind: string; location?: string };

type CalDay = { date: string; dow: string; inMonth: boolean; today: boolean; events: CalEvent[]; more: number };

const KIND_STYLE: Record<string, string> = {
  event: "bg-cyan/15 text-cyan border-cyan/30",
  pickup: "bg-amber/15 text-amber border-amber/30",
  return: "bg-sky-400/15 text-sky-300 border-sky-400/30",
  away: "bg-white/5 text-slate border-white/10",
};

function EventPill({ e, small }: { e: CalEvent; small?: boolean }) {
  return (
    <div
      className={`min-w-0 rounded-md border px-1.5 leading-tight ${small ? "min-h-7 py-1 text-[9px]" : "min-h-8 py-1 text-[11px]"} ${KIND_STYLE[e.kind] ?? KIND_STYLE.event}`}
      title={`${e.time ? e.time + " · " : ""}${e.title}${e.location ? " · " + e.location : ""}`}
      aria-label={`${e.time || "Time not set"}: ${e.title}`}
    >
      <span className="block font-mono opacity-75">{e.time || "time not set"}</span>
      <span className="line-clamp-2 break-words">{e.title}</span>
    </div>
  );
}

export function CalendarView({ value }: { value: string }) {
  let w: { view: string; label: string; days: CalDay[] } | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  if (!w) return <PanelUnavailable label="calendar" />;
  const glass = "rounded-xl border border-white/10 bg-white/[0.045] backdrop-blur-xl";

  if (w.view === "month") {
    return (
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <div className="text-lg font-semibold text-ice">{w.label}</div>
          <div className="hud-label">month</div>
        </div>
        <div className="grid min-w-[700px] grid-cols-7 gap-1 pb-1">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d} className="hud-label !text-[9px] pb-1 text-center">
              {d}
            </div>
          ))}
          {w.days.map((d) => (
            <div
              key={d.date}
              className={`${glass} min-h-[74px] p-1 ${d.inMonth ? "" : "opacity-35"} ${d.today ? "ring-1 ring-cyan/60" : ""}`}
            >
              <div className={`mb-1 text-right text-[10px] ${d.today ? "font-bold text-cyan" : "text-slate"}`}>
                {Number(d.date.slice(8))}
              </div>
              <div className="space-y-0.5">
                {d.events.map((e, i) => (
                  <EventPill key={i} e={e} small />
                ))}
                {d.more > 0 && <div className="text-[9px] text-slate">+{d.more} more</div>}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (w.view === "week") {
    return (
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-4">
        <div className="mb-3 flex items-baseline justify-between">
          <div className="text-lg font-semibold text-ice">{w.label}</div>
          <div className="hud-label">week</div>
        </div>
        <div className="grid gap-2 @min-[760px]:grid-cols-7">
          {w.days.map((d) => (
            <div key={d.date} className={`${glass} p-2 ${d.today ? "ring-1 ring-cyan/60" : ""}`}>
              <div className="mb-2 flex items-baseline justify-between">
                <span className={`text-xs font-semibold ${d.today ? "text-cyan" : "text-ice"}`}>{d.dow}</span>
                <span className="text-[10px] text-slate">{Number(d.date.slice(8))}</span>
              </div>
              <div className="space-y-1">
                {d.events.length === 0 && <div className="text-[10px] text-slate/60">—</div>}
                {d.events.map((e, i) => (
                  <EventPill key={i} e={e} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const day = w.days[0];
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
      <div className="mb-4 flex items-baseline justify-between">
        <div className="text-xl font-semibold text-ice">{w.label}</div>
        <div className="hud-label">day plan</div>
      </div>
      {!day?.events.length && <div className="mt-8 text-center text-sm text-slate">Clear day, sir.</div>}
      <div className="space-y-2">
        {day?.events.map((e, i) => (
          <div key={i} className={`${glass} flex items-center gap-3 p-3`}>
            <span className="w-14 shrink-0 font-mono text-sm text-cyan">{e.time || "—"}</span>
            <span className={`h-8 w-1 shrink-0 rounded-full ${e.kind === "pickup" ? "bg-amber" : e.kind === "return" ? "bg-sky-400" : "bg-cyan"}`} />
            <div className="min-w-0">
              <div className="truncate text-sm text-ice">{e.title}</div>
              {e.location && <div className="truncate text-xs text-slate">{e.location}</div>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* --------------------------- booking confirmations -------------------------- */

export function BookingsView({ value }: { value: string }) {
  let w: { label?: string; calendarAdded?: number; items?: { type?: string; title?: string; provider?: string; when?: string; reference?: string; calendar?: boolean }[] } | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  if (!w) return <PanelUnavailable label="booking confirmations" />;
  const icon: Record<string, string> = { flight: "✈", stay: "🏨", activity: "🎟", transport: "🚆", dining: "🍽", reservation: "📌" };
  const entries = w.items ?? [];
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <div className="hud-label">Gmail · read-only</div>
            <div className="text-xl font-semibold text-ice">{w.label ?? "Confirmed bookings"}</div>
          </div>
          <div className="rounded-lg border border-cyan/25 bg-cyan/10 px-2 py-1 text-[10px] text-cyan">
            {w.calendarAdded ? `${w.calendarAdded} calendar ${w.calendarAdded === 1 ? "entry" : "entries"} added` : "calendar checked"}
          </div>
        </div>
        {!entries.length && <div className="glass rounded-xl p-7 text-center text-sm text-slate">No confirmed bookings found in this scan.</div>}
        <div className="space-y-2">
          {entries.map((entry, index) => (
            <div key={`${entry.title}-${index}`} className="glass flex items-start gap-3 rounded-xl p-3">
              <span className="mt-0.5 text-xl">{icon[String(entry.type)] ?? "📌"}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-ice">{entry.title}</div>
                <div className="mt-0.5 text-xs text-slate">{entry.when ?? "date not found"}{entry.provider ? ` · ${entry.provider}` : ""}</div>
                {entry.reference && <div className="mt-1 font-mono text-[10px] text-cyan/80">ref {entry.reference}</div>}
              </div>
              {entry.calendar && <span className="rounded border border-white/10 px-1.5 py-0.5 text-[9px] text-slate">calendar</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------- tickable to-dos ---------------------------------- */

export function TodosView({ value }: { value: string }) {
  let w: { label: string; items: { text: string; due?: string | null; tags?: string[]; why?: string }[] } | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  if (!w) return <PanelUnavailable label="to-do list" />;
  const tick = (text: string) => {
    setTicked((t) => new Set(t).add(text));
    void viewerFetch("/api/tools", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "todo_done", args: { match: text.slice(0, 60) } }),
    });
  };
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-4">
      <div className="hud-label mb-3">{w.label}</div>
      <div className="mx-auto max-w-2xl space-y-2">
        {w.items.map((t, i) => {
          const done = ticked.has(t.text);
          return (
            <div key={i} className="tile rise flex items-start gap-3 p-3" style={{ animationDelay: `${i * 40}ms` }}>
              <button
                onClick={() => !done && tick(t.text)}
                className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg border transition-all duration-300 ${
                  done ? "border-cyan bg-cyan text-black" : "border-white/20 hover:border-cyan/60"
                }`}
              >
                {done ? "✓" : ""}
              </button>
              <div className="min-w-0 flex-1">
                <div className={`text-[15px] leading-snug transition-all duration-300 ${done ? "text-slate line-through" : "text-ice"}`}>{t.text}</div>
                <div className="mt-0.5 flex gap-2 text-[10px] text-slate">
                  {t.why && <span className="text-cyan/80">{t.why}</span>}
                  {t.due && <span>due {t.due}</span>}
                  {(t.tags ?? []).map((g) => (
                    <span key={g} className="rounded bg-white/5 px-1">{g}</span>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

