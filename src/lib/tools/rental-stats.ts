import "server-only";
import { convexMutation, convexQuery } from "../context";
import { rentalQuery, showWidget } from "./show-results-panel";

export async function rentalStats(): Promise<string> {
  const [statsRow, earners, series] = await Promise.all([
    rentalQuery("mv/stats_drawer:get", { account: "all" }),
    rentalQuery("mv/top_earners:getRanking", { account: "all", limit: 5 }),
    rentalQuery("mv/earnings_by_period:get", { account: "all", granularity: "monthly", months: 6 }),
  ]);
  const stats = statsRow?.payload;
  if (!stats) return "Couldn't reach the rental dashboard right now.";
  const m = stats.monthly ?? {};
  const act = stats.active ?? {};
  const short = (s: string) => String(s || "").split(/[|,]/)[0].split(/\s+/).slice(0, 4).join(" ");
  const widget: Record<string, any> = {
    kind: "stats",
    title: "Rental business",
    kpis: [
      { label: "this month", value: Math.round(m.current_earnings ?? 0), prefix: "£" },
      { label: "active now", value: act.ongoing_count ?? 0 },
      { label: "upcoming", value: act.upcoming_count ?? 0 },
      { label: "inventory", value: Math.round(stats.inventory_worth?.total_gbp ?? 0), prefix: "£" },
    ],
    series: (Array.isArray(series) ? series : []).map((p: any) => ({
      label: String(p.period).slice(2),
      value: Math.round(p.revenue ?? 0),
    })),
    seriesLabel: "monthly revenue £",
    bars: (Array.isArray(earners) ? earners : []).slice(0, 5).map((e: any) => ({
      label: short(e.itemName),
      value: Math.round(e.net30dGbp ?? 0),
      note: `${e.rentalCount} rentals`,
    })),
    barsLabel: "top earners (30d) £",
  };
  await showWidget(widget, "rental business");
  const bestMonth = widget.series.reduce((a: any, b: any) => (b.value > (a?.value ?? 0) ? b : a), null);
  return (
    `This month £${widget.kpis[0].value}, ${widget.kpis[1].value} active and ${widget.kpis[2].value} upcoming. Inventory is worth about £${widget.kpis[3].value}.` +
    (bestMonth ? ` Best recent month: ${bestMonth.label} at £${bestMonth.value}.` : "") +
    " (Full dashboard widget is on Daniel's screen — speak one highlight only.)"
  );
}

const WMO: Record<number, [string, string]> = {
  0: ["☀️", "clear"], 1: ["🌤", "mostly clear"], 2: ["⛅", "partly cloudy"], 3: ["☁️", "overcast"],
  45: ["🌫", "fog"], 48: ["🌫", "rime fog"], 51: ["🌦", "light drizzle"], 53: ["🌦", "drizzle"], 55: ["🌧", "heavy drizzle"],
  61: ["🌦", "light rain"], 63: ["🌧", "rain"], 65: ["🌧", "heavy rain"], 66: ["🌧", "freezing rain"], 67: ["🌧", "freezing rain"],
  71: ["🌨", "light snow"], 73: ["🌨", "snow"], 75: ["❄️", "heavy snow"], 77: ["❄️", "snow grains"],
  80: ["🌦", "light showers"], 81: ["🌧", "showers"], 82: ["⛈", "violent showers"],
  85: ["🌨", "snow showers"], 86: ["🌨", "snow showers"], 95: ["⛈", "thunderstorm"], 96: ["⛈", "thunderstorm + hail"], 99: ["⛈", "thunderstorm + hail"],
};

// Portrait + one-line blurb for a named entity — Wikipedia REST summary
// (keyless, redirects resolve, CORS-open, works for people/places/films/things).
async function wikiPortrait(name: string): Promise<{ img: string; blurb: string; url: string }> {
  const title = encodeURIComponent(name.trim().replace(/\s+/g, "_"));
  try {
    const r = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${title}`, {
      headers: { accept: "application/json", "user-agent": "jarvis/1.0 (daniel personal ai)" },
      signal: AbortSignal.timeout(6000),
    });
    if (r.ok) {
      const j: any = await r.json();
      const img = j?.thumbnail?.source ?? j?.originalimage?.source ?? "";
      return { img: String(img), blurb: String(j?.extract ?? "").trim(), url: String(j?.content_urls?.desktop?.page ?? "") };
    }
  } catch {
    /* fall through to empty portrait — the tile renders an initial instead */
  }
  return { img: "", blurb: "", url: "" };
}

// A ranked list of named things → portrait-tile overlay. Items arrive already
// in rank order; each portrait is fetched in parallel.
export async function showRanking(args: any): Promise<string> {
  const title = String(args.title ?? "Ranking").slice(0, 80).trim() || "Ranking";
  const raw = (Array.isArray(args.items) ? args.items : [])
    .map((it: any) => (typeof it === "string" ? { name: it } : it))
    .filter((it: any) => it && String(it?.name ?? "").trim())
    .slice(0, 8);
  if (raw.length < 2) return "TOOL DID NOTHING: give me at least two ranked items, each with a name.";
  const portraits = await Promise.all(raw.map((it: any) => wikiPortrait(String(it.name))));
  const items = raw.map((it: any, i: number) => ({
    rank: i + 1,
    name: String(it.name).slice(0, 60),
    note: it.note
      ? String(it.note).slice(0, 48)
      : portraits[i].blurb
        ? portraits[i].blurb.split(/[.;]/)[0].slice(0, 48)
        : "",
    // a short bio always sits under the tile; the fuller one shows when focused
    bio: portraits[i].blurb ? portraits[i].blurb.slice(0, 320) : "",
    img: portraits[i].img,
    url: portraits[i].url,
  }));
  await showWidget({ kind: "ranking", title, items }, title.toLowerCase());
  const withImg = items.filter((x: { img: string }) => x.img).length;
  return `On screen: ${items.length} portrait tiles for "${title}", ranked (${withImg} with photos). Speak ONE topper line only — who/what tops it and the single reason — never read the whole list. If he asks about a specific one, call rank_focus to highlight it.`;
}

// Focus/extend a ranking overlay that's already up: pulse tile N and expand its
// bio, without rebuilding the whole thing. Relevance-aware follow-ups land here.
export async function rankFocus(args: any): Promise<string> {
  const idx = Math.round(Number(args.index));
  if (!idx || idx < 1) return "TOOL DID NOTHING: which number should I highlight?";
  const panel: any = await convexQuery("ui:getPanel", {}).catch(() => null);
  if (!panel || panel.type !== "widget") return "TOOL DID NOTHING: there's no ranking overlay on screen to focus.";
  let w: any;
  try { w = JSON.parse(panel.value); } catch { return "TOOL DID NOTHING: couldn't read the overlay."; }
  if (w?.kind !== "ranking" || !Array.isArray(w.items)) return "TOOL DID NOTHING: the overlay on screen isn't a ranking.";
  const item = w.items.find((it: any) => it.rank === idx);
  if (!item) return `TOOL DID NOTHING: there's no number ${idx} on screen (it has ${w.items.length}).`;
  w.highlight = idx;
  if (args.bio) item.bio = String(args.bio).slice(0, 400);
  await convexMutation("ui:setPanel", { type: "widget", value: JSON.stringify(w), title: panel.title });
  return `Highlighted #${idx} (${item.name}) — it's pulsing with its bio expanded. Speak about ${item.name} now, a line or two.`;
}

export async function fetchWeatherData(place: string): Promise<any | null> {
  const geo: any = await (
    await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=en`)
  ).json();
  const g = geo?.results?.[0];
  if (!g) return null;
  const f: any = await (
    await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}` +
        `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m` +
        `&hourly=temperature_2m,weather_code,precipitation_probability&forecast_hours=12` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=8`,
    )
  ).json();
  const cur = f?.current;
  if (!cur) return null;
  const [icon, desc] = WMO[cur.weather_code] ?? ["🌡", "weather"];
  return {
    kind: "weather",
    lat: g.latitude,
    lng: g.longitude,
    hours: (f.hourly?.time ?? []).map((h: string, i: number) => ({
      h: h.slice(11, 16),
      t: Math.round(f.hourly.temperature_2m[i]),
      icon: (WMO[f.hourly.weather_code[i]] ?? ["🌡"])[0],
      rain: f.hourly.precipitation_probability?.[i] ?? 0,
    })),
    place: `${g.name}${g.country_code ? ", " + g.country_code : ""}`,
    icon,
    desc,
    temp: Math.round(cur.temperature_2m),
    feels: Math.round(cur.apparent_temperature),
    wind: Math.round(cur.wind_speed_10m),
    humidity: cur.relative_humidity_2m,
    days: (f.daily?.time ?? []).map((d: string, i: number) => ({
      day: new Date(d).toLocaleDateString("en-GB", { weekday: "short" }),
      icon: (WMO[f.daily.weather_code[i]] ?? ["🌡"])[0],
      max: Math.round(f.daily.temperature_2m_max[i]),
      min: Math.round(f.daily.temperature_2m_min[i]),
      rain: f.daily.precipitation_probability_max?.[i] ?? 0,
    })),
  };
}

export async function weatherWidget(args: any): Promise<string> {
  const requestedPlace = String(args.location ?? "").trim();
  const currentLocation = requestedPlace
    ? null
    : await convexQuery("currentState:getActive", { key: "profile.current_location" }).catch(() => null) as { value?: string } | null;
  const place = requestedPlace || currentLocation?.value?.trim() || "London";
  try {
    const w = await fetchWeatherData(place);
    if (!w) return `Couldn't find weather for ${place}.`;
    await showWidget(w, `weather · ${w.place}`);
    return `${w.place}: ${w.temp}°C, ${w.desc}, feels like ${w.feels}°, wind ${w.wind} km/h. (Widget is on Daniel's screen.)`;
  } catch (e: any) {
    return `Weather lookup failed: ${e?.message ?? e}`;
  }
}

export async function fetchMarketData(coins: string[], symbols: string[]): Promise<any[]> {
  const rows: any[] = [];
  try {
    if (coins.length) {
      // USD always — Daniel doesn't want crypto quoted in pounds
      const cg: any = await (
        await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${coins.map(encodeURIComponent).join(",")}&vs_currencies=usd&include_24hr_change=true`,
        )
      ).json();
      for (const id of coins) {
        const c = cg?.[id];
        if (c?.usd != null)
          rows.push({ label: id.replace(/-/g, " "), price: c.usd, change: Math.round((c.usd_24h_change ?? 0) * 100) / 100, unit: "$" });
      }
    }
  } catch {
    /* partial data is fine */
  }
  for (const sym of symbols.slice(0, 5)) {
    try {
      const y: any = await (
        await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1h`, {
          headers: { "user-agent": "Mozilla/5.0" },
        })
      ).json();
      const meta = y?.chart?.result?.[0]?.meta;
      if (meta?.regularMarketPrice != null) {
        const prev = meta.chartPreviousClose || meta.regularMarketPrice;
        const names: Record<string, string> = { "GC=F": "gold", "^GSPC": "S&P 500", "^IXIC": "nasdaq", "BTC-USD": "bitcoin $" };
        rows.push({
          label: names[sym] ?? sym,
          price: meta.regularMarketPrice,
          change: Math.round(((meta.regularMarketPrice - prev) / prev) * 10000) / 100,
          unit: meta.currency === "GBP" ? "£" : meta.currency === "USD" ? "$" : "",
        });
      }
    } catch {
      /* skip symbol */
    }
  }
  return rows;
}

export async function marketWidget(args: any): Promise<string> {
  const coins = Array.isArray(args.coins) && args.coins.length ? args.coins.map(String) : ["bitcoin", "ethereum", "solana"];
  const symbols = Array.isArray(args.symbols) && args.symbols.length ? args.symbols.map(String) : ["GC=F"];
  const rows = await fetchMarketData(coins, symbols);
  if (!rows.length) return "Market data is unavailable right now.";
  await showWidget({ kind: "market", title: "Markets", rows, at: new Date().toISOString() }, "markets");
  return (
    rows.map((r) => `${r.label}: ${r.unit}${r.price.toLocaleString("en-GB")} (${r.change >= 0 ? "+" : ""}${r.change}%)`).join(", ") +
    ". (Widget is on Daniel's screen.)"
  );
}

export async function timerWidget(args: any): Promise<string> {
  const raw = Number(args.minutes);
  if (!raw || raw <= 0) return "How long, sir?";
  const minutes = Math.min(raw, 24 * 60);
  const label = String(args.label ?? "timer").slice(0, 60);
  const until = Date.now() + Math.round(minutes * 60_000);
  await showWidget({ kind: "timer", label, until, total: Math.round(minutes * 60_000) }, `⏱ ${label}`);
  return `Timer set — ${minutes} minute${minutes === 1 ? "" : "s"} for ${label}. It'll chime on screen when done.`;
}

// Two crypto sparklines (BTC/ETH last ~40h) — fetched in parallel with
// everything else so they never add serial latency to the briefing.
export async function cryptoSparks(): Promise<Record<string, number[]>> {
  const pairs: Record<string, string> = { BTC: "BTCUSDT", ETH: "ETHUSDT" };
  const out: Record<string, number[]> = {};
  await Promise.all(
    Object.entries(pairs).map(async ([label, pair]) => {
      try {
        const k: any = await (
          await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${pair}&interval=1h&limit=40`, { signal: AbortSignal.timeout(3500) })
        ).json();
        if (Array.isArray(k)) out[label] = k.map((c: any) => Number(c[4]));
      } catch {
        /* tile renders without spark */
      }
    }),
  );
  return out;
}

