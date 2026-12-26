import "server-only";
import { convexMutation, convexQuery } from "../context";
import { getServiceSecrets } from "../vault";
import type { ConfirmedBooking } from "../booking-email";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { mergeVisualScene, parseVisualSceneJson, type VisualScene } from "../visual-scene";
import type { TravelMapPoint } from "../travel-map";
import type { OpenStreetMapPlace } from "../openstreetmap";
import { creationFiling, showWidget } from "./show-results-panel";
import type { CityBookingState, TravelProvider } from "./show-results-panel";

export async function visualSceneTool(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const action = ["create", "update", "show", "focus"].includes(String(args.action)) ? String(args.action) : "create";
  let existing: any = null;
  let sceneId = args.scene_id ? String(args.scene_id) : "";

  if (action !== "create") {
    if (!sceneId) {
      const panel: any = await convexQuery("ui:getPanel", {}).catch(() => null);
      if (panel?.type === "scene") {
        try { sceneId = String(JSON.parse(panel.value)?.creationId ?? ""); } catch { /* use latest */ }
      }
    }
    existing = sceneId
      ? await convexQuery("creations:get", { id: sceneId }).catch(() => null)
      : await convexQuery("creations:latest", { kind: "scene", titleMatch: args.title ? String(args.title) : undefined }).catch(() => null);
    if (!existing?.data) return "TOOL DID NOTHING: no matching visual workspace exists yet — use action=create.";
    sceneId = String(existing._id);
  }

  if (action === "show") {
    await convexMutation("ui:setPanel", { type: "scene", value: JSON.stringify({ creationId: sceneId }), title: `visual · ${existing.title}` });
    return `Visual workspace "${existing.title}" is back on screen (scene_id ${sceneId}).`;
  }

  const current: VisualScene | null = existing?.data ? parseVisualSceneJson(existing.data, existing.title) : null;
  const input = {
    ...args,
    focusBlockId: Object.prototype.hasOwnProperty.call(args, "focus_block_id") ? args.focus_block_id : undefined,
    blocks: action === "focus" ? [] : args.blocks,
  } as Record<string, unknown>;
  let scene = mergeVisualScene(current, input);
  if (!scene.blocks.length && !scene.capability)
    return "TOOL DID NOTHING: add at least one visual block or choose a capability.";

  if (action === "create") {
    const filing = await creationFiling(args, "visual workspaces");
    sceneId = String(await convexMutation("creations:create", {
      kind: "scene",
      title: scene.title,
      data: JSON.stringify(scene),
      ...filing,
      ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}),
    }));
    await convexMutation("chatQueue:postCard", {
      threadId: filing.threadId,
      type: "scene",
      value: JSON.stringify({ creationId: sceneId }),
      title: scene.title,
    }).catch(() => {});
  } else {
    let write: any = await convexMutation("creations:updateScene", {
      id: sceneId,
      expectedUpdatedAt: existing.updatedAt,
      title: scene.title,
      data: JSON.stringify(scene),
      ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}),
    });
    if (!write?.ok && write?.reason === "conflict" && write.data) {
      // Another agent landed first. Rebase the same stable-id patch once; do
      // not make Daniel arbitrate harmless concurrent visual composition.
      scene = mergeVisualScene(parseVisualSceneJson(write.data, write.title), input);
      write = await convexMutation("creations:updateScene", {
        id: sceneId,
        expectedUpdatedAt: write.updatedAt,
        title: scene.title,
        data: JSON.stringify(scene),
        ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}),
      });
    }
    if (!write?.ok) return "TOOL DID NOTHING: the visual workspace changed concurrently; show it and retry the patch.";
  }
  await convexMutation("ui:setPanel", {
    type: "scene",
    value: JSON.stringify({ creationId: sceneId }),
    title: `visual · ${scene.title}`,
  });
  const verb = action === "focus" ? "focused" : action === "update" ? "updated" : "created";
  return `Visual workspace "${scene.title}" ${verb} live (scene_id ${sceneId}; blocks: ${scene.blocks.map((block) => block.id).join(", ") || "bound capability"}). Keep this id and patch stable blocks as the conversation evolves.`;
}

export async function projectGoalTool(args: any): Promise<string> {
  const action = ["review", "upsert", "advance", "block", "achieve"].includes(String(args.action)) ? String(args.action) : "review";
  const project = String(args.project ?? "").trim().toLowerCase();
  const goals: any[] = (await convexQuery("projectIntelligence:listGoals", {
    project: project || undefined,
    limit: 60,
  }).catch(() => [])) ?? [];

  if (action === "review") {
    const existing: any = await convexQuery("creations:latest", { kind: "scene", titleMatch: "project portfolio" }).catch(() => null);
    if (existing?._id) {
      await convexMutation("ui:setPanel", { type: "scene", value: JSON.stringify({ creationId: String(existing._id) }), title: "visual · Project portfolio" });
    } else {
      await visualSceneTool({ action: "create", title: "Project portfolio", subtitle: "Purpose, live provider state and durable outcomes", capability: "project_portfolio" });
    }
    const active = goals.filter((goal) => goal.status === "active").length;
    const blocked = goals.filter((goal) => goal.status === "blocked").length;
    return `Live project portfolio is on screen. ${active} durable goal${active === 1 ? "" : "s"} active${blocked ? `, ${blocked} blocked` : ""}; provider health and purpose are separate signals.`;
  }

  const title = String(args.title ?? "").trim();
  if (!project || !title) return "TOOL DID NOTHING: project and goal title are required.";
  const existing = goals.find((goal) => goal.title.toLowerCase() === title.toLowerCase()) ??
    goals.find((goal) => goal.title.toLowerCase().includes(title.toLowerCase()) || title.toLowerCase().includes(goal.title.toLowerCase()));
  const outcome = String(args.outcome ?? existing?.outcome ?? "").trim();
  if (!outcome) return "TOOL DID NOTHING: a new goal needs an observable outcome, not just a title.";
  const status = action === "block" ? "blocked" : action === "achieve" ? "achieved" : "active";
  const id = await convexMutation("projectIntelligence:upsertGoal", {
    project,
    title: existing?.title ?? title,
    outcome,
    status,
    priority: Number.isFinite(Number(args.priority)) ? Number(args.priority) : existing?.priority,
    progress: action === "achieve" ? 100 : Number.isFinite(Number(args.progress)) ? Number(args.progress) : existing?.progress,
    nextAction: args.next_action !== undefined ? String(args.next_action) : existing?.nextAction,
    blockedBy: action === "block" ? String(args.blocked_by ?? "Unspecified blocker") : args.blocked_by !== undefined ? String(args.blocked_by) : existing?.blockedBy,
    evidence: Array.isArray(args.evidence) ? [...(existing?.evidence ?? []), ...args.evidence.map(String)].slice(-20) : existing?.evidence,
    owner: args.owner !== undefined ? String(args.owner) : existing?.owner,
  });
  return `Project outcome ${id} ${existing ? "updated" : "created"}: ${project} · ${existing?.title ?? title} is ${status}${action === "achieve" ? " with evidence recorded" : ""}.`;
}

export async function chartTool(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const title = String(args.title ?? "Chart").slice(0, 80);
  const widget: Record<string, any> = {
    kind: "stats",
    title,
    kpis: (Array.isArray(args.kpis) ? args.kpis : []).slice(0, 6).map((k: any) => ({
      label: String(k.label).slice(0, 24),
      value: Number(k.value) || 0,
      prefix: k.prefix ? String(k.prefix) : undefined,
      suffix: k.suffix ? String(k.suffix) : undefined,
    })),
    series: (Array.isArray(args.series) ? args.series : []).slice(0, 14).map((s: any) => ({ label: String(s.label).slice(0, 12), value: Number(s.value) || 0 })),
    seriesLabel: args.series_label ? String(args.series_label) : undefined,
    bars: (Array.isArray(args.bars) ? args.bars : []).slice(0, 8).map((b: any) => ({ label: String(b.label).slice(0, 32), value: Number(b.value) || 0, note: b.note ? String(b.note) : "" })),
    barsLabel: args.bars_label ? String(args.bars_label) : undefined,
  };
  if (!widget.kpis.length && !widget.series.length && !widget.bars.length) return "Give me some numbers to chart (kpis, series or bars).";
  await showWidget(widget, title);
  await convexMutation("creations:create", {
    kind: "chart",
    title,
    data: JSON.stringify(widget),
    ...(await creationFiling(args, "charts")),
    ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}),
  });
  return `Chart "${title}" is on screen and saved in the creations library. Speak one takeaway.`;
}

// News as a cinematic feed: hero cards with images fading through, then a grid.
export async function newsToday(args: any): Promise<string> {
  const topic = args.topic ? String(args.topic).trim() : "";
  const { searchNews } = await import("../search");
  const raw = await searchNews(topic || null);
  const items = raw
    .filter((n) => n.title)
    .slice(0, 12)
    .map((n) => ({
      image: n.image,
      title: n.title,
      subtitle: `${n.source}${n.date ? " · " + n.date : ""}`,
      url: n.link,
    }));
  if (!items.length) return "No picture-worthy stories found right now.";
  await showWidget({ kind: "feed", mode: "news", label: topic ? `news · ${topic}` : "news of the day", items }, `news · ${topic || "today"}`);
  return (
    `NEWS FEED is playing on screen (hero cards, then the grid). Headlines: ` +
    items.slice(0, 6).map((i) => i.title).join(" | ") +
    ` — speak a natural 2-line digest of the most important 2-3, with your read on them.`
  );
}

// Spotify search → visual feed with album art (client-credentials flow).
let spotifyToken: { value: string; until: number } | null = null;

export async function musicSearch(args: any): Promise<string> {
  const query = String(args.query ?? "").trim();
  if (!query) return "What music?";
  try {
    if (!spotifyToken || spotifyToken.until < Date.now()) {
      const creds = await (await import("../vault")).getServiceSecrets("spotify");
      const id = creds.SPOTIFY_CLIENT_ID ?? creds.CLIENT_ID;
      const secret = creds.SPOTIFY_CLIENT_SECRET ?? creds.CLIENT_SECRET;
      if (!id || !secret) return "Spotify credentials missing from the vault.";
      const r = await fetch("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        },
        body: "grant_type=client_credentials",
      });
      const tokenBody = await r.text();
      let tj: any = {};
      try {
        tj = JSON.parse(tokenBody);
      } catch {
        return `Spotify token endpoint answered non-JSON (${r.status}): ${tokenBody.slice(0, 140)}`;
      }
      if (!tj.access_token) return `Spotify auth failed: ${JSON.stringify(tj).slice(0, 120)}`;
      spotifyToken = { value: tj.access_token, until: Date.now() + (tj.expires_in - 60) * 1000 };
    }
    const searchRes = await fetch(`https://api.spotify.com/v1/search?type=track&limit=10&q=${encodeURIComponent(query)}`, {
      headers: { Authorization: `Bearer ${spotifyToken.value}`, "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    });
    const searchBody = await searchRes.text();
    let sr: any = {};
    try {
      sr = JSON.parse(searchBody);
    } catch {
      spotifyToken = null; // maybe a stale/garbled token — refetch next time
      return `Spotify search answered non-JSON (${searchRes.status}): ${searchBody.slice(0, 140)}`;
    }
    const items = (sr?.tracks?.items ?? []).map((t: any) => ({
      image: t.album?.images?.[0]?.url ?? "",
      title: String(t.name).slice(0, 80),
      subtitle: `${t.artists?.map((a: any) => a.name).join(", ")} · ${t.album?.name ?? ""}`.slice(0, 90),
      url: t.external_urls?.spotify ?? "",
    })).filter((i: any) => i.image);
    if (!items.length) return `Nothing on Spotify for "${query}".`;
    await showWidget({ kind: "feed", mode: "music", label: `music · ${query}`, items }, `music · ${query.slice(0, 30)}`);
    return `MUSIC FEED on screen (album art, tap opens Spotify): ${items.slice(0, 5).map((i: any) => `${i.title} — ${i.subtitle.split("·")[0]}`).join(" | ")}. Speak your pick and why.`;
  } catch (e: any) {
    return `Spotify search failed: ${e?.message ?? e}`;
  }
}

export type TravelPlace = OpenStreetMapPlace & {
  provider: TravelProvider;
};

export type TravelSearchOptions = {
  center?: TravelMapPoint;
  radiusMetres?: number;
  maxResults?: number;
};

export type LocalTravelBooking = {
  booking: ConfirmedBooking;
  place: TravelPlace;
  state: CityBookingState;
};

export const MAX_CITY_BOOKING_CANDIDATES = 3;

export const CITY_BOOKING_SEARCH_RADIUS_METRES = 30_000;

export const CITY_BOOKING_MAX_DISTANCE_KM = 35;

export function cityBookingState(booking: ConfirmedBooking, now = Date.now()): CityBookingState | undefined {
  const start = Number(booking.start);
  const end = Number(booking.end ?? booking.start);
  // A city reference is deliberately time-bounded. Do not keep an old or
  // undated Gmail stay visible just because it happens to geocode nearby.
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end < now) return undefined;
  return start <= now && now <= end ? "active" : "upcoming";
}

