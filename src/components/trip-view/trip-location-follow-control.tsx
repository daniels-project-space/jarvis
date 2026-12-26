"use client";
import { useEffect, useRef, useState } from "react";
import { followTripCityContext } from "@/lib/trip-location-follow";
import { viewerFetch } from "@/lib/viewer-request";
import "maplibre-gl/dist/maplibre-gl.css";
import { GLASS, tripWorkspaceArgs } from "./coordinate";
import type { CityContext, ItineraryDay, ItineraryItem, TripWorkspace } from "./coordinate";
import { distanceText, durationSecondsText, durationText, routeModeLabel } from "./trip-city-context";
import { routeStatusText } from "./trip-offline-map-preflight";

/** Browser-only city following. Coordinates are never rendered, persisted, or sent to a service. */
export function TripLocationFollowControl({
  contexts,
  activeCityContextId,
  disabled,
  onSelect,
}: {
  contexts: CityContext[];
  activeCityContextId?: string;
  disabled?: boolean;
  onSelect: (cityContextId: string) => Promise<boolean>;
}) {
  const [following, setFollowing] = useState(false);
  const [status, setStatus] = useState<"off" | "requesting" | "following" | "unavailable" | "denied">("off");
  const contextsRef = useRef(contexts);
  const activeCityContextIdRef = useRef<string | undefined>(activeCityContextId);
  const lastActiveCityContextIdPropRef = useRef<string | undefined>(activeCityContextId);
  const pendingCityRef = useRef<string | undefined>(undefined);
  const selectRef = useRef(onSelect);

  useEffect(() => {
    contextsRef.current = contexts;
    selectRef.current = onSelect;
  }, [contexts, onSelect]);

  useEffect(() => {
    // A parent re-render caused by the selection itself still has the old
    // Convex value. Only replace an optimistic local selection when the
    // received selection actually changes.
    if (activeCityContextId !== lastActiveCityContextIdPropRef.current) {
      lastActiveCityContextIdPropRef.current = activeCityContextId;
      activeCityContextIdRef.current = activeCityContextId;
    }
  }, [activeCityContextId]);

  useEffect(() => {
    if (!disabled) return;
    setFollowing(false);
    setStatus("off");
  }, [disabled]);

  useEffect(() => {
    if (!following || disabled) return;
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setStatus("unavailable");
      setFollowing(false);
      return;
    }
    setStatus("requesting");
    const watchId = navigator.geolocation.watchPosition(
      (position) => {
        const context = followTripCityContext({
          contexts: contextsRef.current,
          currentContextId: activeCityContextIdRef.current,
          position: {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracyMeters: position.coords.accuracy,
          },
        });
        setStatus("following");
        if (!context || context.id === activeCityContextIdRef.current || pendingCityRef.current) return;
        pendingCityRef.current = context.id;
        void selectRef.current(context.id)
          .then((selected) => {
            // Convex will replace this optimistic value with the durable selection.
            // It prevents duplicate posts while that subscription update arrives.
            if (selected) activeCityContextIdRef.current = context!.id;
          })
          .catch(() => undefined)
          .finally(() => {
            pendingCityRef.current = undefined;
          });
      },
      (error) => {
        setStatus(error.code === error.PERMISSION_DENIED ? "denied" : "unavailable");
        setFollowing(false);
      },
      { enableHighAccuracy: false, maximumAge: 60_000, timeout: 15_000 },
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [disabled, following]);

  return (
    <div className="grid justify-items-end gap-1">
      <button
        type="button"
        aria-label={following ? "Stop following my location" : "Follow my location"}
        aria-pressed={following}
        disabled={disabled}
        onClick={() => {
          if (following) {
            setFollowing(false);
            setStatus("off");
          } else {
            setStatus("requesting");
            setFollowing(true);
          }
        }}
        className="rounded-md border border-cyan/25 bg-cyan/10 px-2 py-1 text-[9px] uppercase tracking-wider text-cyan hover:bg-cyan/20 disabled:opacity-40"
      >
        {following ? "following" : "follow location"}
      </button>
      {status !== "off" && (
        <div className="max-w-52 text-[9px] text-slate" aria-live="polite">
          {status === "following" && "Following your device locally; only a saved city selection is synced."}
          {status === "requesting" && "Requesting device location locally…"}
          {status === "denied" && "Location permission was denied; city selection remains manual."}
          {status === "unavailable" && "Live location is unavailable; city selection remains manual."}
        </div>
      )}
    </div>
  );
}

export async function retryTrip(workspace: TripWorkspace, doc: any) {
  const response = await viewerFetch("/api/tools", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "trip_plan",
      args: {
        ...tripWorkspaceArgs(workspace),
        destination: doc.destination,
        dest_iata: doc.destIata,
        origin_iata: doc.origin,
        depart_date: doc.departDate,
        return_date: doc.returnDate,
        adults: doc.adults,
        budget_total_gbp: doc.budgetGbp,
        include_flights: doc.includeFlights !== false,
        vibe: doc.vibe,
      },
    }),
  });
  const body = await response.json().catch(() => ({ result: "Travel search failed" }));
  if (!response.ok || /^Tool failed:/i.test(String(body.result ?? ""))) throw new Error(String(body.result ?? "Travel search failed"));
}

export async function refreshTripBookingReferences(workspace: TripWorkspace) {
  const response = await viewerFetch("/api/tools", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "bookings_check", args: tripWorkspaceArgs(workspace) }),
  });
  const body = await response.json().catch(() => ({ result: "Booking refresh failed" }));
  const result = String(body.result ?? "");
  if (!response.ok || /^Tool failed:/i.test(result)) throw new Error(result || "Booking refresh failed");
  return result;
}

export const gbp = (n?: number) => (n != null ? `£${Math.round(n).toLocaleString("en-GB")}` : "£?");

export const itineraryItemKey = (day: ItineraryDay, item: ItineraryItem, index: number) => item.id ?? `${day.date}:${index}:${item.title}`;

const itineraryKindColor = (kind?: string) => {
  if (kind === "flight") return "bg-amber";
  if (kind === "hotel" || kind === "stay") return "bg-cyan";
  if (kind === "transfer") return "bg-slate";
  return "bg-sky-400";
};

export function TripTimeline({
  days,
  activeDate,
  onSelectDay,
}: {
  days: ItineraryDay[];
  activeDate: string | null;
  onSelectDay: (date: string) => void;
}) {
  const day = days.find((candidate) => candidate.date === activeDate) ?? days[0];
  if (!day) {
    return (
      <div className={`${GLASS} p-4 text-center text-[12px] text-slate`}>
        Pick places to build a dated itinerary. JARVIS will add route timing only when a real route is available.
      </div>
    );
  }

  const route = day.route;
  const routeFacts = [durationSecondsText(route?.durationSeconds), distanceText(route?.distanceMeters)].filter(Boolean);
  const routeLabel = routeStatusText(route);
  const incomingLegFor = (item: ItineraryItem) =>
    item.id ? route?.legs?.find((leg) => leg.toItemId === item.id) : undefined;

  return (
    <section aria-label="Itinerary timeline" className="space-y-2.5">
      {days.length > 1 && (
        <div role="tablist" aria-label="Itinerary days" className="flex gap-1 overflow-x-auto pb-0.5">
          {days.map((candidate) => {
            const active = candidate.date === day.date;
            return (
              <button
                key={candidate.date}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectDay(candidate.date)}
                className={`shrink-0 rounded-lg px-2.5 py-1.5 text-left text-[10px] transition ${active ? "bg-cyan/15 text-cyan ring-1 ring-cyan/40" : "bg-white/[0.035] text-slate ring-1 ring-white/10 hover:text-ice"}`}
              >
                <span className="block font-medium uppercase tracking-wider">{candidate.label ?? candidate.date}</span>
                <span className="block text-[9px] opacity-70">{candidate.items?.length ?? 0} stops</span>
              </button>
            );
          })}
        </div>
      )}

      <div className={`${GLASS} overflow-hidden p-2.5`}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-0.5">
          <div>
            <div className="hud-label">{day.label ?? day.date}</div>
            {day.status && <div className="mt-0.5 text-[9px] uppercase tracking-wider text-slate">{day.status.replace(/_/g, " ")}</div>}
          </div>
          {routeLabel && <span className={`rounded-full border px-2 py-0.5 text-[9px] uppercase tracking-wider ${route?.status === "unavailable" ? "border-amber/30 text-amber" : "border-cyan/30 text-cyan"}`}>{routeLabel}</span>}
        </div>

        {route && (
          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-white/8 bg-black/20 px-2 py-1.5 text-[10px] text-slate">
            {routeModeLabel(route.mode) && <span className="uppercase tracking-wider text-ice/85">{routeModeLabel(route.mode)}</span>}
            {routeFacts.map((fact) => <span key={fact}>{fact}</span>)}
            {route.attribution && <span className="ml-auto text-[9px] text-slate/70">{route.attribution}</span>}
          </div>
        )}

        <div className="space-y-1.5">
          {(day.items ?? []).map((item, index) => {
            const itemKey = itineraryItemKey(day, item, index);
            const incomingLeg = incomingLegFor(item);
            const transferFacts = [routeModeLabel(route?.mode), durationSecondsText(incomingLeg?.durationSeconds), distanceText(incomingLeg?.distanceMeters)].filter(Boolean);
            const visitDuration = durationText(item.durationMinutes);
            return (
              <div key={itemKey} data-itinerary-item={itemKey}>
                {incomingLeg && transferFacts.length > 0 && (
                  <div className="ml-4 flex min-h-7 items-center gap-2 border-l border-dashed border-cyan/30 pl-3 text-[10px] text-cyan/90" aria-label={`Transfer to ${item.title}`}>
                    <span aria-hidden>↓</span>
                    <span>{transferFacts.join(" · ")}</span>
                  </div>
                )}
                <article className="flex gap-2.5 rounded-lg border border-white/8 bg-black/20 p-2.5 backdrop-blur-md transition hover:border-cyan/25">
                  <div className="w-[3.35rem] shrink-0 pt-0.5 text-right font-mono text-[11px] text-cyan">
                    {item.time || "time tbd"}
                  </div>
                  <span className={`mt-0.5 h-8 w-0.5 shrink-0 rounded ${itineraryKindColor(item.kind)}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-0.5">
                      <div className="min-w-0 text-[13px] font-medium text-ice">
                        {item.link ? (
                          <a href={item.link} target="_blank" rel="noreferrer" className="hover:text-cyan">
                            {item.title} ↗
                          </a>
                        ) : (
                          item.title
                        )}
                      </div>
                      {visitDuration && <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate">allow {visitDuration}</span>}
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-slate">
                      {item.kind && <span className="uppercase tracking-wider">{item.kind.replace(/_/g, " ")}</span>}
                      {item.source && <span>{item.source}</span>}
                      {item.note && <span>{item.note}</span>}
                    </div>
                  </div>
                </article>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export type EditableDayStop = { id: string; name: string; time: string };

