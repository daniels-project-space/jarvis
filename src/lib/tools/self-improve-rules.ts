import "server-only";
import { convexMutation } from "../context";
import { getSecret, getServiceSecrets } from "../vault";
import { SHALLOW_PROVENANCE_RULE } from "../git-delivery";
import { rentalQuery, showResultsPanel, showWidget } from "./show-results-panel";

// Self-modification briefing — how an engineer safely upgrades JARVIS itself.
export const SELF_IMPROVE_RULES =
  "You are upgrading JARVIS — Daniel's personal AI (this repo). Read AGENTS.md first; follow the existing architecture " +
  "and design language (cockpit HUD, cyan/amber, Chakra Petch/Sora). New abilities usually mean: a tool in src/lib/tools.ts " +
  "(add to TOOL_DEFS + executeTool — both lanes pick it up automatically), a route in src/app/api/, or UI in " +
  "src/components/JarvisUI.tsx. VALIDATE proportionally before committing: for a small single-file change, re-read your " +
  "full diff line by line (the clone has no node_modules; Vercel's build is the gate and a failed deploy auto-files an " +
  "incident straight back to a repair agent). For multi-file or risky changes, run 'npm install' then 'npx tsc --noEmit' " +
  "and 'npm run build' — they must pass. Commit only working code, message starting 'self-improve:'. Work on the runner's isolated branch; the controller owns verified merge and delivery, so never push directly to main or claim production is live. " +
  `${SHALLOW_PROVENANCE_RULE} Never replace or reparent a persisted shared branch based on a truncated revision walk. ` +
  "If the change truly requires convex/ schema or src/trigger/ edits, keep them minimal and state clearly in your final " +
  "answer which provider deployment remains to be verified; the controller continues delivery without asking Daniel. Never remove existing capabilities.";

// Method scaffolds appended to fleet/agent tasks (adapted from the
// ethanplusai/jarvis prompt-template library) — they raise output quality by
// enforcing a working method per task type.
export const TASK_TEMPLATES: Record<string, string> = {
  research_report:
    "\n\nMETHOD (research): search MULTIPLE independent sources; cite URLs for every claim; clearly separate facts from opinion; compare alternatives in a table when they exist; end with concrete, actionable recommendations. Never settle for the first result.",
  bug_fix:
    "\n\nMETHOD (bug fix): 1) REPRODUCE the bug first and state how. 2) Trace the ROOT CAUSE — never paper over symptoms. 3) Minimal correct fix. 4) Validate proportionally (single-file: line-by-line diff review; multi-file: npx tsc --noEmit + build). 5) Commit only working code ('fix: ...').",
  feature_add:
    "\n\nMETHOD (feature): read the surrounding code style first and match it; smallest coherent implementation; wire it end-to-end (no dead UI); validate with tsc/build; commit 'feat: ...' and state exactly what was added and where.",
  refactor:
    "\n\nMETHOD (refactor): behaviour must be IDENTICAL after — list the invariants first; prefer deletion over abstraction; keep commits mechanical and reviewable; validate with tsc/build; state LOC delta.",
  landing_page:
    "\n\nMETHOD (landing page): distinctive visual direction (no template-y defaults), real copy (no lorem), responsive, one clear call-to-action; validate the build passes; describe the design choices in one paragraph.",
  api_integration:
    "\n\nMETHOD (API integration): read the API docs first and cite the endpoints used; handle auth via the secrets vault; graceful failure paths (timeouts, rate limits); prove it works with a real request/response transcript in your answer.",
};

export const YT_ID = (s: string) => {
  const m = String(s).match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/) ?? String(s).match(/^([\w-]{11})$/);
  return m ? m[1] : null;
};

export async function serpapi(params: Record<string, string>): Promise<any> {
  const key = process.env.SERPAPI_KEY ?? (await getSecret("serpapi", "SERPAPI_KEY").catch(() => ""));
  if (!key) return null;
  const qs = new URLSearchParams({ ...params, api_key: key });
  const r = await fetch(`https://serpapi.com/search.json?${qs}`);
  if (!r.ok) return null;
  return await r.json();
}

export async function youtubeSearch(query: string): Promise<string> {
  // Videos arrive as a tappable THUMBNAIL selection list — nothing autoplays;
  // Daniel picks one (or says "play the second one").
  const showList = async (vids: { id: string; title: string; channel: string; length: string }[]) => {
    await showWidget(
      {
        kind: "feed",
        mode: "videos",
        label: `youtube · ${query.slice(0, 36)}`,
        items: vids.map((v) => ({
          image: `https://img.youtube.com/vi/${v.id}/hqdefault.jpg`,
          title: v.title.slice(0, 100),
          subtitle: `${v.channel.slice(0, 40)} · ${v.length}`,
          video_id: v.id,
        })),
      },
      `youtube · ${query.slice(0, 36)}`,
    );
  };
  const { searchVideos } = await import("../search");
  const vids = await searchVideos(query);
  if (!vids.length) return "No results found.";
  await showList(vids);
  return (
    vids.map((v, i: number) => `${i + 1}. ${v.title} — ${v.channel} (${v.length}) [id:${v.id}]`).join("\n") +
    "\n(Thumbnail list is on Daniel's screen, ready to tap — NOTHING is playing. If he asks to play one, use show with the video id and play:true.)"
  );
}

export async function youtubeTranscript(video: string): Promise<string> {
  const id = YT_ID(video);
  if (!id) return "Couldn't parse a YouTube video ID from that.";
  const watchUrl = `https://www.youtube.com/watch?v=${id}`;
  await convexMutation("ui:setPanel", {
    type: "video",
    value: `https://www.youtube.com/embed/${id}?enablejsapi=1&rel=0`,
    title: "YouTube video",
  });
  try {
    // oEmbed is YouTube's public metadata surface. Deliberately do not use an
    // undocumented player endpoint or download caption tracks: arbitrary video
    // captions require an authorised source, and a failed caption lookup must
    // never be confused with an understanding of the video's content.
    const r = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) throw new Error(`metadata unavailable (${r.status})`);
    const metadata = await r.json() as { title?: unknown; author_name?: unknown };
    const title = typeof metadata.title === "string" ? metadata.title.trim().slice(0, 240) : "";
    const author = typeof metadata.author_name === "string" ? metadata.author_name.trim().slice(0, 160) : "";
    const label = title ? `“${title}”${author ? ` by ${author}` : ""}` : "this video";
    return `Opened ${label} in the non-autoplay video panel. I do not have an authorised caption or transcript source for it, so I cannot truthfully summarise or analyse its spoken content. Paste its transcript, upload the video/audio, or connect an authorised caption source.`;
  } catch {
    return "Opened the video in the non-autoplay panel. Its verified public metadata is unavailable right now, and I do not have an authorised caption or transcript source, so I cannot truthfully summarise or analyse its spoken content. Paste its transcript, upload the video/audio, or connect an authorised caption source.";
  }
}

export async function webSearch(query: string): Promise<string> {
  const { searchWeb } = await import("../search");
  const j = await searchWeb(query, 9);
  if (!j) return "Search unavailable right now.";
  const dom = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  // Visual result cards: a live page thumbnail (WordPress mShots, free) with a
  // favicon fallback, shown three at a time in framed tiles.
  const items = j.results.slice(0, 9).map((r) => ({
    title: r.title,
    url: r.link,
    snippet: r.snippet,
    domain: dom(r.link),
    image: `https://s.wordpress.com/mshots/v1/${encodeURIComponent(r.link)}?w=640`,
    favicon: `https://www.google.com/s2/favicons?domain=${dom(r.link)}&sz=128`,
  }));
  await showWidget({ kind: "webresults", query, answer: j.answer ?? "", items }, `search · ${query.slice(0, 36)}`);
  const parts = [j.answer ? `Answer: ${j.answer}` : "", ...j.results.slice(0, 6).map((r) => `${r.title} — ${r.snippet} (${r.link})`)].filter(Boolean);
  return (parts.join("\n") || "No results.") + "\n(Result cards with page thumbnails are on Daniel's screen, three at a time — speak just the best takeaway.)";
}

// Google Flights rejects metro codes — map them to the main airport.
const METRO: Record<string, string> = {
  LON: "LHR", NYC: "JFK", PAR: "CDG", TYO: "NRT", MIL: "MXP", ROM: "FCO",
  STO: "ARN", MOW: "SVO", BER: "BER", CHI: "ORD", WAS: "IAD", SAO: "GRU", BUE: "EZE",
};

// FREE flights via Travelpayouts/Aviasales (cached real fares + bookable link,
// no cost). Used when the token is in the vault (service "travelpayouts",
// TRAVELPAYOUTS_TOKEN); falls through to SerpAPI otherwise.
async function travelpayoutsFlights(from: string, to: string, departDate: string, returnDate?: string): Promise<string | null> {
  const creds = await getServiceSecrets("travelpayouts").catch(() => ({}) as Record<string, string>);
  const token = creds.TRAVELPAYOUTS_TOKEN ?? process.env.TRAVELPAYOUTS_TOKEN;
  if (!token) return null;
  try {
    const qs = new URLSearchParams({ origin: from, destination: to, departure_at: departDate.slice(0, 7), currency: "gbp", sorting: "price", limit: "10", token });
    if (!returnDate) qs.set("one_way", "true");
    const j: any = await (await fetch(`https://api.travelpayouts.com/aviasales/v3/prices_for_dates?${qs}`, { signal: AbortSignal.timeout(9000) })).json();
    const rows: any[] = (j?.data ?? []).slice(0, 8);
    if (!rows.length) return null;
    const md: string[] = [`## Flights ${from} → ${to} · ${departDate}`, "", "_Cached fares from Aviasales — tap to see live availability._", ""];
    const lines: string[] = [];
    rows.forEach((f, i) => {
      const price = `£${Math.round(f.price)}`;
      const stops = f.transfers === 0 ? "direct" : `${f.transfers} stop${f.transfers > 1 ? "s" : ""}`;
      const dep = String(f.departure_at ?? "").slice(0, 16).replace("T", " ");
      lines.push(`${f.airline} ${f.flight_number ?? ""}: ${price}, ${stops}`);
      md.push(`${i + 1}. **${f.airline} ${f.flight_number ?? ""}** — ${price} · ${stops} · departs ${dep}${f.link ? ` · [book](https://www.aviasales.com${f.link})` : ""}`);
    });
    await showResultsPanel(`flights · ${from}→${to}`, md.join("\n"));
    return lines.slice(0, 5).join("\n") + "\n(Flight options on Daniel's screen — speak just the best one or two. These are cached fares, live availability on tap.)";
  } catch {
    return null;
  }
}

export async function flightSearch(args: any): Promise<string> {
  const fix = (c: string) => METRO[c] ?? c;
  const tpFrom = fix(String(args.from ?? "").toUpperCase().trim());
  const tpTo = fix(String(args.to ?? "").toUpperCase().trim());
  const tp = await travelpayoutsFlights(tpFrom, tpTo, String(args.depart_date ?? ""), args.return_date ? String(args.return_date) : undefined);
  if (tp) return tp;
  const params: Record<string, string> = {
    engine: "google_flights",
    departure_id: fix(String(args.from ?? "").toUpperCase().trim()),
    arrival_id: fix(String(args.to ?? "").toUpperCase().trim()),
    outbound_date: String(args.depart_date ?? ""),
    currency: "GBP",
    hl: "en",
  };
  if (args.return_date) params.return_date = String(args.return_date);
  else params.type = "2"; // one-way
  const j = await serpapi(params);
  if (!j) return "Flight search unavailable right now.";
  if (j.error) return `Flight search said: ${String(j.error).slice(0, 200)} (tip: use specific airport codes like LHR, not city codes)`;
  const flights = [...(j.best_flights ?? []), ...(j.other_flights ?? [])].slice(0, 8);
  if (!flights.length) return "No flights found for those airports/dates.";
  const lines: string[] = [];
  const md: string[] = [`## Flights ${params.departure_id} → ${params.arrival_id} · ${params.outbound_date}${args.return_date ? " – " + args.return_date : ""}`, ""];
  let n = 0;
  for (const f of flights) {
    n++;
    const legs = f.flights ?? [];
    const airlines = [...new Set(legs.map((l: any) => l.airline))].join(" + ");
    const stops = legs.length - 1;
    const dur = Math.round((f.total_duration ?? 0) / 60 * 10) / 10;
    const price = f.price ? `£${f.price}` : "?";
    lines.push(`${airlines}: ${price}, ${dur}h, ${stops === 0 ? "direct" : `${stops} stop${stops > 1 ? "s" : ""}`}`);
    md.push(`${n}. **${airlines}** — ${price} · ${dur}h · ${stops === 0 ? "direct" : `${stops} stop${stops > 1 ? "s" : ""}`}`);
    for (const l of legs) md.push(`   - ${l.departure_airport?.id} ${l.departure_airport?.time?.slice(-5) ?? ""} → ${l.arrival_airport?.id} ${l.arrival_airport?.time?.slice(-5) ?? ""} (${l.flight_number ?? ""})`);
    md.push("");
  }
  if (j.search_metadata?.google_flights_url) md.push(`[Open in Google Flights](${j.search_metadata.google_flights_url})`);
  await showResultsPanel(`flights · ${params.departure_id}→${params.arrival_id}`, md.join("\n"));
  return lines.slice(0, 5).join("\n") + "\n(Full list with times is on Daniel's screen — speak only the best one or two.)";
}

export async function readUrl(url: string): Promise<string> {
  // Prefer Jina's reader (r.jina.ai) — clean article markdown, handles JS-heavy
  // pages far better than raw HTML stripping (mined from JARVIS-MARK5's
  // website-assistant). Fall back to raw fetch if it's unavailable.
  try {
    const clean = url.replace(/^https?:\/\//, "");
    const jr = await fetch(`https://r.jina.ai/https://${clean}`, {
      headers: { "user-agent": "Mozilla/5.0", "x-return-format": "markdown" },
      signal: AbortSignal.timeout(15000),
    });
    if (jr.ok) {
      const md = (await jr.text()).trim();
      if (md.length > 200) return md.slice(0, 9000);
    }
  } catch {
    /* fall through to raw */
  }
  try {
    const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }, redirect: "follow", signal: AbortSignal.timeout(15000) });
    const html = await r.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text.slice(0, 8000) || "Page had no readable text.";
  } catch (e: any) {
    return `Couldn't read that page: ${e?.message ?? e}`;
  }
}

export async function rentalsCalendar(args: any): Promise<string> {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(args.start_date ?? "")) ? String(args.start_date) : new Date().toISOString().slice(0, 10);
  const days = Math.min(Math.max(Number(args.days) || 7, 1), 30);
  const strip: any[] = await rentalQuery("calendar:getCalendarStrip", { accountSlug: null, startDate: start, days });
  if (!Array.isArray(strip)) return "Couldn't reach the rental calendar right now.";
  const spoken: string[] = [];
  const md: string[] = [`## Rental calendar · ${start} +${days}d`, ""];
  const short = (s: string) => String(s || "").split(/[|,]/)[0].split(/\s+/).slice(0, 4).join(" ");
  for (const day of strip) {
    const date = day.date ?? day.day ?? "";
    const away = (day.away ?? []).length;
    const pickups = (day.pickups ?? []).map((p: any) => short(p.items?.[0]?.name ?? p.imageAlt ?? "item"));
    const returns = (day.returns ?? []).map((p: any) => short(p.items?.[0]?.name ?? p.imageAlt ?? "item"));
    if (away || pickups.length || returns.length) {
      md.push(`**${date}** — ${away} out${pickups.length ? ` · pickup: ${pickups.join(", ")}` : ""}${returns.length ? ` · return: ${returns.join(", ")}` : ""}`);
      spoken.push(`${date}: ${away} out${pickups.length ? `, ${pickups.length} pickup` : ""}${returns.length ? `, ${returns.length} return` : ""}`);
    } else md.push(`**${date}** — clear`);
  }
  await showResultsPanel(`rentals · ${start}`, md.join("\n"));
  return (spoken.length ? spoken.join("\n") : `No rental activity between ${start} and +${days} days.`) + "\n(Full calendar is on Daniel's screen.)";
}

export async function rentalAvailability(args: any): Promise<string> {
  const item = String(args.item ?? "").trim();
  if (!item) return "Which item, sir?";
  const days = Math.min(Math.max(Number(args.days) || 21, 1), 60);
  const v = await rentalQuery("calendar:getItemAvailabilityForChat", { query: item, horizonDays: days, accountSlug: null });
  if (!v || typeof v !== "object") return "Couldn't reach the rental system right now.";
  if (!v.match_count) return `No gear matching "${item}" in the inventory.`;
  const lines: string[] = [];
  const md: string[] = [`## Availability · ${item}`, ""];
  for (const it of (v.items ?? []).slice(0, 6)) {
    const state = it.free_today
      ? `${it.free_units_today}/${it.qty} free today`
      : `booked out — next free ${it.next_free_date ?? "unknown"}`;
    lines.push(`${it.name}: ${state}`);
    md.push(`**${it.name}** (${it.kind}, qty ${it.qty}) — ${state}`);
    for (const b of (it.upcoming_bookings ?? []).slice(0, 4))
      md.push(`   - out ${b.pickup} → ${b.return ?? b.return_date ?? "?"} (${b.account ?? ""})`);
    md.push("");
  }
  await showResultsPanel(`availability · ${item}`, md.join("\n"));
  return lines.join("\n") + "\n(Details are on Daniel's screen.)";
}

