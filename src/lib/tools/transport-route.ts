import "server-only";
import { convexMutation, convexQuery } from "../context";
import { listHubTodos } from "../hub-actions";
import { openStreetMapDistanceKm, openStreetMapDirectionsUrl } from "../openstreetmap";
import { activeThread, creationFiling, londonDateStr, londonTimeStr, rentalQuery, searchTravelPlaces, showWidget } from "./show-results-panel";

export async function transportRoute(args: any): Promise<string> {
  const from = String(args.from ?? "").trim();
  const to = String(args.to ?? "").trim();
  if (!from || !to) return "From where to where?";
  const mode = (["transit", "driving", "walking", "bicycling"].includes(String(args.mode)) ? String(args.mode) : "walking") as "transit" | "driving" | "walking" | "bicycling";
  try {
    // Deliberately sequential: public Nominatim is rate limited by the shared adapter.
    const origin = (await searchTravelPlaces(from, { maxResults: 1 })).places[0];
    const destination = (await searchTravelPlaces(to, { maxResults: 1 })).places[0];
    if (!origin || !destination) return "I couldn't locate one of those places well enough to create a route.";
    const fallbackMode = mode === "transit" ? "walking" : mode;
    const url = openStreetMapDirectionsUrl({ origin, destination, mode: fallbackMode });
    await showWidget({
      kind: "places",
      activeTool: "transport_route",
      provider: "openstreetmap",
      locationLabel: `${from} → ${to}`,
      center: { lat: origin.lat, lng: origin.lng, label: from, detail: origin.address, source: "openstreetmap" },
      route: {
        label: `${fallbackMode} route · OpenStreetMap fallback`,
        note: mode === "transit"
          ? "Live transit timing is unavailable from the fallback; this line shows a walking alternative."
          : "Open the route link for street-by-street navigation.",
        mode: fallbackMode,
        coordinates: [[origin.lng, origin.lat], [destination.lng, destination.lat]],
        directionsUrl: url,
        order: [destination.name],
      },
      items: [{
        ...destination,
        dist: Math.round(openStreetMapDistanceKm(origin, destination) * 10) / 10,
      }],
    }, `route · ${from.slice(0, 20)} → ${to.slice(0, 20)}`);
    await convexMutation("chatQueue:postCard", {
      threadId: await activeThread(),
      type: "url",
      value: url,
      title: `route ${from.slice(0, 18)} → ${to.slice(0, 18)} ↗`,
    }).catch(() => {});
    return mode === "transit"
      ? `A walking OpenStreetMap fallback for ${from} → ${to} is on screen. Live public-transit times are unavailable, so say that clearly and do not invent them.`
      : `OpenStreetMap ${mode} route ${from} → ${to} is on screen. Speak only what the map confirms.`;
  } catch (error: any) {
    return `Route lookup failed: ${String(error?.message ?? error).slice(0, 100)}.`;
  }
}

// The Obsidian mind, visualised: memory rows clustered by kind on the canvas.
export async function memoryMapTool(args: any): Promise<string> {
  const q = args.query ? String(args.query) : "";
  const rows: any[] = q
    ? ((await convexQuery("memory:search", { q, limit: 30 })) ?? [])
    : ((await convexQuery("memory:recent", { limit: 36 })) ?? []);
  if (!rows.length) return "Memory came back empty for that.";
  const kinds = [...new Set(rows.map((m: any) => String(m.kind)))];
  const nodes: any[] = [{ id: "mind", label: q ? `memory · ${q}` : "JARVIS memory", color: "green" }];
  const edges: any[] = [];
  for (const k of kinds) nodes.push({ id: `k-${k}`, label: k.toUpperCase(), parent: "mind", color: "amber" });
  rows.slice(0, 34).forEach((m: any, i: number) => {
    nodes.push({ id: `m${i}`, label: String(m.title).slice(0, 46), detail: String(m.body).slice(0, 80), parent: `k-${String(m.kind)}`, color: "blue" });
  });
  const doc = { title: q ? `Memory · ${q}` : "Memory map", nodes, edges };
  await convexMutation("ui:setPanel", { type: "canvas", value: JSON.stringify(doc), title: doc.title });
  return `Memory tree is on screen: ${rows.length} memories across ${kinds.join(", ")}. The full vault lives in Obsidian (jarvis-memory repo).`;
}

export async function shopSearch(args: any): Promise<string> {
  const query = String(args.query ?? "").trim();
  if (!query) return "What am I finding?";
  const { searchShopping } = await import("../search");
  const rows = await searchShopping(query);
  const FAST = /same.day|next.day|tomorrow|\b1 day|\b1-2 day|24 ?h/i;
  let items = rows.map((r) => ({
    image: r.image,
    title: r.title,
    priceNum: r.priceNum,
    price: r.price,
    merchant: r.source,
    delivery: r.delivery ?? "",
    rating: r.rating,
    reviews: r.reviews,
    url: r.link,
  }));
  const cap = Number(args.max_price_gbp) || 0;
  if (cap) items = items.filter((i: any) => i.priceNum <= cap);
  // genuinely fast delivery floats up ("free delivery on £120+" is not fast)
  items.sort((a: any, b: any) => (FAST.test(b.delivery) ? 1 : 0) - (FAST.test(a.delivery) ? 1 : 0));
  items = items.slice(0, 12).map(({ priceNum, ...i }: any) => i);
  if (!items.length) return `Nothing solid for "${query}" — refine the search terms.`;
  await showWidget({ kind: "shop", label: query, items }, `shopping · ${query.slice(0, 30)}`);
  return (
    `SHOP FRAMES on screen, numbered 1-${items.length} (three per page, arrows to page). FULL LIST: ` +
    items.map((i: any, n: number) => `${n + 1}. ${i.title} — ${i.price} at ${i.merchant}`).join(" | ") +
    ` — ask Daniel which fits or what to change. If he says "more like number N": read item N's title above, pull out its defining attributes (brand/style/colour/cut) and run a fresh shop_search built from them — tell him what you noticed about N. If he picks one: offer the checkout agent (dispatch_agent, mcp playwright, task: open the merchant page, add EXACTLY that item to the cart, fill the order details, proceed to checkout and return the payment-page link - NEVER pay).`
  );
}

// Live writing desk: one creations row per draft title, panel re-renders on
// every revision so Daniel watches the text change as they talk about it.
export async function draftDoc(args: any): Promise<string> {
  const title = String(args.title ?? "Draft").slice(0, 80);
  const content = String(args.content ?? "");
  if (!content.trim()) return "TOOL DID NOTHING: no content passed.";
  const categoryByType: Record<string, string> = {
    email: "emails",
    note: "notes",
    document: "documents",
    message: "messages",
    script: "scripts",
  };
  const filing = await creationFiling(args, categoryByType[String(args.document_type ?? "")] ?? undefined);
  const creationId = String(args.creation_id ?? "").trim();
  let id: string | null = null;
  if (creationId) {
    await convexMutation("creations:update", { id: creationId, title, data: content, ...filing });
    id = creationId;
  } else {
    const existing: any = await convexQuery("creations:latest", { kind: "doc", titleMatch: title.toLowerCase() }).catch(() => null);
    id = existing?._id ?? null;
    if (id && filing.project && existing.project && existing.project !== filing.project) id = null;
    if (id && filing.inquiry && existing.inquiry && existing.inquiry !== filing.inquiry) id = null;
    if (id) await convexMutation("creations:update", { id, title, data: content, ...filing });
    else id = await convexMutation("creations:create", { kind: "doc", title, data: content, ...filing });
  }
  await convexMutation("ui:setPanel", { type: "doc", value: JSON.stringify({ creationId: id }), title: `draft · ${title}` });
  const words = content.trim().split(/\s+/).length;
  return `Draft "${title}" is on screen (${words} words) and updates LIVE. Discuss it in one or two short sentences — don't read it out. To revise, call draft again with the same ${creationId ? "creation_id" : "title"} and the full new text.`;
}

// Day planner (mined from ethanplusai/jarvis planner.py, web-adapted): real
// commitments + open to-dos → a reasoned, time-blocked schedule.
export async function planMyDay(args: any): Promise<string> {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date ?? "")) ? String(args.date) : londonDateStr(Date.now());
  const [todos, strip] = await Promise.all([
    listHubTodos().catch(() => null),
    rentalQuery("calendar:getCalendarStrip", { accountSlug: null, startDate: date, days: 1 }),
  ]);
  const open = (Array.isArray(todos) ? todos : []).filter((t: any) => !t.done);
  const day0 = Array.isArray(strip) ? strip[0] : null;
  const short = (s: string) => String(s || "").split(/[|,]/)[0].split(/\s+/).slice(0, 4).join(" ");
  const facts =
    `DATE: ${date} (now ${londonTimeStr(Date.now())} London)\n` +
    "FIXED EVENTS: unavailable through the scoped Project Hub connection\n" +
    `RENTALS TODAY: ${day0 ? [...(day0.pickups ?? []).map((p: any) => `pickup ${short(p.items?.[0]?.name ?? "")}${p.pickupTime ? " " + p.pickupTime : ""}`), ...(day0.returns ?? []).map((r: any) => `return ${short(r.items?.[0]?.name ?? "")}`)].join("; ") || "none" : "unknown"}\n` +
    `OPEN TO-DOS (${open.length}${todos === null ? "; connection unavailable" : ""}): ${open.slice(0, 18).map((t: any) => `"${String(t.text).slice(0, 70)}"${t.dueDate ? ` (due ${londonDateStr(t.dueDate)})` : ""}${t.priority ? ` [p${t.priority}]` : ""}`).join("; ")}\n` +
    (args.focus ? `DANIEL WANTS PRIORITISED: ${String(args.focus).slice(0, 300)}\n` : "");
  return (
    `LIVE DAY DATA. Build the plan yourself with your current Codex subscription reasoning; do not call another model. ` +
    `Use at most three meaningful priorities, respect fixed events and rentals, include realistic breaks and an honest skip-today list. ` +
    `Then call show with kind=list, ordered=true and one complete item per time block (use groups such as fixed, focus, break and skip); speak only the top priority and first block. Do not claim or attempt a calendar edit: calendar approval is unavailable through tools.\n\n${facts}`
  );
}

// "Open it filled in": travel sites accept everything as URL parameters — the
// page loads with Daniel's dates, destination and party already applied.
export async function openTravelSite(args: any): Promise<string> {
  const site = String(args.site ?? "");
  // Missing fields auto-fill from the trip in progress.
  let trip: any = null;
  try {
    const { latestTrip } = await import("../travel");
    trip = (await latestTrip())?.doc ?? null;
  } catch {
    /* no trip — fine */
  }
  const destination = String(args.destination ?? trip?.locked?.stay?.name ?? trip?.destination ?? "").trim();
  const checkin = /^\d{4}-\d{2}-\d{2}$/.test(String(args.checkin ?? "")) ? String(args.checkin) : trip?.departDate ?? "";
  const checkout = /^\d{4}-\d{2}-\d{2}$/.test(String(args.checkout ?? "")) ? String(args.checkout) : trip?.returnDate ?? "";
  const adults = Math.max(1, Number(args.adults) || trip?.adults || 2);
  const oIata = String(args.origin_iata ?? trip?.origin ?? "LHR").toUpperCase();
  const dIata = String(args.dest_iata ?? trip?.destIata ?? "").toUpperCase();

  let url = "";
  let name = "";
  if (site === "booking") {
    if (!destination) return "Which destination or hotel for Booking.com?";
    const p = new URLSearchParams({ ss: destination, group_adults: String(adults) });
    if (checkin) p.set("checkin", checkin);
    if (checkout) p.set("checkout", checkout);
    url = `https://www.booking.com/searchresults.html?${p.toString()}&nflt=fc%3D2`;
    name = "Booking.com";
  } else if (site === "airbnb") {
    if (!destination) return "Which destination for Airbnb?";
    const p = new URLSearchParams({ adults: String(adults) });
    if (checkin) p.set("checkin", checkin);
    if (checkout) p.set("checkout", checkout);
    url = `https://www.airbnb.com/s/${encodeURIComponent(destination)}/homes?${p.toString()}`;
    name = "Airbnb";
  } else if (site === "google_flights") {
    if (!dIata) return "Which destination airport for Google Flights?";
    url = `https://www.google.com/travel/flights?q=${encodeURIComponent(
      `Flights from ${oIata} to ${dIata} on ${checkin}${checkout ? ` through ${checkout}` : ""} for ${adults} adults`,
    )}`;
    name = "Google Flights";
  } else if (site === "skyscanner") {
    if (!dIata) return "Which destination airport for Skyscanner?";
    const d = (s: string) => s.replaceAll("-", "").slice(2); // YYMMDD
    url = `https://www.skyscanner.net/transport/flights/${oIata.toLowerCase()}/${dIata.toLowerCase()}/${checkin ? d(checkin) : ""}${checkout ? "/" + d(checkout) : ""}/?adults=${adults}`;
    name = "Skyscanner";
  } else return "Which site — booking, airbnb, google_flights or skyscanner?";

  await convexMutation("ui:setPanel", { type: "launch", value: JSON.stringify({ name, url }), title: `launch · ${name}` });
  await convexMutation("chatQueue:postCard", { threadId: await activeThread(), type: "url", value: url, title: `${name} — prefilled ↗` }).catch(() => {});
  return `${name} is opening PRE-FILLED: ${destination || `${oIata}→${dIata}`}${checkin ? `, ${checkin}` : ""}${checkout ? ` → ${checkout}` : ""}, ${adults} adults. One tap if the popup was blocked.`;
}

// ── Markets: real charts + the analyst brain ────────────────────────────────
export async function priceChartTool(args: any): Promise<string> {
  const { resolveAsset, fetchCandles, keyLevels, chartWidget } = await import("../markets");
  const a = resolveAsset(String(args.asset ?? ""));
  if (!a) return `Couldn't resolve "${args.asset}" to a chartable asset.`;
  const interval = ["1h", "4h", "1d", "1w"].includes(String(args.interval)) ? String(args.interval) : "1d";
  // Alerts are helpful decoration, not a reason to withhold the chart. Fetch
  // them beside the market data so the primary visual is never serialized
  // behind an unrelated Convex read.
  const [candles, rules] = await Promise.all([
    fetchCandles(a, interval),
    convexQuery("watchRules:list", { status: "active", limit: 80 }).catch(() => [] as any[]),
  ]);
  if (candles.length < 30) return `No chart data for ${a.label} on ${interval}.`;
  const levels = keyLevels(candles);
  const w = chartWidget(a, interval, candles, levels);
  const symbols = new Set([a.binance, a.yahoo, String(args.asset ?? "").toUpperCase()].filter(Boolean));
  (w as any).alerts = (rules as any[])
    .filter((rule) => rule.kind === "asset" && symbols.has(String(rule.definition?.symbol ?? "").toUpperCase()))
    .map((rule) => ({
      price: Number(rule.definition.threshold),
      operator: String(rule.definition.operator),
      label: rule.label,
    }))
    .filter((alert) => Number.isFinite(alert.price));
  await convexMutation("ui:setPanel", { type: "widget", value: JSON.stringify(w), title: `${a.label} · ${interval}` });
  const closes = candles.map((c) => c.c);
  const last = closes[closes.length - 1];
  const s50 = w.sma50[w.sma50.length - 1];
  const s200 = w.sma200[w.sma200.length - 1];
  const r = w.rsi[w.rsi.length - 1];
  return (
    `${a.label} chart (${interval}, ${w.unit}) is on screen. Last ${last.toLocaleString("en-US")} (${w.changePct >= 0 ? "+" : ""}${w.changePct}% last bar), ` +
    `${s50 ? `${last > s50 ? "above" : "below"} the 50-SMA, ` : ""}${s200 ? `${last > s200 ? "above" : "below"} the 200-SMA, ` : ""}RSI ${r ?? "n/a"}. ` +
    `Levels: ${levels.map((l) => `${l.kind[0] === "s" ? "S" : "R"} ${l.price.toLocaleString("en-US")}`).join(", ")}. Speak one short line; offer market_analysis for the full read.`
  );
}

