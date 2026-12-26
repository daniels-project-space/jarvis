"use client";
import { useEffect, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import { GLASS } from "./coordinate";
import type { ItineraryDay } from "./coordinate";
import type { EditableDayStop } from "./trip-location-follow-control";

/**
 * A compact, owner-operated editor for the active day. It sends semantic
 * actions back through the normal protected tools route; it never writes a
 * calendar event or mutates a route client-side.
 */
export function TripDayControls({
  day,
  availableActivities,
  busy,
  onSelectDay,
  onSave,
  onLock,
}: {
  day: ItineraryDay;
  availableActivities: Array<{ id?: string; name: string }>;
  busy: boolean;
  onSelectDay: (date: string) => void;
  onSave: (payload: { activities: string[]; times: string[]; transport_mode: string }) => void;
  onLock: (locked: boolean) => void;
}) {
  const signature = JSON.stringify({
    date: day.date,
    routeMode: day.route?.mode,
    items: (day.items ?? []).filter((item) => item.kind === "activity").map((item) => [item.placeId ?? item.title, item.time ?? ""]),
  });
  const initialRows = (): EditableDayStop[] =>
    (day.items ?? [])
      .filter((item) => item.kind === "activity")
      .map((item) => ({ id: item.placeId ?? item.title, name: item.title, time: item.time ?? "" }));
  const [rows, setRows] = useState<EditableDayStop[]>(initialRows);
  const [mode, setMode] = useState(day.route?.mode ?? "walking");
  const [addName, setAddName] = useState("");

  useEffect(() => {
    setRows(initialRows());
    setMode(day.route?.mode ?? "walking");
    setAddName("");
    // `signature` is deliberately a compact value rather than the whole day
    // object so unrelated reactive provider updates do not reset this editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const locked = day.status === "locked";
  const choices = availableActivities.filter((activity) => !rows.some((row) => row.id === (activity.id ?? activity.name)));
  const updateRow = (index: number, patch: Partial<EditableDayStop>) =>
    setRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row));
  const move = (index: number, direction: -1 | 1) =>
    setRows((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  return (
    <section aria-label="Edit active itinerary day" className={`${GLASS} space-y-2.5 p-2.5`}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <label className="grid gap-1 text-[9px] uppercase tracking-wider text-slate">
          Plan date
          <input
            aria-label="Plan date"
            type="date"
            value={day.date}
            onChange={(event) => onSelectDay(event.target.value)}
            className="rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[11px] text-ice outline-none focus:border-cyan/50"
          />
        </label>
        <label className="grid gap-1 text-[9px] uppercase tracking-wider text-slate">
          Transport
          <select
            aria-label="Transport mode"
            value={mode}
            disabled={busy || locked}
            onChange={(event) => setMode(event.target.value)}
            className="rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[11px] text-ice outline-none focus:border-cyan/50 disabled:opacity-45"
          >
            <option value="walking">walk</option>
            <option value="bicycling">cycle</option>
            <option value="driving">drive</option>
            <option value="transit">transit</option>
          </select>
        </label>
      </div>

      <div className="space-y-1.5">
        {rows.map((row, index) => (
          <div key={row.id} className="flex items-center gap-1.5 rounded-lg border border-white/8 bg-black/20 px-2 py-1.5">
            <input
              aria-label={`Time for ${row.name}`}
              type="time"
              value={row.time}
              disabled={busy || locked}
              onChange={(event) => updateRow(index, { time: event.target.value })}
              className="w-[4.8rem] rounded bg-black/30 px-1 py-0.5 font-mono text-[10px] text-cyan outline-none ring-1 ring-white/10 disabled:opacity-45"
            />
            <span className="min-w-0 flex-1 truncate text-[11px] text-ice">{row.name}</span>
            <button type="button" aria-label={`Move ${row.name} earlier`} disabled={busy || locked || index === 0} onClick={() => move(index, -1)} className="rounded px-1 text-slate hover:text-cyan disabled:opacity-25">↑</button>
            <button type="button" aria-label={`Move ${row.name} later`} disabled={busy || locked || index === rows.length - 1} onClick={() => move(index, 1)} className="rounded px-1 text-slate hover:text-cyan disabled:opacity-25">↓</button>
            <button type="button" aria-label={`Remove ${row.name}`} disabled={busy || locked} onClick={() => setRows((current) => current.filter((_, rowIndex) => rowIndex !== index))} className="rounded px-1 text-slate hover:text-red-300 disabled:opacity-25">×</button>
          </div>
        ))}
        {!rows.length && <div className="rounded-lg border border-dashed border-white/10 px-2 py-2 text-[10px] text-slate">Add mapped places to route this day.</div>}
      </div>

      {choices.length > 0 && (
        <div className="flex gap-1.5">
          <select
            aria-label="Add activity to active day"
            value={addName}
            disabled={busy || locked}
            onChange={(event) => setAddName(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[10px] text-ice outline-none focus:border-cyan/50 disabled:opacity-45"
          >
            <option value="">add a mapped place…</option>
            {choices.map((activity) => <option key={activity.id ?? activity.name} value={activity.id ?? activity.name}>{activity.name}</option>)}
          </select>
          <button
            type="button"
            disabled={busy || locked || !addName}
            onClick={() => {
              if (!addName) return;
              const activity = availableActivities.find((candidate) => (candidate.id ?? candidate.name) === addName);
              if (!activity) return;
              setRows((current) => [...current, { id: activity.id ?? activity.name, name: activity.name, time: "" }]);
              setAddName("");
            }}
            className="rounded-md bg-white/5 px-2 text-[10px] text-ice ring-1 ring-white/10 hover:text-cyan disabled:opacity-35"
          >
            add
          </button>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-t border-white/8 pt-2">
        {locked ? (
          <button type="button" disabled={busy} onClick={() => onLock(false)} className="rounded-md border border-amber/30 bg-amber/10 px-2 py-1 text-[10px] text-amber hover:bg-amber/15 disabled:opacity-40">unlock day</button>
        ) : (
          <>
            <button
              type="button"
              disabled={busy || rows.length === 0}
              onClick={() => onSave({ activities: rows.map((row) => row.id), times: rows.map((row) => row.time), transport_mode: mode })}
              className="rounded-md bg-cyan/15 px-2 py-1 text-[10px] text-cyan ring-1 ring-cyan/35 hover:bg-cyan/25 disabled:opacity-35"
            >
              save route & times
            </button>
            <button type="button" disabled={busy || rows.length === 0} onClick={() => onLock(true)} className="rounded-md bg-white/5 px-2 py-1 text-[10px] text-ice ring-1 ring-white/10 hover:text-cyan disabled:opacity-35">lock day</button>
          </>
        )}
        <span className="ml-auto self-center text-right text-[9px] text-slate">Calendar remains separate and requires protected approval.</span>
      </div>
    </section>
  );
}

