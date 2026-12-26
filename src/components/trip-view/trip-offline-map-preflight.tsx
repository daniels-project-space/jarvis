"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { viewerFetch } from "@/lib/viewer-request";
import "maplibre-gl/dist/maplibre-gl.css";
import { GLASS, cityName, tripWorkspaceArgs, validLatLng } from "./coordinate";
import type { Coordinate, ItineraryRoute, TripWorkspace } from "./coordinate";
import { KIND_COLOR, validRouteCoordinates } from "./trip-city-context";
import type { Marker } from "./trip-city-context";

type OfflineMapPreflightValue = {
  city?: unknown;
  at?: unknown;
  timeZone?: unknown;
  mapUrl?: unknown;
  todoStatus?: unknown;
  reminderStatus?: unknown;
  calendarProvider?: unknown;
  calendarStatus?: unknown;
  refreshState?: unknown;
  refreshError?: unknown;
  calendarRefreshRequired?: unknown;
};

function safeAppleMapsHandoff(value: unknown): string | null {
  try {
    const url = new URL(String(value ?? ""));
    return url.protocol === "https:" && url.hostname === "maps.apple.com" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function TripOfflineMapPreflight({ preflight }: { preflight: OfflineMapPreflightValue | undefined }) {
  const city = cityName(preflight?.city);
  const at = Number(preflight?.at);
  const mapUrl = safeAppleMapsHandoff(preflight?.mapUrl);
  if (!city || !Number.isFinite(at) || !mapUrl) return null;
  const timeZone = typeof preflight?.timeZone === "string" ? preflight.timeZone : undefined;
  let when = new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  try {
    when = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  } catch {
    // A corrupted historic time zone must never prevent the saved travel plan
    // from reopening; the server uses a validated zone when creating it.
  }
  const calendarName = "iCloud Calendar";
  const calendar = preflight?.calendarRefreshRequired === true
    ? "The itinerary changed, so prepare a fresh protected Calendar approval before adding or changing it."
    : preflight?.calendarStatus === "approval_required"
    ? `Prepare a fresh protected ${calendarName} approval in Jarvis chat when you are ready to add it.`
    : preflight?.calendarStatus === "scheduled"
      ? `The ${calendarName} reminder is scheduled.`
    : preflight?.calendarStatus === "needs_reconnect"
      ? `Reconnect ${calendarName} to prepare the calendar reminder.`
      : `Connect ${calendarName} to prepare the calendar reminder.`;
  const todo = preflight?.todoStatus === "needs_retry"
    ? "Hub to-do needs a retry."
    : preflight?.todoStatus === "existing"
      ? "Matching Hub to-do is already saved."
      : "Hub to-do is saved.";
  const refresh = preflight?.refreshState === "scheduled"
    ? "Gmail itinerary refresh is active for this exact saved trip."
    : preflight?.refreshState === "pending_google"
      ? "Gmail refresh is waiting for Jarvis's Google connection; the existing reminder stays unchanged."
      : preflight?.refreshState === "needs_flight_confirmation"
        ? "The selected Gmail flight changed or disappeared; Jarvis needs an exact confirmation before changing this reminder."
        : preflight?.refreshState === "needs_city_confirmation"
          ? "The booked stay changed; Jarvis needs an exact city confirmation before changing this reminder."
          : preflight?.refreshState === "pending_refresh"
            ? "Jarvis will retry the saved-trip refresh; the existing reminder stays unchanged."
            : preflight?.refreshState === "too_late"
              ? typeof preflight.refreshError === "string" && preflight.refreshError.trim()
                ? preflight.refreshError
                : "The safe window for automatic preflight refresh has closed; the durable reminder stays unchanged."
            : preflight?.refreshState === "draft_manual_only"
              ? "Save this trip to turn on exact Gmail itinerary refresh."
              : preflight?.refreshState === "pending_city_identity" || preflight?.refreshState === "pending_registry"
                ? "Jarvis needs one exact Gmail booked-stay identity before automatic refresh can begin."
                : "This preflight is manual-only.";
  return (
    <section aria-label="Apple Maps offline preflight" className={`${GLASS} mt-2 flex flex-wrap items-center justify-between gap-2 border-cyan/25 bg-cyan/[0.045] px-2.5 py-2`}>
      <div className="min-w-0">
        <div className="hud-label !text-cyan">Apple Maps · offline preflight</div>
        <div className="mt-0.5 text-[11px] font-medium text-ice">{city} · {when}</div>
        <p className="mt-0.5 max-w-xl text-[9px] leading-snug text-slate">Jarvis reminder is scheduled. {todo} {calendar} {refresh} Download and deletion remain in Maps: download {city}, then remove an old unused map in Offline Maps (or use Optimize Storage).</p>
      </div>
      <a href={mapUrl} target="_blank" rel="noreferrer" className="shrink-0 rounded-lg bg-cyan/15 px-2.5 py-1.5 text-[10px] font-medium text-cyan ring-1 ring-cyan/40 transition hover:bg-cyan/25" aria-label={`Open Apple Maps for ${city}`}>
        Open Apple Maps ↗
      </a>
    </section>
  );
}

export const routeStatusText = (route?: ItineraryRoute | null) => {
  switch (route?.status) {
    case "ready":
      return "route ready";
    case "searching":
    case "pending":
      return "routing…";
    case "unavailable":
      return "route unavailable";
    case "not_enough_points":
      return "add another mapped place to route";
    default:
      return route?.status ? route.status.replace(/_/g, " ") : null;
  }
};

export function MapView({
  center,
  markers,
  route,
  selected,
  onSelect,
}: {
  center: { lat: number; lng: number };
  markers: Marker[];
  route?: ItineraryRoute | null;
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerObjs = useRef<Map<string, any>>(new Map());
  const lastViewportRef = useRef("");
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [mapReady, setMapReady] = useState(false);
  const routeCoordinates = useMemo(() => validRouteCoordinates(route), [route]);

  useEffect(() => {
    let dead = false;
    (async () => {
      const maplibregl = (await import("maplibre-gl")).default;
      if (dead || !mountRef.current) return;
      const map = new maplibregl.Map({
        container: mountRef.current,
        style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
        center: [center.lng, center.lat],
        zoom: 11.2,
        pitch: 48,
        bearing: -12,
        attributionControl: { compact: true },
      });
      try {
        (map as any).setProjection({ type: "globe" }); // zoomed out = black globe
      } catch {
        /* older runtime — flat map still fine */
      }
      map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
      map.on("load", () => {
        map.addSource("itinerary-route", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        map.addLayer({
          id: "itinerary-route-glow",
          type: "line",
          source: "itinerary-route",
          paint: { "line-color": "#56d9ff", "line-width": 9, "line-opacity": 0.17, "line-blur": 4 },
        });
        map.addLayer({
          id: "itinerary-route",
          type: "line",
          source: "itinerary-route",
          paint: { "line-color": "#8cecff", "line-width": 3, "line-opacity": 0.94 },
        });
        setMapReady(true);
      });
      mapRef.current = map;
    })();
    return () => {
      dead = true;
      try {
        mapRef.current?.remove();
      } catch {
        /* gone */
      }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Markers, persisted route geometry, and the camera all react to the plan.
  // The route source intentionally remains empty when a route was unavailable.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    let dead = false;
    (async () => {
      const maplibregl = (await import("maplibre-gl")).default;
      if (dead || mapRef.current !== map) return;
      const seen = new Set<string>();
      for (const m of markers) {
        seen.add(m.key);
        const existing = markerObjs.current.get(m.key);
        const size = m.kind === "airport" ? 16 : m.locked ? 18 : 11;
        if (existing) {
          const el = existing.getElement() as HTMLDivElement;
          el.style.width = `${size}px`;
          el.style.height = `${size}px`;
          el.style.background = m.locked ? "#ffffff" : KIND_COLOR[m.kind];
          el.style.boxShadow = `0 0 ${m.locked || selected === m.key ? 18 : 9}px ${KIND_COLOR[m.kind]}`;
          el.style.outline = m.locked || selected === m.key ? `2px solid ${KIND_COLOR[m.kind]}` : "none";
          existing.setLngLat([m.lng, m.lat]);
          continue;
        }
        const el = document.createElement("div");
        el.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;cursor:pointer;background:${
          m.locked ? "#ffffff" : KIND_COLOR[m.kind]
        };box-shadow:0 0 9px ${KIND_COLOR[m.kind]};transition:all .25s ease;`;
        el.title = m.name;
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          onSelectRef.current(m.key);
        });
        const mk = new maplibregl.Marker({ element: el }).setLngLat([m.lng, m.lat]).addTo(map);
        markerObjs.current.set(m.key, mk);
      }
      for (const [k, mk] of markerObjs.current) {
        if (!seen.has(k)) {
          mk.remove();
          markerObjs.current.delete(k);
        }
      }

      const routeSource = map.getSource("itinerary-route");
      if (routeSource) {
        (routeSource as any).setData({
          type: "FeatureCollection",
          features:
            routeCoordinates.length > 1
              ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: routeCoordinates } }]
              : [],
        });
      }

      // A newly discussed route/day or updated coordinates should move the
      // camera. Selection changes deliberately do not reset the user's view.
      const viewportPoints: Coordinate[] = routeCoordinates.length > 1 ? routeCoordinates : markers.map((marker) => [marker.lng, marker.lat]);
      const viewportKey = JSON.stringify({ center, points: viewportPoints });
      if (viewportKey === lastViewportRef.current) return;
      lastViewportRef.current = viewportKey;
      if (viewportPoints.length > 1) {
        const bounds = new maplibregl.LngLatBounds();
        viewportPoints.forEach((point) => bounds.extend(point));
        map.fitBounds(bounds, { padding: 60, pitch: 42, duration: 1100, maxZoom: 13 });
      } else if (viewportPoints.length === 1) {
        map.easeTo({ center: viewportPoints[0], zoom: 12.4, duration: 850 });
      } else if (validLatLng(center.lat, center.lng)) {
        map.easeTo({ center: [center.lng, center.lat], duration: 850 });
      }
    })();
    return () => {
      dead = true;
    };
  }, [center, markers, routeCoordinates, selected, mapReady]);

  return <div ref={mountRef} className="h-full w-full [&_.maplibregl-ctrl-attrib]:!bg-black/40 [&_.maplibregl-ctrl-attrib]:!text-[9px]" />;
}

export async function tripTool(workspace: TripWorkspace, action: string, extra: Record<string, unknown> = {}) {
  const workspaceArgs = tripWorkspaceArgs(workspace);
  const response = await viewerFetch("/api/tools", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: action === "finalize" ? "trip_finalize" : "trip_update",
      args: action === "finalize" ? { ...workspaceArgs, ...extra } : { ...workspaceArgs, action, ...extra },
    }),
  });
  const body = await response.json().catch(() => ({ result: "Travel action failed" }));
  const result = String(body.result ?? "");
  if (!response.ok || /^Tool failed:/i.test(result)) throw new Error(result || "Travel action failed");
  return result;
}

