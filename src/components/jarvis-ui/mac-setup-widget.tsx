"use client";
import { useState } from "react";
import { BookingsView, CalendarView, CandlesView, MarketChartLoading, VideoListView, FeedView, WeatherView, TodosView, Briefing2View, ShopView, WebResultsView, PlacesView, RankingView, PanelUnavailable } from "../Views";
import { JARVIS_MAC_ENTRY_URL } from "@/lib/mac-shortcut";
import { CountUp, MacShortcutAction, TimerWidget } from "./reactor-ring";
import { CalcView } from "./gmail-send-approval-card";

function MacSetupWidget() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(JARVIS_MAC_ENTRY_URL);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
      <div className="hud-label !text-cyan">Jarvis on your Mac</div>
      <div className="mt-2 text-xl font-semibold text-ice">One shortcut, available everywhere</div>
      <ol className="mt-5 space-y-3 text-sm text-ice">
        <li className="glass rounded-xl p-3"><span className="mr-2 text-cyan">01</span>In Apple Shortcuts, create <b>Talk to Jarvis</b> with <b>Dictate Text</b>.</li>
        <li className="glass rounded-xl p-3"><span className="mr-2 text-cyan">02</span>Add <b>URL Encode</b>, then append its result to the Jarvis entry URL below.</li>
        <li className="glass rounded-xl p-3"><span className="mr-2 text-cyan">03</span>Add <b>Open URLs</b>. In Details, choose <b>Add Keyboard Shortcut</b> for a global key combination.</li>
        <li className="glass rounded-xl p-3"><span className="mr-2 text-cyan">04</span>In Safari, open Project Hub and choose <b>File → Add to Dock</b>; allow microphone and notifications once.</li>
      </ol>
      <div className="mt-4 flex flex-wrap gap-2">
        <button onClick={() => void copy()} className="rounded-lg border border-cyan/35 px-3 py-2 text-xs text-cyan transition hover:bg-cyan/10">
          {copied ? "copied ✓" : "copy entry URL"}
        </button>
        <a href="shortcuts://create-shortcut" className="rounded-lg border border-white/10 px-3 py-2 text-xs text-ice transition hover:border-cyan/35">
          open Shortcuts
        </a>
      </div>
      <div className="mt-3 break-all rounded-lg bg-black/25 p-2 font-mono text-[10px] text-slate">{JARVIS_MAC_ENTRY_URL}[URL Encoded Dictated Text]</div>
      <p className="mt-4 text-[11px] leading-relaxed text-slate">
        For Mac-only actions, create named Apple Shortcuts (for example “Add to Notes”). Jarvis can prepare those actions, but the on-screen Run button is deliberately the final approval boundary.
      </p>
    </div>
  );
}

// Native widget panels (weather/stats/market/timer/briefing; more via self_improve).
export function WidgetView({ value }: { value: string }) {
  let w: any = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* fall through */
  }
  if (w?.kind === "timer") return <TimerWidget w={w} />;
  if (w?.kind === "mac_action") return <MacShortcutAction w={w} />;
  if (w?.kind === "mac_setup") return <MacSetupWidget />;
  if (w?.kind === "calendar") return <CalendarView value={value} />;
  if (w?.kind === "bookings") return <BookingsView value={value} />;
  if (w?.kind === "chart_loading") return <MarketChartLoading asset={w.asset ?? "Market"} interval={w.interval ?? "1d"} />;
  if (w?.kind === "net_worth_loading") {
    return (
      <div className="flex min-h-0 flex-1 flex-col justify-center p-5">
        <div className="hud-label mb-3">live wealth ledger</div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(145px,1fr))] gap-3">
          {["net worth", "cashflow /mo", "expenses /mo", "rental /mo"].map((label, index) => (
            <div key={label} className="glass rounded-xl px-3 py-4 text-center">
              <div className="mx-auto h-8 w-24 animate-pulse rounded bg-cyan/10" style={{ animationDelay: `${index * 80}ms` }} />
              <div className="hud-label mt-2">{label}</div>
            </div>
          ))}
        </div>
        <div className="mt-5 flex h-28 items-end gap-2">
          {[42, 74, 55, 92, 63, 35].map((height, index) => (
            <div key={index} className="flex-1 animate-pulse rounded-t bg-gradient-to-t from-cyan/10 to-cyan/35" style={{ height: `${height}%`, animationDelay: `${index * 70}ms` }} />
          ))}
        </div>
      </div>
    );
  }
  if (w?.kind === "candles") return <CandlesView w={w} />;
  if (w?.kind === "videos") return <VideoListView value={value} />;
  if (w?.kind === "feed") return <FeedView value={value} />;
  if (w?.kind === "todos") return <TodosView value={value} />;
  if (w?.kind === "briefing2") return <Briefing2View value={value} />;
  if (w?.kind === "shop") return <ShopView value={value} />;
  if (w?.kind === "webresults") return <WebResultsView value={value} />;
  if (w?.kind === "places") return <PlacesView value={value} />;
  if (w?.kind === "ranking") return <RankingView value={value} />;
  if (w?.kind === "calc") return <CalcView w={w} />;
  if (w?.kind === "market") {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6">
        <div className="hud-label">markets</div>
        <div className="grid w-full max-w-xl grid-cols-2 gap-3 md:grid-cols-3">
          {(w.rows ?? []).map((r: any, i: number) => (
            <div key={i} className="glass rounded-xl px-3 py-4 text-center">
              <div className="hud-label !text-[9px]">{r.label}</div>
              <div className="mt-1 text-xl font-semibold text-ice">
                {r.unit}
                {Number(r.price).toLocaleString("en-GB")}
              </div>
              <div className={`mt-0.5 text-xs ${r.change >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                {r.change >= 0 ? "▲" : "▼"} {Math.abs(r.change)}% 24h
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (w?.kind === "briefing") {
    return (
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-lg font-semibold text-ice">{w.date}</div>
            {w.wealth != null && <div className="text-xs text-slate">net worth ≈ £{Number(w.wealth).toLocaleString("en-GB")}</div>}
          </div>
          {w.weather && (
            <div className="glass flex items-center gap-2 rounded-xl px-3 py-2">
              <span className="text-3xl">{w.weather.icon}</span>
              <span className="text-xl text-ice">{w.weather.temp}°</span>
              <span className="text-xs text-slate">{w.weather.desc} · {w.weather.place}</span>
            </div>
          )}
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {(w.sections ?? []).map((s: any, i: number) => (
            <div key={i} className="glass rounded-xl p-3">
              <div className="hud-label mb-2">{s.title}</div>
              <ul className="space-y-1">
                {(s.lines ?? []).map((l: string, j: number) => (
                  <li key={j} className="flex gap-2 text-sm text-ice">
                    <span className="text-cyan/60">›</span>
                    <span className="min-w-0 flex-1">{l}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (w?.kind === "stats") {
    const maxS = Math.max(1, ...(w.series ?? []).map((s: any) => s.value));
    const maxB = Math.max(1, ...(w.bars ?? []).map((b: any) => b.value));
    return (
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(145px,1fr))] gap-3">
          {(w.kpis ?? []).map((k: any, i: number) => (
            <div key={i} className="glass min-w-0 overflow-hidden rounded-xl px-3 py-4 text-center">
              <div className="truncate text-xl font-semibold text-ice md:text-2xl xl:text-3xl" title={`${k.prefix ?? ""}${k.value}${k.suffix ?? ""}`}>
                <CountUp value={k.value} prefix={k.prefix ?? ""} suffix={k.suffix ?? ""} />
              </div>
              <div className="hud-label mt-1">{k.label}</div>
            </div>
          ))}
        </div>
        {(w.series ?? []).length > 0 && (
          <div className="mt-5">
            <div className="hud-label mb-2">{w.seriesLabel ?? "trend"}</div>
            <div className="flex h-28 items-end gap-2">
              {w.series.map((s: any, i: number) => (
                <div key={i} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                  <span className="text-[10px] text-cyan/80">{s.value.toLocaleString("en-GB")}</span>
                  <div
                    className="w-full rounded-t bg-gradient-to-t from-cyan/25 to-cyan/70 transition-all duration-700"
                    style={{ height: `${Math.max(4, (s.value / maxS) * 80)}px` }}
                  />
                  <span className="hud-label !text-[8px]">{s.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        {(w.bars ?? []).length > 0 && (
          <div className="mt-5 space-y-2">
            <div className="hud-label mb-2">{w.barsLabel ?? "ranking"}</div>
            {w.bars.map((b: any, i: number) => (
              <div key={i}>
                <div className="flex justify-between text-xs">
                  <span className="truncate text-ice">{b.label}</span>
                  <span className="shrink-0 pl-2 text-cyan">£{b.value.toLocaleString("en-GB")} <span className="text-slate">· {b.note}</span></span>
                </div>
                <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-white/5">
                  <div className="h-full rounded-full bg-gradient-to-r from-cyan/40 to-cyan transition-all duration-700" style={{ width: `${(b.value / maxB) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }
  if (w?.kind === "weather") return <WeatherView w={w} />;
  if (w) {
    // Unknown kind = this bundle predates the widget (or a bad payload).
    // NEVER dump raw JSON at Daniel — that is the "collapsed to code" bug.
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <span className="text-2xl">{"\u2726"}</span>
        <div className="text-sm text-ice">This widget is not supported by the current visual bundle.</div>
        <div className="max-w-sm text-xs text-slate">Ask Jarvis to recreate it as a structured list or visual workspace.</div>
      </div>
    );
  }
  return <PanelUnavailable label="widget" />;
}

// Scrollable full-page screenshot dressed as a browser — the "embed" that
// works on every site (real iframes are blocked nearly everywhere).
export function SiteView({ url }: { url: string }) {
  const [state, setState] = useState<"loading" | "ok" | "fail">("loading");
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0d1526]">
      <div className="flex items-center gap-2 border-b border-white/5 px-3 py-1.5">
        <span className="flex gap-1">
          <span className="h-2 w-2 rounded-full bg-red-400/60" />
          <span className="h-2 w-2 rounded-full bg-amber/60" />
          <span className="h-2 w-2 rounded-full bg-emerald-400/60" />
        </span>
        <a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate rounded bg-black/30 px-2 py-0.5 font-mono text-[10px] text-slate hover:text-cyan" title="open live site">
          {url}
        </a>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto">
        {state === "loading" && (
          <div className="flex h-full items-center justify-center gap-2 p-10 text-xs text-slate">
            <span className="h-2 w-2 animate-ping rounded-full bg-cyan" /> capturing the page…
          </div>
        )}
        {state === "fail" && (
          <div className="p-10 text-center text-sm text-slate">
            Couldn&apos;t capture that page.{" "}
            <a href={url} target="_blank" rel="noreferrer" className="text-cyan underline">
              Open it in a tab ↗
            </a>
          </div>
        )}
        <img
          src={`/api/snap?url=${encodeURIComponent(url)}`}
          alt=""
          className={`w-full ${state === "ok" ? "" : "hidden"}`}
          onLoad={() => setState("ok")}
          onError={() => setState("fail")}
        />
      </div>
    </div>
  );
}

