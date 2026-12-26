import "server-only";
import { convexMutation } from "../context";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { isCalendarDate } from "./briefing-widget";
import { exactTravelWorkspace } from "./show-results-panel";

export async function marketAnalysisTool(args: any): Promise<string> {
  const { resolveAsset, fetchCandles, keyLevels, chartWidget, fetchVix, fetchCryptoFlows, fetchNews, sma, rsi } =
    await import("../markets");
  const a = resolveAsset(String(args.asset ?? ""));
  if (!a) return `Couldn't resolve "${args.asset}" to an asset.`;
  const interval = ["4h", "1d", "1w"].includes(String(args.interval)) ? String(args.interval) : "1d";

  const [daily, weekly, vix, flows, news] = await Promise.all([
    fetchCandles(a, interval, 300),
    fetchCandles(a, "1w", 200),
    a.kind === "crypto" ? Promise.resolve(null) : fetchVix(),
    a.kind === "crypto" && a.binance ? fetchCryptoFlows(a.binance) : Promise.resolve(""),
    fetchNews(`${a.label} ${a.kind === "crypto" ? "crypto" : a.kind}`),
  ]);
  if (daily.length < 50) return `Not enough data to analyse ${a.label}.`;

  const levels = keyLevels(daily);
  const closes = daily.map((c) => c.c);
  const last = closes[closes.length - 1];
  const s20 = sma(closes, 20), s50 = sma(closes, 50), s200 = sma(closes, 200);
  const rr = rsi(closes);
  const fmtBars = (cs: any[], n: number) =>
    cs.slice(-n).map((c) => `${new Date(c.t).toISOString().slice(0, 10)} O${c.o} H${c.h} L${c.l} C${c.c} V${Math.round(c.v)}`).join("\n");

  const dossier =
    `ASSET: ${a.label} (${a.kind}, quoted in ${a.binance ? "USDT" : "USD"}) — anchor timeframe ${interval}\n` +
    `ASSET CALIBRATION: ${a.profile}\n\n` +
    `PRICE NOW: ${last} | SMA20 ${s20[s20.length - 1]?.toFixed(2)} | SMA50 ${s50[s50.length - 1]?.toFixed(2)} | SMA200 ${s200[s200.length - 1]?.toFixed(2)} | RSI14 ${rr[rr.length - 1]?.toFixed(1)}\n` +
    `KEY LEVELS (auto-clustered pivots): ${levels.map((l) => `${l.kind} ${l.price} (${l.touches} touches)`).join("; ")}\n` +
    (vix ? `VIX: ${vix.value} — ${vix.regime}\n` : "") +
    (flows ? `CRYPTO FLOWS: ${flows}\n` : "") +
    `\nRECENT ${interval.toUpperCase()} BARS (last 90):\n${fmtBars(daily, 90)}\n` +
    `\nWEEKLY BARS for the big count (last 60):\n${fmtBars(weekly, 60)}\n` +
    `\nNEWS:\n${news}\n` +
    (args.question ? `\nDANIEL'S QUESTION: ${String(args.question)}\n` : "");

  const w = chartWidget(a, interval, daily, levels, []);
  await convexMutation("ui:setPanel", { type: "widget", value: JSON.stringify(w), title: `${a.label} · analysis` });
  return (
    `MARKET DOSSIER — the chart is on screen. Analyse this yourself with the current Codex subscription model using Wyckoff structure, trend, volume, momentum, catalysts and invalidation. Give a clear bullish/bearish/neutral verdict, key level, invalidation and what changes the view; this is analysis, never an execution instruction.\n\n` +
    dossier.slice(0, 11_000)
  );
}

// ── Travel planner: one scout call fans out to the hub's proven providers ──
export async function tripPlanTool(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const destination = String(args.destination ?? "").trim();
  const destIata = String(args.dest_iata ?? "").trim();
  const depart = String(args.depart_date ?? "");
  const ret = String(args.return_date ?? "");
  if (!destination || !destIata || !isCalendarDate(depart) || !isCalendarDate(ret))
    return "I need destination, its airport code, and both dates (YYYY-MM-DD).";
  if (Date.parse(ret) <= Date.parse(depart))
    return "This trip planner needs at least one overnight stay, so the return date must be after the departure date before I search anything.";
  const budget = Number(args.budget_total_gbp) || 0;
  if (budget <= 0)
    return "BUDGET MISSING — do NOT search yet. Ask Daniel one short question: what's the total budget for this trip?";
  // Flights are never assumed: he might drive, train it, or already have them.
  if (args.include_flights === undefined && !args.origin_iata)
    return "FLIGHTS UNDECIDED — do NOT search yet. Ask Daniel one short question: should I include flights, and from which airport?";
  if (args.include_flights === true && !args.origin_iata)
    return "ORIGIN MISSING — ask Daniel which airport he's flying from.";
  const { scoutTrip } = await import("../travel");
  // A same-city trip can be a different week, traveller set, or conversation.
  // Only the exact visible workspace may be reused; never fall back to a
  // global `latestTrip()` guess.
  const workspace = exactTravelWorkspace(args);
  if (workspace.error) return workspace.error;
  const result = await scoutTrip({
    destination,
    destIata,
    origin: String(args.origin_iata ?? "LHR"),
    departDate: depart,
    returnDate: ret,
    adults: Math.max(1, Number(args.adults) || 2),
    budgetGbp: budget,
    vibe: args.vibe ? String(args.vibe) : undefined,
    maxPricePerNight: Number(args.max_price_per_night) || undefined,
    vacationRentals: !!args.vacation_rentals,
    includeFlights: args.include_flights !== false,
    reuseId: workspace.workspace?.id,
    reuseStorage: workspace.workspace?.storage,
    sourceMessageId: invocationContext?.userMessageId,
    threadId: invocationContext?.threadId,
  });
  const { id, doc } = result;
  const idField = result.storage === "draft" ? "draft_id" : "creation_id";
  const f = doc.flights[0];
  const cheapStay = doc.stays[0];
  const providerIssues = Object.entries(doc.providers ?? {})
    .filter(([, state]: any) => state.status === "error")
    .map(([provider, state]: any) => `${provider}: ${state.error ?? "failed"}`);
  return (
    `Trip ${id} is live in the guided workspace. Found: ${doc.flights.length} flights (best ${f ? `${f.airline} £${f.priceGbp}pp, ${f.stops === 0 ? "direct" : f.stops + " stop"}` : args.include_flights === false ? "skipped by choice" : "none"}), ` +
      `${doc.stays.length} stays within budget (e.g. ${cheapStay ? `${cheapStay.name} ★${cheapStay.rating} £${cheapStay.totalGbp} total` : "none"}), ` +
      `${doc.activities.length} activities (top: ${doc.activities.slice(0, 3).map((a) => a.name).join(", ")}). ` +
      (providerIssues.length ? `Provider issues shown with retry state: ${providerIssues.join("; ")}. ` : "") +
      `Budget £${budget}. Speak TWO short sentences with the single best flight + stay combo, then ask what he wants to lock in. ` +
      `Use trip_update with ${idField} ${id} to lock choices (hotel names: ${doc.stays.slice(0, 6).map((s) => s.name).join(" | ")}).`
  );
}

