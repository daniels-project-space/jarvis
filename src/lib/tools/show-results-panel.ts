import "server-only";
import { convexMutation, convexQuery } from "../context";
import { searchOpenStreetMapPlaces } from "../openstreetmap";
import { RENTAL_URL } from "./rental-url";
import type { TravelPlace, TravelSearchOptions } from "./visual-scene-tool";
import type { TravelToolWorkspace } from "./travel-tool-workspace";

// Searches always land on Daniel's screen as a full result list, not just in
// the model's head — he asked for multiple visible results every time.
export async function showResultsPanel(title: string, md: string) {
  // no catch: if the panel write fails the tool must FAIL — seven callers
  // tell the model "it's on his screen" based on this succeeding
  await convexMutation("ui:setPanel", { type: "markdown", value: md.slice(0, 7000), title });
}

export async function rentalQuery(path: string, args: unknown): Promise<any> {
  try {
    const r = await fetch(`${RENTAL_URL}/api/query`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, args, format: "json" }),
    });
    return (await r.json()).value;
  } catch {
    return null;
  }
}

// Show a widget AND drop a recallable card in the stream (tap = re-show later).
export async function showWidget(widget: Record<string, unknown>, title: string, threadId?: string) {
  const json = JSON.stringify(widget);
  await convexMutation("ui:setPanel", { type: "widget", value: json, title });
  if (json.length < 3900)
    await convexMutation("chatQueue:postCard", { threadId: threadId || await activeThread(), type: "widget", value: json, title }).catch(
      () => {},
    );
}

// "2026-07-14" + "15:30" in Europe/London → epoch ms (DST-correct).
export function londonMs(date: string, time?: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = (time ?? "09:00").split(":").map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(guess).map((p) => [p.type, p.value]));
  const asLondon = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +(parts.hour === "24" ? 0 : parts.hour), +parts.minute);
  return guess - (asLondon - guess);
}

export const londonDateStr = (ms: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

export const londonTimeStr = (ms: number) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false }).format(ms);

// Owner-scale OpenStreetMap requests are rate-limited and cached by the adapter.
export type TravelProvider = "openstreetmap";

export async function searchTravelPlaces(
  textQuery: string,
  options: TravelSearchOptions = {},
): Promise<{ places: TravelPlace[]; provider: TravelProvider }> {
  const places = (await searchOpenStreetMapPlaces(textQuery, options)).map((place) => ({
    ...place,
    provider: "openstreetmap" as const,
  }));
  return { places, provider: "openstreetmap" };
}

export type CityBookingState = "active" | "upcoming";

export function exactTravelWorkspace(args: any): { workspace?: TravelToolWorkspace; error?: string } {
  const read = (field: string) => typeof args?.[field] === "string" ? args[field].trim() : "";
  const draftId = read("draft_id");
  const creationId = read("creation_id");
  const legacyTripId = read("trip_id");
  const count = [draftId, creationId, legacyTripId].filter(Boolean).length;
  if (count > 1) return { error: "Use exactly one travel workspace id: draft_id while planning or creation_id for a saved plan." };
  if (draftId) return { workspace: { id: draftId, storage: "draft", field: "draft_id" } };
  if (creationId) return { workspace: { id: creationId, storage: "creation", field: "creation_id" } };
  // Compatibility only: pre-draft releases emitted trip_id for permanent
  // creations. It never probes a draft table, so the authority boundary stays
  // explicit for all new workspaces.
  if (legacyTripId) return { workspace: { id: legacyTripId, storage: "creation", field: "trip_id" } };
  return {};
}

export async function activeThread(): Promise<string> {
  const t = await convexQuery("ui:getActiveThread", {});
  return typeof t === "string" && t ? t : "main";
}

export async function creationFiling(args: any, category?: string): Promise<{
  category?: string;
  project?: string;
  inquiry?: string;
  threadId: string;
}> {
  const project = String(args?.project ?? "").trim().slice(0, 80) || undefined;
  const inquiry = String(args?.inquiry ?? "").trim().slice(0, 80) || undefined;
  return { category, project, inquiry, threadId: await activeThread() };
}

