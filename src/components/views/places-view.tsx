"use client";
import { useEffect, useRef, useState } from "react";
import type { Place, PlacesWidget, TravelImagePreview } from "./place";

// One panel contract powers both live "near me" results and explicit city maps.
// Centre, booking base and route geometry are labelled independently.
export function PlacesView({ value }: { value: string }) {
  let w: PlacesWidget | null = null;
  try {
    w = JSON.parse(value);
  } catch {
    /* noop */
  }
  const mapEl = useRef<HTMLDivElement>(null);
  const mapObj = useRef<any>(null);
  const [sel, setSel] = useState(0);
  const [mapError, setMapError] = useState("");
  const [imagePreview, setImagePreview] = useState<TravelImagePreview | null>(null);
  const items = w?.items ?? [];
  const center = w?.center;
  const base = w?.base;
  const route = w?.route;

  useEffect(() => {
    if (!mapEl.current || !center || !Number.isFinite(center.lat) || !Number.isFinite(center.lng) || mapObj.current) return;
    let cancelled = false;
    (async () => {
      try {
        const maplibregl = (await import("maplibre-gl")).default;
        await import("maplibre-gl/dist/maplibre-gl.css");
        if (cancelled || !mapEl.current) return;
        const map = new maplibregl.Map({
          container: mapEl.current,
          style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
          center: [center.lng, center.lat],
          zoom: 13,
          attributionControl: { compact: true },
        });
        mapObj.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
        map.on("load", () => {
          if (cancelled) return;
          const routeCoordinates = (route?.coordinates ?? []).filter((point) =>
            Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]),
          );
          if (routeCoordinates.length > 1) {
            map.addSource("jarvis-travel-order", {
              type: "geojson",
              data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: routeCoordinates } },
            });
            map.addLayer({
              id: "jarvis-travel-order", type: "line", source: "jarvis-travel-order",
              layout: { "line-cap": "round", "line-join": "round" },
              paint: { "line-color": "#fbbf24", "line-width": 3, "line-opacity": 0.72, "line-dasharray": [1.5, 2] },
            });
          }

          const centerMarker = document.createElement("div");
          centerMarker.title = center.label ?? "Map centre";
          centerMarker.setAttribute("aria-label", centerMarker.title);
          centerMarker.style.cssText = center.source === "saved_location"
            ? "width:15px;height:15px;border-radius:9999px;background:#00ff88;border:2px solid #071018;box-shadow:0 0 0 6px rgba(0,255,136,.22),0 0 14px rgba(0,255,136,.72);"
            : "width:12px;height:12px;border-radius:9999px;background:#67e8f9;border:3px solid #071018;box-shadow:0 0 0 2px rgba(103,232,249,.55);";
          new maplibregl.Marker({ element: centerMarker }).setLngLat([center.lng, center.lat]).addTo(map);

          const bounds = new maplibregl.LngLatBounds([center.lng, center.lat], [center.lng, center.lat]);
          if (Number.isFinite(base?.lat) && Number.isFinite(base?.lng)) {
            const baseMarker = document.createElement("div");
            baseMarker.title = `${base?.label ?? "Booking base"}${base?.address ? ` · ${base.address}` : ""}`;
            baseMarker.setAttribute("aria-label", baseMarker.title);
            baseMarker.textContent = "⌂";
            baseMarker.style.cssText = "display:grid;place-items:center;width:30px;height:30px;border-radius:10px;background:#fbbf24;color:#111827;border:2px solid #111827;font:800 16px system-ui;box-shadow:0 3px 14px rgba(0,0,0,.65);";
            new maplibregl.Marker({ element: baseMarker, anchor: "bottom" }).setLngLat([base!.lng!, base!.lat!]).addTo(map);
            bounds.extend([base!.lng!, base!.lat!]);
          }
          items.forEach((place, index) => {
            if (!Number.isFinite(place.lat) || !Number.isFinite(place.lng)) return;
            const marker = document.createElement("button");
            marker.type = "button";
            marker.title = `${index + 1}. ${place.name}`;
            marker.setAttribute("aria-label", marker.title);
            marker.style.cssText = "display:grid;place-items:center;width:27px;height:27px;border-radius:9999px 9999px 9999px 2px;transform:rotate(45deg);background:#0b1220;border:2px solid #00ff88;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.6);";
            marker.innerHTML = `<span style="transform:rotate(-45deg);color:#00ff88;font:600 11px system-ui;">${index + 1}</span>`;
            marker.onclick = () => setSel(index);
            new maplibregl.Marker({ element: marker, anchor: "bottom" }).setLngLat([place.lng, place.lat]).addTo(map);
            bounds.extend([place.lng, place.lat]);
          });
          map.fitBounds(bounds, { padding: 70, maxZoom: 15, duration: 600 });
        });
      } catch {
        if (!cancelled) setMapError("The interactive basemap could not load. Place details and directions remain available.");
      }
    })();
    return () => {
      cancelled = true;
      mapObj.current?.remove?.();
      mapObj.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    if (!imagePreview) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setImagePreview(null);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [imagePreview]);

  if (!w || !center || !items.length) return <div className="flex flex-1 items-center justify-center text-sm text-slate">No mapped places matched this request.</div>;
  const origin = Number.isFinite(base?.lat) && Number.isFinite(base?.lng)
    ? { lat: base!.lat!, lng: base!.lng! }
    : center;
  const dir = (p: Place, mode: string) => {
    const engine = mode === "walking"
      ? "fossgis_osrm_foot"
      : mode === "bicycling"
        ? "fossgis_osrm_bike"
      : "fossgis_osrm_car";
    return `https://www.openstreetmap.org/directions?engine=${engine}&route=${origin.lat}%2C${origin.lng}%3B${p.lat}%2C${p.lng}`;
  };
  const routeUrl = route?.directionsUrl;
  const routeDistance = route?.distanceMeters != null
    ? `${Math.round(route.distanceMeters / 100) / 10} km`
    : undefined;
  const formatRouteDuration = (seconds: number) => {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60 ? `${minutes % 60}m` : ""}`.trim() : `${minutes} min`;
  };
  const formatStayWindow = (start?: number, end?: number, timeZone?: string) => {
    if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
    const format = (zone?: string) => new Intl.DateTimeFormat("en-GB", {
      day: "numeric", month: "short", year: "numeric", timeZone: zone,
    });
    try {
      const dateFormat = format(timeZone);
      const startText = dateFormat.format(new Date(start!));
      const endText = dateFormat.format(new Date(end!));
      return startText === endText ? startText : `${startText} – ${endText}`;
    } catch {
      const dateFormat = format("UTC");
      const startText = dateFormat.format(new Date(start!));
      const endText = dateFormat.format(new Date(end!));
      return startText === endText ? startText : `${startText} – ${endText}`;
    }
  };
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col @min-[760px]:flex-row">
      <div className="relative h-56 w-full shrink-0 overflow-hidden bg-[#071018] @min-[760px]:h-auto @min-[760px]:flex-1">
        <div ref={mapEl} className="absolute inset-0" />
        {mapError && <div className="absolute inset-x-3 bottom-3 rounded-lg border border-amber/25 bg-[#071018]/90 p-2 text-[11px] text-amber backdrop-blur">{mapError}</div>}
        <div className="pointer-events-none absolute left-3 top-3 max-w-[75%] rounded-lg border border-white/10 bg-[#071018]/80 px-2.5 py-2 backdrop-blur">
          <div className="text-[10px] uppercase tracking-[.14em] text-cyan/75">map centre</div>
          <div className="truncate text-xs font-medium text-ice">{center.label ?? w.locationLabel ?? "Selected area"}</div>
          {center.detail && <div className="truncate text-[10px] text-slate">{center.detail}</div>}
          {center.source === "saved_location" && <div className="mt-0.5 text-[9px] text-emerald-300/80">live device location · expires automatically when stale</div>}
          {center.source === "current_state" && <div className="mt-0.5 text-[9px] text-cyan/70">recent conversation location · superseded by newer live movement</div>}
        </div>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-3 @min-[760px]:w-[min(380px,38%)] @min-[760px]:flex-none">
        <div className="hud-label">{w.locationLabel ?? center.label ?? "map"} · {w.query}</div>
        {w.provider === "openstreetmap" && <div className="mt-1 text-[10px] text-slate">Place data © OpenStreetMap contributors</div>}
        {w.preferences && <div className="mb-2 mt-1 text-[11px] leading-relaxed text-slate">Taste: {w.preferences}</div>}
        {base && (
          <div className="mb-2.5 rounded-xl border border-amber/25 bg-amber/[0.07] p-2.5">
            <div className="text-[9px] uppercase tracking-[.14em] text-amber/75">{route ? "starting base" : "booked stay · reference"} · {base.source ?? "booking"}</div>
            <div className="mt-0.5 text-sm font-medium text-ice">{base.label}</div>
            {base.address && <div className="text-[10px] leading-relaxed text-slate">{base.address}</div>}
            {base.stayStatus && (
              <div className="mt-1 text-[10px] font-medium text-amber">
                {base.stayStatus === "active" ? "active now" : "upcoming"}
                {formatStayWindow(base.start, base.end, base.timeZone) ? ` · ${formatStayWindow(base.start, base.end, base.timeZone)}` : ""}
              </div>
            )}
            {base.checkedAt && <div className="mt-0.5 text-[9px] text-slate">Refreshed from connected Gmail for this map</div>}
          </div>
        )}
        {w.booking?.requested && w.booking.status !== "matched" && w.booking.message && (
          <div className="mb-2.5 rounded-xl border border-amber/25 bg-amber/[0.07] p-2.5 text-[11px] leading-relaxed text-amber">
            {w.booking.message}
          </div>
        )}
        {route && (
          <div className="mb-2.5 rounded-xl border border-amber/20 bg-white/[0.035] p-2.5">
            <div className="text-[11px] font-medium text-amber">{route.label ?? "Suggested stop order"}</div>
            {route.note && <div className="mt-0.5 text-[10px] leading-relaxed text-slate">{route.note}</div>}
            {route.durationSeconds != null && (
              <div className="mt-1.5 text-[11px] font-medium text-ice">
                {formatRouteDuration(route.durationSeconds)}{routeDistance ? ` · ${routeDistance}` : ""}
              </div>
            )}
            {route.legs?.length ? (
              <ol className="mt-1.5 space-y-0.5 border-l border-amber/20 pl-2 text-[10px] leading-relaxed text-slate">
                {route.legs.map((leg, index) => (
                  <li key={`${leg.to}-${index}`}>
                    <span className="text-amber/85">{index + 1}. {leg.to}</span>
                    {` · ${formatRouteDuration(leg.durationSeconds)}${leg.distanceMeters != null ? ` · ${Math.round(leg.distanceMeters / 10) / 100} km` : ""}`}
                  </li>
                ))}
              </ol>
            ) : null}
            {route.attribution && <div className="mt-1 text-[9px] text-slate">{route.attribution}</div>}
            {routeUrl && (
              <a href={routeUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex rounded-lg border border-amber/25 bg-amber/10 px-2 py-1 text-[10px] text-amber transition hover:bg-amber/15">
                open multi-stop route ↗
              </a>
            )}
          </div>
        )}
        <div className="space-y-2.5">
          {items.map((p, i) => (
            <div
              key={i}
              onClick={() => {
                setSel(i);
                mapObj.current?.flyTo?.({ center: [p.lng, p.lat], zoom: 16, duration: 500 });
              }}
              className={`frost cursor-pointer p-3 transition ${sel === i ? "!border-cyan/50" : ""}`}
            >
              <div className="flex items-start gap-2">
                <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-cyan/15 font-mono text-[11px] text-cyan ring-1 ring-cyan/40">{i + 1}</span>
                {p.wikipediaArticle?.thumbnailUrl && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setImagePreview({
                        title: p.wikipediaArticle!.title,
                        thumbnailUrl: p.wikipediaArticle!.thumbnailUrl!,
                        articleUrl: p.wikipediaArticle!.articleUrl,
                        attribution: p.wikipediaArticle!.attribution,
                      });
                    }}
                    title={`Expand ${p.wikipediaArticle.title}`}
                    aria-label={`Expand image for ${p.wikipediaArticle.title}`}
                    className="mt-0.5 h-14 w-16 shrink-0 overflow-hidden rounded-md bg-white/5 ring-1 ring-white/10 transition hover:ring-cyan/45"
                  >
                    {/* Source-attributed Wikimedia thumbnail: never proxy it through paid image optimisation. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={p.wikipediaArticle.thumbnailUrl}
                      alt={p.wikipediaArticle.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  </button>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-ice">{p.name}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                    {p.dist != null && <span className="text-cyan/80">{p.dist} km</span>}
                    {p.rating != null && <span className="text-amber">★ {p.rating}{p.reviews ? ` (${p.reviews})` : ""}</span>}
                    {p.openNow != null && <span className={p.openNow ? "text-emerald-400" : "text-red-400"}>{p.openNow ? "open now" : "closed"}</span>}
                  </div>
                  {p.hoursToday && <div className="mt-0.5 text-[11px] text-slate">Today: {p.hoursToday}</div>}
                  {p.openingHours && <div className="mt-0.5 text-[11px] text-slate">Hours (OpenStreetMap): {p.openingHours}</div>}
                  {p.charge && <div className="mt-0.5 text-[11px] text-amber/85">Entry (OpenStreetMap; verify): {p.charge}</div>}
                  <div className="truncate text-[10px] text-slate">{p.address}</div>
                  {(p.websiteUrl || p.wikipedia?.articleUrl || p.wikipediaArticle?.articleUrl) && (
                    <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px]">
                      {p.websiteUrl && (
                        <a href={p.websiteUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-cyan/70 transition hover:text-cyan">
                          site (OSM) ↗
                        </a>
                      )}
                      {(p.wikipediaArticle?.articleUrl ?? p.wikipedia?.articleUrl) && (
                        <a href={p.wikipediaArticle?.articleUrl ?? p.wikipedia!.articleUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-cyan/70 transition hover:text-cyan">
                          Wikipedia ↗
                        </a>
                      )}
                    </div>
                  )}
                  {p.wikipediaArticle?.thumbnailUrl && <div className="mt-0.5 text-[9px] text-slate">{p.wikipediaArticle.attribution}</div>}
                  <div className="mt-2 flex gap-1.5">
                    {[["walking", "🚶"], ["bicycling", "🚲"], ["driving", "🚗"]].map(([m, ic]) => (
                      <a key={m} href={dir(p, m)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} title={m} className="rounded-lg bg-white/5 px-2 py-1 text-xs ring-1 ring-white/10 transition hover:bg-cyan/15 hover:ring-cyan/40">
                        {ic}
                      </a>
                    ))}
                    {p.mapsUri && (
                      <a href={p.mapsUri} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="ml-auto rounded-lg px-2 py-1 text-[10px] text-cyan/70 transition hover:text-cyan">
                        maps ↗
                      </a>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      </div>
      {imagePreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Image preview: ${imagePreview.title}`}
          onClick={() => setImagePreview(null)}
          className="fixed inset-0 z-[100] grid place-items-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div onClick={(event) => event.stopPropagation()} className="relative max-h-[92dvh] w-full max-w-4xl overflow-auto rounded-2xl border border-white/15 bg-[#071018] p-3 shadow-2xl">
            <button type="button" onClick={() => setImagePreview(null)} aria-label="Close image preview" className="absolute right-5 top-5 z-10 grid size-10 place-items-center rounded-full bg-black/65 text-lg text-white ring-1 ring-white/20 hover:bg-black/85">×</button>
            {/* The URL was allowed only from an exact OSM-linked Wikipedia article. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imagePreview.thumbnailUrl} alt={imagePreview.title} referrerPolicy="no-referrer" className="max-h-[78dvh] w-full rounded-xl object-contain" />
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-2 text-[11px] text-slate">
              <span>{imagePreview.attribution}</span>
              <a href={imagePreview.articleUrl} target="_blank" rel="noopener noreferrer" className="text-cyan hover:text-cyan/80">Open source article ↗</a>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

