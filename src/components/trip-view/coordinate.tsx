"use client";
import "maplibre-gl/dist/maplibre-gl.css";
import type { ItineraryRouteLeg } from "./itinerary-route-leg";
import { sameCity } from "./trip-city-context";
import type { TripCityContext } from "./trip-city-context";

// The trip planner panel: a real dark 3D map (MapLibre globe projection on
// Carto's dark-matter street basemap) plus a reactive workspace. Persisted
// itinerary routes are deliberately rendered only from their stored geometry;
// a straight line between two markers is not a route and must never look like
// one here.

export type Coordinate = [number, number];

export type ItineraryItem = {
  id?: string;
  /** Durable city/base identity; a date can contain stops from several cities. */
  cityContextId?: string;
  placeId?: string;
  time?: string;
  durationMinutes?: number;
  title: string;
  kind: string;
  lat?: number;
  lng?: number;
  link?: string;
  note?: string;
  source?: string;
};

export type ItineraryRoute = {
  mode?: string;
  status?: string;
  coordinates?: Coordinate[];
  durationSeconds?: number;
  distanceMeters?: number;
  legs?: ItineraryRouteLeg[];
  attribution?: string;
};

export type ItineraryDay = {
  date: string;
  label?: string;
  status?: string;
  items: ItineraryItem[];
  route?: ItineraryRoute;
};

export type CityContext = TripCityContext;

export type TripDoc = {
  itinerary?: ItineraryDay[];
  cityContexts?: CityContext[];
  activeCityContextId?: string;
  status?: string;
  [key: string]: any;
};

export const GLASS = "rounded-xl border border-white/10 bg-white/[0.045] backdrop-blur-xl";

export const validLatLng = (lat: unknown, lng: unknown) =>
  typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90 && typeof lng === "number" && Number.isFinite(lng) && lng >= -180 && lng <= 180;

export const cityName = (value: unknown) => typeof value === "string" ? value.trim() : "";

export const belongsToCityContext = (
  entry: unknown,
  activeCityContext: CityContext | null,
  cityContexts: CityContext[],
) => {
  if (!activeCityContext) return cityContexts.length <= 1;
  const cityEntry = entry && typeof entry === "object" ? entry as { cityContextId?: unknown; city?: unknown } : {};
  const entryContextId = typeof cityEntry.cityContextId === "string" ? cityEntry.cityContextId : "";
  if (entryContextId) return entryContextId === activeCityContext.id;
  const entryCity = cityName(cityEntry.city);
  if (entryCity) return sameCity(entryCity, activeCityContext.city);
  // Older single-city documents did not carry a city or a context id. Keep
  // those entries visible only when there is no ambiguity to leak across.
  return cityContexts.length <= 1;
};

export type TripWorkspace = { id: string; storage: "draft" | "creation" };

export function tripWorkspaceArgs(workspace: TripWorkspace): Record<string, string> {
  return workspace.storage === "draft" ? { draft_id: workspace.id } : { creation_id: workspace.id };
}

