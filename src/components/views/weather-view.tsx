"use client";
import { useState } from "react";

/* ---------------------------------- weather (day · week · live map) ---------------------------------- */

export function WeatherView({ w }: { w: any }) {
  const [showMap, setShowMap] = useState(false);
  if (showMap && w.lat != null)
    return (
      <div className="relative min-h-0 flex-1">
        <iframe
          src={`https://embed.windy.com/embed2.html?lat=${w.lat}&lon=${w.lng}&detailLat=${w.lat}&detailLon=${w.lng}&zoom=8&level=surface&overlay=rain&menu=&message=true&marker=true&type=map&metricWind=km%2Fh&metricTemp=%C2%B0C`}
          className="h-full w-full"
          title="live weather map"
        />
        <button onClick={() => setShowMap(false)} className="absolute right-3 top-3 rounded-full bg-black/70 px-3 py-1 text-[11px] text-ice backdrop-blur hover:text-cyan">
          ← forecast
        </button>
      </div>
    );
  return (
    <div className="scrollbar-thin flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-5">
      <div className="flex w-full items-center justify-between">
        <span className="hud-label">{w.place}</span>
        {w.lat != null && (
          <button onClick={() => setShowMap(true)} className="hud-label rounded px-1.5 !text-cyan hover:bg-cyan/10">
            🗺 live map
          </button>
        )}
      </div>
      <div className="flex items-center gap-5">
        <span className="text-7xl">{w.icon}</span>
        <div>
          <div className="text-6xl font-semibold text-ice">{w.temp}°</div>
          <div className="mt-1 text-sm text-slate">
            {w.desc} · feels {w.feels}° · wind {w.wind} km/h · humidity {w.humidity}%
          </div>
        </div>
      </div>
      {(w.hours ?? []).length > 0 && (
        <div className="w-full">
          <div className="hud-label mb-1.5">today</div>
          <div className="scrollbar-thin flex gap-1.5 overflow-x-auto pb-1">
            {w.hours.map((h: any, i: number) => (
              <div key={i} className="glass flex w-[64px] shrink-0 flex-col items-center gap-0.5 rounded-lg px-1 py-2">
                <span className="text-[10px] text-slate">{h.h}</span>
                <span className="text-lg">{h.icon}</span>
                <span className="text-xs text-ice">{h.t}°</span>
                <span className="text-[9px] text-cyan/70">{h.rain}%</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="w-full">
        <div className="hud-label mb-1.5">the week</div>
        <div className="flex flex-wrap gap-2">
          {(w.days ?? []).map((d: any, i: number) => (
            <div key={i} className="glass flex min-w-[82px] flex-1 flex-col items-center gap-1 rounded-xl px-2 py-3">
              <span className="hud-label">{d.day}</span>
              <span className="text-2xl">{d.icon}</span>
              <span className="text-sm text-ice">
                {d.max}° <span className="text-slate">{d.min}°</span>
              </span>
              <span className="text-[10px] text-cyan/70">{d.rain}% rain</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

