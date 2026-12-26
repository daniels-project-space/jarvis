"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useJarvisQuery } from "@/lib/secure-convex";
import "maplibre-gl/dist/maplibre-gl.css";
import { GLASS, belongsToCityContext, cityName, validLatLng } from "./coordinate";
import type { ItineraryDay, ItineraryRoute, TripDoc, TripWorkspace } from "./coordinate";
import { KIND_COLOR, TripBookedStayReference, bookedStayMapMarker, cityContextsForTrip, cityScopedItineraryDays, cityScopedLockedPlan, distanceText, durationSecondsText, isFreshTripBookedStayReference, itineraryMapMarkers, mergeTripMapMarker, routeModeLabel, sameCity } from "./trip-city-context";
import type { Marker, TripBookedStayReferenceValue } from "./trip-city-context";
import { MapView, TripOfflineMapPreflight, routeStatusText, tripTool } from "./trip-offline-map-preflight";
import { TripLocationFollowControl, TripTimeline, gbp, refreshTripBookingReferences, retryTrip } from "./trip-location-follow-control";
import { TripDayControls } from "./trip-day-controls";

export default function TripView({ value, initialBookingNow = 0 }: { value: string; initialBookingNow?: number }) {
  let draftId = "";
  let creationId = "";
  try {
    const workspace = JSON.parse(value);
    draftId = typeof workspace?.draftId === "string" ? workspace.draftId : "";
    creationId = typeof workspace?.creationId === "string" ? workspace.creationId : "";
  } catch {
    /* noop */
  }
  const creationRow = useJarvisQuery(api.creations.get, creationId ? { id: creationId as never } : "skip") as any;
  const draftRow = useJarvisQuery(api.travelDrafts.get, draftId ? { id: draftId as never } : "skip") as any;
  const row = draftId ? draftRow : creationRow;
  const workspace: TripWorkspace | null = draftId
    ? { id: draftId, storage: "draft" }
    : creationId
      ? { id: creationId, storage: "creation" }
      : null;
  const draftLocked = draftId !== "" && draftRow?.state === "locked";
  const doc: TripDoc | null = useMemo(() => {
    try {
      return row?.data ? JSON.parse(row.data) : null;
    } catch {
      return null;
    }
  }, [row?.data]);

  const [tab, setTab] = useState<"stays" | "flights" | "activities" | "explore" | "plan">("stays");
  const [selected, setSelected] = useState<string | null>(null);
  const [activeDiscoveryId, setActiveDiscoveryId] = useState<string | null>(null);
  const [activePlanDate, setActivePlanDate] = useState<string | null>(null);
  const [exploreCity, setExploreCity] = useState("");
  const [exploreQuery, setExploreQuery] = useState("");
  const [exploreMode, setExploreMode] = useState("walking");
  const [exploreDate, setExploreDate] = useState("");
  const [maxNight, setMaxNight] = useState<number>(0);
  const [minRating, setMinRating] = useState<number>(0);
  const [freeCancel, setFreeCancel] = useState(false);
  const [amenity, setAmenity] = useState("");
  const [sortBy, setSortBy] = useState<"value" | "price" | "rating">("value");
  const [busy, setBusy] = useState("");
  const [actionError, setActionError] = useState("");
  const [bookingNow, setBookingNow] = useState(initialBookingNow);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const update = () => setBookingNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const cityContexts = useMemo(() => cityContextsForTrip(doc), [doc]);
  const activeCityContext = useMemo(
    () => cityContexts.find((context) => context.id === doc?.activeCityContextId) ?? cityContexts[0] ?? null,
    [cityContexts, doc?.activeCityContextId],
  );
  const rawItineraryDays = useMemo(
    () =>
      Array.isArray(doc?.itinerary)
        ? doc.itinerary.filter(
            (day: unknown): day is ItineraryDay =>
              Boolean(day) && typeof day === "object" && typeof (day as ItineraryDay).date === "string" && Array.isArray((day as ItineraryDay).items),
          )
        : [],
    [doc?.itinerary],
  );
  const itineraryDays = useMemo(
    () => cityScopedItineraryDays(rawItineraryDays, activeCityContext, cityContexts),
    [activeCityContext, cityContexts, rawItineraryDays],
  );
  const discoveries = useMemo(
    () => (
      Array.isArray(doc?.discoveries)
        ? doc.discoveries.filter(
            (entry: any) =>
              entry
              && typeof entry.id === "string"
              && Array.isArray(entry.items)
              && belongsToCityContext(entry, activeCityContext, cityContexts),
          )
        : []
    ),
    [activeCityContext, cityContexts, doc?.discoveries],
  );
  const activePlanDay = useMemo(
    () => itineraryDays.find((day) => day.date === activePlanDate) ?? itineraryDays[0] ?? null,
    [activePlanDate, itineraryDays],
  );
  const activeDiscovery = useMemo(
    () => discoveries.find((entry: any) => entry.id === activeDiscoveryId) ?? (tab === "explore" ? discoveries.at(-1) : undefined),
    [activeDiscoveryId, discoveries, tab],
  );
  const mapCenter = tab === "explore" && validLatLng(activeDiscovery?.center?.lat, activeDiscovery?.center?.lng)
    ? activeDiscovery.center
    : activeCityContext?.center ?? doc?.center ?? { lat: 51.5074, lng: -0.1278 };
  const mapRoute: ItineraryRoute | undefined = tab === "explore" ? activeDiscovery?.route : activePlanDay?.route;
  const bookedStay = useMemo((): TripBookedStayReferenceValue | null => {
    if (!bookingNow || !activeCityContext) return null;
    const referenceFor = (booking: unknown, checkedAt?: unknown): TripBookedStayReferenceValue | null => {
      const bookingEntry = booking && typeof booking === "object" ? booking as Record<string, unknown> : {};
      const verifiedAt = typeof bookingEntry.verifiedAt === "number" ? bookingEntry.verifiedAt : Number(checkedAt);
      const reference: TripBookedStayReferenceValue = {
        city: cityName(bookingEntry.city) || activeCityContext.city,
        title: typeof bookingEntry.title === "string" ? bookingEntry.title : "",
        bookingName: typeof bookingEntry.bookingName === "string" ? bookingEntry.bookingName : undefined,
        location: typeof bookingEntry.location === "string" ? bookingEntry.location : "",
        start: Number(bookingEntry.start),
        end: Number(bookingEntry.end ?? bookingEntry.start),
        timeZone: typeof bookingEntry.timeZone === "string" ? bookingEntry.timeZone : undefined,
        distanceKm: Number(bookingEntry.distanceKm),
        verifiedAt,
      };
      return isFreshTripBookedStayReference(reference, activeCityContext.city, bookingNow) ? reference : null;
    };
    const references = [
      activeCityContext.bookingReference && referenceFor(activeCityContext.bookingReference, activeCityContext.bookingCheckedAt),
      ...(Array.isArray(doc?.bookingReferences)
        ? doc.bookingReferences
            .filter((booking: unknown) => belongsToCityContext(booking, activeCityContext, cityContexts))
            .map((booking: unknown) => referenceFor(booking))
        : []),
    ].filter((reference): reference is TripBookedStayReferenceValue => Boolean(reference));
    return references.sort((left, right) => Number(left.start) - Number(right.start))[0] ?? null;
  }, [activeCityContext, bookingNow, cityContexts, doc?.bookingReferences]);
  const activeDiscoveryBookingReference = useMemo(() => {
    const booking = activeDiscovery?.bookingReference as TripBookedStayReferenceValue | undefined;
    const city = activeCityContext?.city ?? activeDiscovery?.city;
    return booking && bookingNow && city && isFreshTripBookedStayReference({ ...booking, city: booking.city ?? city }, city, bookingNow)
      ? { ...booking, city: booking.city ?? city }
      : null;
  }, [activeCityContext?.city, activeDiscovery?.bookingReference, activeDiscovery?.city, bookingNow]);

  const markers: Marker[] = useMemo(() => {
    if (!doc) return [];
    let ms: Marker[] = [];
    const addMarker = (marker: Marker) => {
      ms = mergeTripMapMarker(ms, marker);
    };
    for (const s of doc.stays ?? [])
      if (belongsToCityContext(s, activeCityContext, cityContexts) && validLatLng(s.lat, s.lng)) addMarker({ key: `stay:${s.id ?? `${s.name}:${s.city ?? activeCityContext?.city ?? doc.destination}`}`, lat: s.lat, lng: s.lng, kind: "stay", name: `${s.name}${s.city ? ` · ${s.city}` : ""}`, locked: doc.locked?.stay?.id === s.id || doc.locked?.stay?.name === s.name });
    // The city context is canonical. The top-level list is retained for older
    // saved plans, but must not be the only way a booked location reaches the
    // active city's map.
    for (const booking of [activeCityContext?.bookingReference, ...(doc.bookingReferences ?? [])]) {
      const marker = bookedStayMapMarker(booking ?? {}, activeCityContext, bookingNow);
      if (marker) addMarker(marker);
    }
    for (const discovery of discoveries)
      for (const item of discovery.items ?? [])
        if (validLatLng(item.lat, item.lng)) addMarker({ key: `disc:${discovery.id}:${item.id}`, lat: item.lat, lng: item.lng, kind: "activity", name: `${item.name} · ${discovery.city}`, discoveryId: discovery.id });
    for (const a of doc.activities ?? [])
      if (belongsToCityContext(a, activeCityContext, cityContexts) && validLatLng(a.lat, a.lng))
        addMarker({ key: `act:${a.id ?? a.name}`, lat: a.lat, lng: a.lng, kind: "activity", name: `${a.name}${a.city ? ` · ${a.city}` : ""}`, locked: (doc.locked?.activities ?? []).includes(a.id ?? a.name) || (doc.locked?.activities ?? []).includes(a.name) });
    if (belongsToCityContext(doc.airport, activeCityContext, cityContexts) && validLatLng(doc.airport?.lat, doc.airport?.lng)) addMarker({ key: "airport", lat: doc.airport.lat, lng: doc.airport.lng, kind: "airport", name: doc.airport.name });
    for (const marker of itineraryMapMarkers(itineraryDays, doc)) addMarker(marker);
    return ms;
  }, [activeCityContext, bookingNow, cityContexts, discoveries, doc, itineraryDays]);

  const act = async (label: string, action: string, extra: Record<string, unknown> = {}) => {
    if (!workspace || draftLocked) {
      setActionError(draftLocked ? "This draft has just been saved. Opening the permanent plan…" : "This trip workspace is unavailable.");
      return false;
    }
    setBusy(label);
    setActionError("");
    try {
      await tripTool(workspace, action, extra);
      return true;
    } catch (error: any) {
      setActionError(String(error?.message ?? error));
      return false;
    } finally {
      setBusy("");
    }
  };

  if (!doc)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-slate">
        <span className="mr-2 h-2 w-2 animate-ping rounded-full bg-cyan" /> loading trip…
      </div>
    );

  const refreshBookings = async () => {
    if (!workspace || draftLocked) {
      setActionError(draftLocked ? "This draft has just been saved. Opening the permanent plan…" : "This trip workspace is unavailable.");
      return;
    }
    setBusy("refreshing booked stays");
    setActionError("");
    try {
      await refreshTripBookingReferences(workspace);
    } catch (error: any) {
      setActionError(String(error?.message ?? error));
    } finally {
      setBusy("");
    }
  };

  const cityStays = (doc.stays ?? []).filter((stay: unknown) => belongsToCityContext(stay, activeCityContext, cityContexts));
  const stays = cityStays
    .filter(
      (s: any) =>
        (!maxNight || (s.priceGbp ?? 9e9) <= maxNight) &&
        (!minRating || (s.rating ?? 0) >= minRating) &&
        (!freeCancel || s.freeCancellation) &&
        (!amenity || (s.amenities ?? []).join(" ").toLowerCase().includes(amenity.toLowerCase())),
    )
    .sort((a: any, b: any) =>
      sortBy === "price"
        ? (a.priceGbp ?? 9e9) - (b.priceGbp ?? 9e9)
        : sortBy === "rating"
          ? (b.rating ?? 0) - (a.rating ?? 0)
          : (b.rating ?? 3) ** 2 / (b.priceGbp ?? 200) - (a.rating ?? 3) ** 2 / (a.priceGbp ?? 200),
    );
  const activities = (doc.activities ?? []).filter((activity: unknown) => belongsToCityContext(activity, activeCityContext, cityContexts));
  const lockedPlan = cityScopedLockedPlan(doc, activeCityContext, cityContexts);
  const activeExploreContextArgs = activeCityContext && (!cityName(exploreCity) || sameCity(exploreCity, activeCityContext.city))
    ? { city_context_id: activeCityContext.id }
    : {};
  const totals = doc.totals ?? { total: 0, flights: 0, stay: 0, activitiesEst: 0 };
  const projectedTotal = totals.projectedTotal ?? totals.total ?? 0;
  const lockedTotal = totals.lockedTotal ?? 0;
  const over = projectedTotal > doc.budgetGbp;
  const nights = Math.max(1, Math.round((Date.parse(doc.returnDate || doc.departDate) - Date.parse(doc.departDate)) / 86_400_000)) || 1;
  const providerEntries = Object.entries(doc.providers ?? {}) as [string, any][];
  const searchingProviders = providerEntries.filter(([, provider]) => ["queued", "searching"].includes(provider.status));
  const failedProviders = providerEntries.filter(([, provider]) => provider.status === "error");
  const searchFinished = providerEntries.length > 0 && providerEntries.every(([, provider]) => ["ready", "error", "skipped"].includes(provider.status));
  const steps = [
    { label: "Search", done: searchFinished, active: !searchFinished },
    { label: "Stay", done: Boolean(doc.locked?.stay), active: searchFinished && !doc.locked?.stay },
    { label: "Flight", done: doc.includeFlights === false || Boolean(doc.locked?.flight), active: Boolean(doc.locked?.stay) && doc.includeFlights !== false && !doc.locked?.flight },
    { label: "Plan", done: doc.status === "planned", active: Boolean(doc.locked?.stay) && (doc.includeFlights === false || Boolean(doc.locked?.flight)) && doc.status !== "planned" },
  ];

  const onMapSelect = (key: string) => {
    setSelected(key);
    const marker = markers.find((entry) => entry.key === key);
    if (marker?.discoveryId) {
      setActiveDiscoveryId(marker.discoveryId);
      setTab("explore");
    } else if (key.startsWith("stay:")) setTab("stays");
    else if (key.startsWith("act:")) setTab("activities");
    else if (key.startsWith("it:")) setTab("plan");
    const name = key.split(":").slice(1).join(":");
    setTimeout(() => {
      const target = key.startsWith("disc:")
        ? listRef.current?.querySelector(`[data-discovery-marker="${CSS.escape(key)}"]`)
        : key.startsWith("it:")
        ? listRef.current?.querySelector(`[data-itinerary-item="${CSS.escape(name)}"]`)
        : listRef.current?.querySelector(`[data-name="${CSS.escape(key.split(":").slice(1).join(":"))}"]`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  };

  const glass = GLASS;
  return (
    <div className="flex min-h-0 flex-1 flex-col @min-[760px]:flex-row">
      {/* the map */}
      <div className="relative h-[30dvh] shrink-0 border-b border-white/5 @min-[760px]:h-auto @min-[760px]:w-[44%] @min-[760px]:border-b-0 @min-[760px]:border-r">
        <MapView center={mapCenter} markers={markers} route={mapRoute} selected={selected} onSelect={onMapSelect} />
        <div className="pointer-events-none absolute left-3 top-3 rounded-lg bg-black/50 px-2 py-1 backdrop-blur">
          <div className="text-sm font-semibold text-ice">{activeCityContext?.city ?? (tab === "explore" && activeDiscovery ? activeDiscovery.city : doc.destination)}</div>
          <div className="hud-label !text-[9px]">
            {tab === "explore" && activeDiscovery
              ? `${activeDiscovery.query} · OpenStreetMap`
              : `${doc.departDate || "dates tbd"}${doc.returnDate ? ` → ${doc.returnDate}` : ""} · ${doc.adults} adults`}
            {activeCityContext && ` · centre ${activeCityContext.center.lat.toFixed(3)}, ${activeCityContext.center.lng.toFixed(3)}`}
          </div>
        </div>
        {mapRoute && (
          <div className="pointer-events-none absolute right-3 top-3 max-w-[52%] rounded-lg border border-white/10 bg-black/55 px-2 py-1.5 text-right backdrop-blur">
            <div className="text-[10px] font-medium text-ice">{tab === "explore" && activeDiscovery ? activeDiscovery.city : activePlanDay?.label ?? activePlanDay?.date}</div>
            <div className="mt-0.5 text-[9px] uppercase tracking-wider text-cyan">
              {[routeModeLabel(mapRoute.mode), routeStatusText(mapRoute)].filter(Boolean).join(" · ")}
            </div>
            {[durationSecondsText(mapRoute.durationSeconds), distanceText(mapRoute.distanceMeters)].filter(Boolean).length > 0 && (
              <div className="mt-0.5 text-[10px] text-slate">
                {[durationSecondsText(mapRoute.durationSeconds), distanceText(mapRoute.distanceMeters)].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
        )}
        {bookedStay && <TripBookedStayReference booking={bookedStay} checkedAt={bookedStay.verifiedAt} now={bookingNow} />}
        <div className="pointer-events-none absolute bottom-2 left-3 flex gap-3 rounded-lg bg-black/50 px-2 py-1 text-[9px] uppercase tracking-widest text-slate backdrop-blur">
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: KIND_COLOR.stay }} />stays</span>
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: KIND_COLOR.activity }} />activities</span>
          <span><span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: KIND_COLOR.airport }} />airport</span>
        </div>
      </div>

      {/* the workspace */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="border-b border-white/5 px-3 py-2">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {steps.map((step, index) => (
              <div key={step.label} className={`flex shrink-0 items-center gap-1 text-[9px] uppercase tracking-wider ${step.done ? "text-emerald-400" : step.active ? "text-cyan" : "text-slate/60"}`}>
                <span className={`grid h-4 w-4 place-items-center rounded-full border text-[8px] ${step.done ? "border-emerald-400/50 bg-emerald-400/10" : step.active ? "border-cyan/50 bg-cyan/10" : "border-white/10"}`}>
                  {step.done ? "✓" : index + 1}
                </span>
                {step.label}
                {index < steps.length - 1 && <span className="mx-0.5 text-white/10">›</span>}
              </div>
            ))}
          </div>
          {providerEntries.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {providerEntries.map(([name, provider]) => (
                <span
                  key={name}
                  title={provider.error || `${provider.source}${provider.checkedAt ? ` · checked ${new Date(provider.checkedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}`}
                  className={`flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[8px] uppercase tracking-wider ${provider.status === "error" ? "border-red-400/30 text-red-300" : provider.status === "searching" || provider.status === "queued" ? "border-cyan/25 text-cyan" : provider.status === "skipped" ? "border-white/8 text-slate" : "border-emerald-400/25 text-emerald-300"}`}
                >
                  <span className={`h-1 w-1 rounded-full ${provider.status === "error" ? "bg-red-400" : provider.status === "searching" || provider.status === "queued" ? "animate-pulse bg-cyan" : provider.status === "skipped" ? "bg-slate" : "bg-emerald-400"}`} />
                  {name} · {provider.status}{provider.count != null ? ` ${provider.count}` : ""}
                </span>
              ))}
              {searchingProviders.length > 0 && <span className="ml-auto animate-pulse text-[9px] text-cyan">results arriving live…</span>}
              {failedProviders.length > 0 && (
                <button
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    setBusy("retrying providers");
                    setActionError("");
                    if (!workspace || draftLocked) {
                      setActionError(draftLocked ? "This draft has just been saved. Opening the permanent plan…" : "This trip workspace is unavailable.");
                      setBusy("");
                      return;
                    }
                    void retryTrip(workspace, doc)
                      .catch((error: any) => setActionError(String(error?.message ?? error)))
                      .finally(() => setBusy(""));
                  }}
                  className="ml-auto text-[9px] uppercase tracking-wider text-red-300 hover:text-red-200 disabled:opacity-40"
                >
                  retry failed
                </button>
              )}
            </div>
          )}
          <TripOfflineMapPreflight preflight={doc.offlineMapPreflight} />
          {actionError && <div className="mt-1.5 rounded border border-red-400/20 bg-red-400/5 px-2 py-1 text-[10px] text-red-300">{actionError}</div>}
        </div>
        {activeCityContext && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 px-3 py-2">
            <label className="grid gap-0.5 text-[9px] uppercase tracking-wider text-slate">
              Active city
              <select
                aria-label="Active city"
                value={activeCityContext.id}
                disabled={Boolean(busy) || draftLocked || cityContexts.length < 2}
                onChange={(event) => void act("switching city", "select_city_context", { city_context_id: event.target.value })}
                className="min-w-40 rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[11px] normal-case text-ice outline-none focus:border-cyan/50 disabled:opacity-55"
              >
                {cityContexts.map((context) => <option key={context.id} value={context.id}>{context.city}</option>)}
              </select>
            </label>
            <div className="flex items-center gap-2 text-right">
              <TripLocationFollowControl
                contexts={cityContexts}
                activeCityContextId={doc.activeCityContextId ?? activeCityContext.id}
                disabled={!workspace || draftLocked || cityContexts.length < 2}
                onSelect={async (cityContextId) => {
                  if (busy) return false;
                  setActionError("");
                  return act("following location", "select_city_context", { city_context_id: cityContextId });
                }}
              />
              <div>
                <div className="text-[11px] font-medium text-ice">{activeCityContext.city}</div>
                <div className="text-[9px] text-slate">centre {activeCityContext.center.lat.toFixed(3)}, {activeCityContext.center.lng.toFixed(3)}{activeCityContext.source ? ` · ${activeCityContext.source}` : ""}</div>
              </div>
            </div>
          </div>
        )}
        <div className="border-b border-white/5 px-3 pb-2 pt-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
            <span className="text-ice">
              {gbp(projectedTotal)} <span className="text-slate">projected of {gbp(doc.budgetGbp)}</span>
              <span className="ml-2 text-xs text-cyan">{gbp(lockedTotal)} locked</span>
              <span className="ml-2 text-xs text-slate">≈ {gbp(Math.round((doc.budgetGbp || 0) / nights))}/day budget</span>
            </span>
            <span className={`text-xs ${over ? "text-red-400" : "text-cyan"}`}>
              {over ? `${gbp(projectedTotal - doc.budgetGbp)} over` : `${gbp(doc.budgetGbp - projectedTotal)} headroom`}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/5">
            <div
              className={`h-full rounded-full transition-all duration-700 ${over ? "bg-red-400" : "bg-gradient-to-r from-cyan/50 to-cyan"}`}
              style={{ width: `${Math.min(100, (projectedTotal / Math.max(1, doc.budgetGbp)) * 100)}%` }}
            />
          </div>
        </div>
        <div className="flex items-center gap-1 overflow-x-auto border-b border-white/5 px-2 py-1.5">
          {(["stays", "flights", "activities", "explore", "plan"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`shrink-0 rounded-full px-3 py-1 text-[11px] uppercase tracking-widest transition ${tab === t ? "bg-cyan/15 text-cyan ring-1 ring-cyan/40" : "text-slate hover:text-ice"}`}
            >
              {t}
              {t === "stays" ? ` ${stays.length}` : t === "flights" ? ` ${(doc.flights ?? []).length}` : t === "activities" ? ` ${activities.length}` : t === "explore" ? ` ${discoveries.length}` : ""}
            </button>
          ))}
          {busy && <span className="ml-auto shrink-0 animate-pulse text-[10px] text-cyan">{busy}…</span>}
        </div>

        <div ref={listRef} key={tab} className="rise scrollbar-thin min-h-0 flex-1 space-y-2.5 overflow-auto p-3">
          {tab === "stays" && (
            <>
              <div className="flex flex-wrap items-center gap-2 pb-1 text-[11px] text-slate">
                <label className="flex items-center gap-1">
                  ≤£
                  <input
                    type="number"
                    value={maxNight || ""}
                    placeholder="night"
                    onChange={(e) => setMaxNight(Number(e.target.value) || 0)}
                    className="w-16 rounded bg-black/30 px-1.5 py-0.5 text-ice outline-none ring-1 ring-white/10"
                  />
                </label>
                <select value={minRating} onChange={(e) => setMinRating(Number(e.target.value))} className="rounded bg-black/30 px-1.5 py-0.5 text-ice outline-none ring-1 ring-white/10">
                  <option value={0}>any ★</option>
                  <option value={4}>4.0+</option>
                  <option value={4.4}>4.4+</option>
                  <option value={4.7}>4.7+</option>
                </select>
                <button onClick={() => setFreeCancel(!freeCancel)} className={`rounded px-1.5 py-0.5 ring-1 ${freeCancel ? "text-cyan ring-cyan/50" : "ring-white/10"}`}>
                  free cancel
                </button>
                <input
                  value={amenity}
                  onChange={(e) => setAmenity(e.target.value)}
                  placeholder="amenity: pool…"
                  className="w-26 rounded bg-black/30 px-1.5 py-0.5 text-ice outline-none ring-1 ring-white/10"
                />
                <select value={sortBy} onChange={(e) => setSortBy(e.target.value as never)} className="ml-auto rounded bg-black/30 px-1.5 py-0.5 text-ice outline-none ring-1 ring-white/10">
                  <option value="value">best value</option>
                  <option value="price">cheapest</option>
                  <option value="rating">top rated</option>
                </select>
              </div>
              {!cityStays.length && ["queued", "searching"].includes(doc.providers?.stays?.status) && (
                <div className={`${glass} animate-pulse p-5 text-center text-sm text-cyan`}>Searching stays — the first page will appear here as soon as it lands…</div>
              )}
              {!cityStays.length && doc.providers?.stays?.status === "error" && (
                <div className={`${glass} border-red-400/20 p-5 text-center text-sm text-red-300`}>Stay search failed: {doc.providers.stays.error ?? "provider unavailable"}. Use retry above.</div>
              )}
              {!cityStays.length && doc.providers?.stays?.status === "ready" && (
                <div className={`${glass} p-5 text-center text-sm text-slate`}>No stays matched {activeCityContext?.city ?? "this city"}. Raise the nightly cap or ask JARVIS to widen the search.</div>
              )}
              {!!cityStays.length && !stays.length && (
                <div className={`${glass} p-5 text-center text-sm text-slate`}>No stays match these filters. Clear one or more filters to see the full shortlist.</div>
              )}
              {stays.map((s: any) => {
                const stayRef = String(s.id ?? `${s.name}:${s.city ?? activeCityContext?.city ?? doc.destination}`);
                const stayKey = `stay:${stayRef}`;
                const locked = doc.locked?.stay?.id === s.id || doc.locked?.stay?.name === s.name;
                const sel = selected === stayKey;
                return (
                  <div key={stayKey} data-name={stayRef} className={`${glass} card-lift flex gap-3 p-2.5 ${locked ? "ring-1 ring-cyan/60" : sel ? "ring-1 ring-white/30" : ""}`}>
                    {s.image || s.thumb ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={s.image ?? s.thumb} alt="" className="h-24 w-32 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <div className="flex h-24 w-32 shrink-0 items-center justify-center rounded-lg bg-cyan/5 text-2xl">🏨</div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-ice">{s.name}</span>
                        <span className="shrink-0 text-[13px] text-cyan">
                          {gbp(s.priceGbp)}<span className="text-slate">/n</span> · {gbp(s.totalGbp)} <span className="text-slate">total</span>
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate">
                        {s.city ?? activeCityContext?.city ? `${s.city ?? activeCityContext?.city} · ` : ""}★{s.rating ? Math.round(s.rating * 10) / 10 : "?"} {s.hotelClass ? "· " + "⭑".repeat(s.hotelClass) : ""} {s.propertyType ? `· ${s.propertyType}` : ""} {s.freeCancellation ? "· free cancellation" : ""}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {(s.amenities ?? []).map((a: string) => (
                          <span key={a} className="rounded bg-cyan/10 px-1.5 py-px text-[10px] text-cyan/90">{a}</span>
                        ))}
                      </div>
                      <div className="mt-1.5 flex gap-2">
                        <a href={s.link} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[11px] text-ice ring-1 ring-white/10 transition hover:text-cyan">
                          book on Booking ↗
                        </a>
                        {s.googleLink && (
                          <a href={s.googleLink} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[11px] text-slate ring-1 ring-white/10 transition hover:text-cyan">
                            details ↗
                          </a>
                        )}
                        <button
                          onClick={() => void act(`locking ${s.name}`, "lock_stay", { stay: stayRef })}
                          className={`ml-auto rounded-lg px-3 py-1 text-[11px] font-medium ${locked ? "bg-cyan/20 text-cyan ring-1 ring-cyan/50" : "bg-white/5 text-slate ring-1 ring-white/10 hover:text-ice"}`}
                        >
                          {locked ? "locked ✓" : "lock in"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          )}

          {tab === "flights" && (
            <>
              {!(doc.flights ?? []).length && ["queued", "searching"].includes(doc.providers?.flights?.status) && (
                <div className={`${glass} animate-pulse p-5 text-center text-sm text-cyan`}>Searching return fares…</div>
              )}
              {!(doc.flights ?? []).length && doc.providers?.flights?.status === "error" && (
                <div className={`${glass} border-red-400/20 p-5 text-center text-sm text-red-300`}>Flight search failed: {doc.providers.flights.error ?? "provider unavailable"}. Use retry above.</div>
              )}
              {!(doc.flights ?? []).length && doc.providers?.flights?.status === "skipped" && (
                <div className={`${glass} p-5 text-center text-sm text-slate`}>Flights were intentionally left out of this trip.</div>
              )}
              {!(doc.flights ?? []).length && doc.providers?.flights?.status === "ready" && (
                <div className={`${glass} p-5 text-center text-sm text-slate`}>No return fares were found for these airports and dates.</div>
              )}
              {(doc.flights ?? []).map((f: any, i: number) => {
                const locked = doc.locked?.flight && doc.locked.flight.departTime === f.departTime && doc.locked.flight.priceGbp === f.priceGbp;
                return (
                  <div key={i} className={`${glass} card-lift flex items-center gap-3 p-3 ${locked ? "ring-1 ring-cyan/60" : ""}`}>
                    {f.airlineLogo ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={f.airlineLogo} alt="" className="h-10 w-10 shrink-0 rounded bg-white/90 object-contain p-0.5" />
                    ) : (
                      <span className="text-xl">✈</span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between">
                        <span className="truncate text-[13px] font-semibold text-ice">{f.airline ?? "flight"} · {f.stops === 0 ? "direct" : `${f.stops} stop`}</span>
                        <span className="text-[13px] text-cyan">{gbp(f.priceGbp)}<span className="text-slate">/pp</span></span>
                      </div>
                      <div className="text-[11px] text-slate">
                        {f.departTime} → {f.arriveTime} · {Math.round(((f.durationMin ?? 0) / 60) * 10) / 10}h
                      </div>
                      {f.roundTrip && <div className="text-[10px] text-amber">return fare · outbound schedule shown</div>}
                      <div className="mt-1 flex gap-2">
                        <a href={f.bookLink} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[11px] text-ice ring-1 ring-white/10 transition hover:text-cyan">
                          book ↗
                        </a>
                        <button
                          onClick={() => void act("locking flight", "lock_flight", { flight_index: i + 1 })}
                          className={`ml-auto rounded-lg px-3 py-1 text-[11px] font-medium ${locked ? "bg-cyan/20 text-cyan ring-1 ring-cyan/50" : "bg-white/5 text-slate ring-1 ring-white/10 hover:text-ice"}`}
                        >
                          {locked ? "locked ✓" : "lock in"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          )}

          {tab === "activities" && (
            <>
              {!activities.length && ["queued", "searching"].includes(doc.providers?.activities?.status) && (
                <div className={`${glass} animate-pulse p-5 text-center text-sm text-cyan`}>Finding useful places and visual highlights…</div>
              )}
              {!activities.length && doc.providers?.activities?.status === "error" && (
                <div className={`${glass} border-red-400/20 p-5 text-center text-sm text-red-300`}>Activity search failed: {doc.providers.activities.error ?? "provider unavailable"}. Use retry above.</div>
              )}
              {!activities.length && doc.providers?.activities?.status === "ready" && (
                <div className={`${glass} p-5 text-center text-sm text-slate`}>No activities were returned for {activeCityContext?.city ?? "this destination"}.</div>
              )}
              {activities.map((a: any) => {
              const activityId = String(a.id ?? a.name);
              const picked = (doc.locked?.activities ?? []).includes(activityId) || (doc.locked?.activities ?? []).includes(a.name);
              const sel = selected === `act:${activityId}`;
              return (
                <div key={activityId} data-name={activityId} className={`${glass} card-lift flex items-center gap-3 p-2.5 ${picked ? "ring-1 ring-sky-400/60" : sel ? "ring-1 ring-white/30" : ""}`}>
                  {a.photo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={a.photo} alt="" className="h-20 w-28 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <span className="flex h-20 w-28 shrink-0 items-center justify-center rounded-lg bg-sky-400/10 text-xl">📍</span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold text-ice">{a.name}</div>
                    <div className="text-[10px] text-slate">OpenStreetMap place{a.city || activeCityContext?.city ? ` · ${a.city ?? activeCityContext?.city}` : ""} · venue details can change</div>
                    {a.address && <div className="truncate text-[10px] text-slate/70">{a.address}</div>}
                    {(a.openingHours || a.charge) && (
                      <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-slate">
                        {a.openingHours && <span>hours (OSM): {a.openingHours}</span>}
                        {a.charge && <span>charge (OSM): {a.charge}</span>}
                      </div>
                    )}
                    <div className="mt-1 flex gap-2">
                      {a.mapsLink && <a href={a.mapsLink} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[11px] text-ice ring-1 ring-white/10 transition hover:text-cyan">maps ↗</a>}
                      {a.websiteUrl && <a href={a.websiteUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[11px] text-ice ring-1 ring-white/10 transition hover:text-cyan">venue ↗</a>}
                      {a.wikipediaArticle?.articleUrl && <a href={a.wikipediaArticle.articleUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[11px] text-ice ring-1 ring-white/10 transition hover:text-cyan">guide ↗</a>}
                      <button
                        onClick={() => void act(picked ? "removing" : "adding", "toggle_activity", { activity: activityId })}
                        className={`ml-auto rounded-lg px-3 py-1 text-[11px] font-medium ${picked ? "bg-sky-400/20 text-sky-300 ring-1 ring-sky-400/50" : "bg-white/5 text-slate ring-1 ring-white/10 hover:text-ice"}`}
                      >
                        {picked ? "in plan ✓" : "+ add"}
                      </button>
                    </div>
                    {a.photo && a.wikipediaArticle?.attribution && <div className="mt-1 text-[9px] text-slate/60">image · {a.wikipediaArticle.attribution}</div>}
                  </div>
                </div>
              );
              })}
            </>
          )}

          {tab === "explore" && (
            <>
              <section className={`${glass} space-y-2.5 p-3`} aria-label="Explore another place">
                <div>
                  <div className="hud-label">explore the same live globe</div>
                  <p className="mt-1 text-[11px] text-slate">Find real places or stays in any city without changing this trip’s destination. Results, map pins, routes, and read-only booking references stay with their selected city.</p>
                </div>
                <div className="grid gap-2 @min-[500px]:grid-cols-2">
                  <label className="grid gap-1 text-[9px] uppercase tracking-wider text-slate">
                    City or town
                    <input
                      aria-label="Explore city or town"
                      value={exploreCity}
                      onChange={(event) => setExploreCity(event.target.value)}
                      placeholder={activeCityContext?.city ?? doc.destination}
                      className="rounded-md border border-white/10 bg-black/25 px-2 py-1.5 text-[11px] normal-case text-ice outline-none focus:border-cyan/50"
                    />
                  </label>
                  <label className="grid gap-1 text-[9px] uppercase tracking-wider text-slate">
                    Places to find
                    <input
                      aria-label="Explore places query"
                      value={exploreQuery}
                      onChange={(event) => setExploreQuery(event.target.value)}
                      placeholder={doc.vibe || "museums, food, hikes…"}
                      className="rounded-md border border-white/10 bg-black/25 px-2 py-1.5 text-[11px] normal-case text-ice outline-none focus:border-cyan/50"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <select
                    aria-label="Explore transport mode"
                    value={exploreMode}
                    onChange={(event) => setExploreMode(event.target.value)}
                    className="rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[10px] text-ice outline-none focus:border-cyan/50"
                  >
                    <option value="walking">walk route</option>
                    <option value="bicycling">cycle route</option>
                    <option value="driving">drive route</option>
                    <option value="transit">transit markers</option>
                  </select>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void act("finding places", "discover_places", { location: exploreCity || activeCityContext?.city || doc.destination, query: exploreQuery || doc.vibe || "attractions", route: true, transport_mode: exploreMode, ...activeExploreContextArgs })}
                    className="rounded-md bg-cyan/15 px-2.5 py-1 text-[10px] text-cyan ring-1 ring-cyan/35 hover:bg-cyan/25 disabled:opacity-35"
                  >
                    find mapped places
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void act("finding stays", "rescout_stays", { location: exploreCity || activeCityContext?.city || doc.destination, ...activeExploreContextArgs })}
                    className="rounded-md bg-white/5 px-2.5 py-1 text-[10px] text-ice ring-1 ring-white/10 hover:text-cyan disabled:opacity-35"
                  >
                    find stays here
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void refreshBookings()}
                    className="rounded-md bg-emerald-300/10 px-2.5 py-1 text-[10px] text-emerald-100 ring-1 ring-emerald-300/25 hover:bg-emerald-300/15 disabled:opacity-35"
                  >
                    refresh booked locations
                  </button>
                </div>
              </section>

              {discoveries.length > 1 && (
                <label className={`${glass} grid gap-1 p-2.5 text-[9px] uppercase tracking-wider text-slate`}>
                  Saved exploration
                  <select
                    aria-label="Saved exploration"
                    value={activeDiscovery?.id ?? ""}
                    onChange={(event) => setActiveDiscoveryId(event.target.value || null)}
                    className="rounded-md border border-white/10 bg-black/25 px-2 py-1 text-[11px] normal-case text-ice outline-none focus:border-cyan/50"
                  >
                    {discoveries.map((entry: any) => <option key={entry.id} value={entry.id}>{entry.city} · {entry.query}</option>)}
                  </select>
                </label>
              )}

              {activeDiscovery ? (
                <>
                  <section className={`${glass} flex flex-wrap items-start justify-between gap-2 p-3`}>
                    <div>
                      <div className="text-[13px] font-semibold text-ice">{activeDiscovery.city} · {activeDiscovery.query}</div>
                      <div className="mt-0.5 text-[10px] text-slate">OpenStreetMap · saved {new Date(activeDiscovery.fetchedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
                    </div>
                    <div className="text-right text-[10px] text-cyan">
                      {activeDiscovery.route?.status === "ready" ? `${routeModeLabel(activeDiscovery.route.mode)} · ${durationSecondsText(activeDiscovery.route.durationSeconds) ?? "timing"}` : activeDiscovery.route?.mode === "transit" ? "transit timing unavailable" : "markers only"}
                    </div>
                    {activeDiscoveryBookingReference && <div className="w-full rounded-lg border border-emerald-300/15 bg-emerald-300/5 px-2 py-1.5 text-[10px] text-emerald-100">Read-only Gmail stay verified near {activeDiscovery.city}: {activeDiscoveryBookingReference.bookingName || activeDiscoveryBookingReference.title} · {activeDiscoveryBookingReference.distanceKm} km from centre.</div>}
                  </section>
                  {(activeDiscovery.items ?? []).map((item: any) => {
                    const markerKey = `disc:${activeDiscovery.id}:${item.id}`;
                    const addDate = exploreDate || activePlanDay?.date || doc.departDate;
                    return (
                      <article
                        key={item.id}
                        data-discovery-marker={markerKey}
                        onClick={() => { setActiveDiscoveryId(activeDiscovery.id); setSelected(markerKey); }}
                        className={`${glass} card-lift cursor-pointer p-2.5 ${selected === markerKey ? "ring-1 ring-cyan/55" : ""}`}
                      >
                        <div className="flex gap-3">
                          {item.photo ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={item.photo} alt="" className="h-20 w-24 shrink-0 rounded-lg object-cover" />
                          ) : (
                            <span className="flex h-20 w-24 shrink-0 items-center justify-center rounded-lg bg-sky-400/10 text-xl">📍</span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-semibold text-ice">{item.name}</div>
                            <div className="mt-0.5 text-[10px] text-slate">{activeDiscovery.city} · OpenStreetMap</div>
                            {item.address && <div className="mt-0.5 truncate text-[10px] text-slate/70">{item.address}</div>}
                            {(item.openingHours || item.charge) && <div className="mt-1 flex flex-wrap gap-x-2 text-[10px] text-slate">{item.openingHours && <span>hours (OSM): {item.openingHours}</span>}{item.charge && <span>charge (OSM): {item.charge}</span>}</div>}
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {item.mapsLink && <a onClick={(event) => event.stopPropagation()} href={item.mapsLink} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[10px] text-ice ring-1 ring-white/10 hover:text-cyan">maps ↗</a>}
                              {item.websiteUrl && <a onClick={(event) => event.stopPropagation()} href={item.websiteUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[10px] text-ice ring-1 ring-white/10 hover:text-cyan">venue ↗</a>}
                              {item.wikipediaArticle?.articleUrl && <a onClick={(event) => event.stopPropagation()} href={item.wikipediaArticle.articleUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-white/5 px-2 py-1 text-[10px] text-ice ring-1 ring-white/10 hover:text-cyan">guide ↗</a>}
                            </div>
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap items-end gap-1.5 border-t border-white/8 pt-2">
                          <label className="grid gap-1 text-[8px] uppercase tracking-wider text-slate">
                            Add to date
                            <input aria-label={`Date for ${item.name}`} type="date" value={addDate} onClick={(event) => event.stopPropagation()} onChange={(event) => setExploreDate(event.target.value)} className="rounded-md border border-white/10 bg-black/25 px-1.5 py-1 text-[10px] text-ice outline-none focus:border-cyan/50" />
                          </label>
                          <button
                            type="button"
                            disabled={Boolean(busy) || !/^\d{4}-\d{2}-\d{2}$/.test(addDate)}
                            onClick={(event) => { event.stopPropagation(); void act("adding place", "add_discovery_to_day", { discovery_id: activeDiscovery.id, candidate_id: item.id, date: addDate, transport_mode: exploreMode }); }}
                            className="ml-auto rounded-md bg-sky-400/15 px-2.5 py-1.5 text-[10px] text-sky-200 ring-1 ring-sky-400/35 hover:bg-sky-400/25 disabled:opacity-35"
                          >
                            + add to itinerary
                          </button>
                        </div>
                        {item.photo && item.wikipediaArticle?.attribution && <div className="mt-1 text-[9px] text-slate/60">image · {item.wikipediaArticle.attribution}</div>}
                      </article>
                    );
                  })}
                </>
              ) : (
                <div className={`${glass} p-5 text-center text-[11px] text-slate`}>Search a city, town, or nearby place to keep a source-backed exploration on this globe.</div>
              )}
            </>
          )}

          {tab === "plan" && (
            <>
              <div className={`${glass} p-3 text-[13px]`}>
                <div className="hud-label mb-1.5">locked in</div>
                <div className="space-y-1 text-ice">
                  <div>✈ {doc.locked?.flight ? `${doc.locked.flight.airline} ${gbp(doc.locked.flight.priceGbp)}/pp · ${doc.locked.flight.departTime}` : <span className="text-slate">no flight locked</span>}</div>
                  <div>🏨 {lockedPlan.stay ? `${lockedPlan.stay.name} · ${gbp(lockedPlan.stay.totalGbp)} total` : <span className="text-slate">no stay locked{activeCityContext ? ` in ${activeCityContext.city}` : ""}</span>}</div>
                  {lockedPlan.transfer && (
                    <div>🚕 airport → hotel: {lockedPlan.transfer.durationText} · {lockedPlan.transfer.distanceText}{lockedPlan.transfer.fareText ? ` · ${lockedPlan.transfer.fareText}` : ""}</div>
                  )}
                  <div>📍 {lockedPlan.activities.length ? lockedPlan.activities.map((activity: any) => activity.name).join(", ") : <span className="text-slate">no activities picked{activeCityContext ? ` in ${activeCityContext.city}` : ""}</span>}</div>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1.5 text-center text-[11px]">
                  <div className={glass + " py-1.5"}><div className="text-ice">{gbp(totals.flights)}</div><div className="text-slate">flights</div></div>
                  <div className={glass + " py-1.5"}><div className="text-ice">{gbp(totals.stay)}</div><div className="text-slate">stay</div></div>
                  <div className={glass + " py-1.5"}><div className="text-ice">{gbp(totals.activitiesEst)}</div><div className="text-slate">activities</div></div>
                  <div className={glass + " py-1.5"}><div className={over ? "text-red-400" : "text-cyan"}>{gbp(projectedTotal)}</div><div className="text-slate">projected · {gbp(Math.round(projectedTotal / nights))}/day</div></div>
                </div>
                {doc.status !== "planned" && (
                  <>
                    <button
                      onClick={() => void act("finalizing", "finalize")}
                      disabled={Boolean(busy) || !doc.locked?.stay || (doc.includeFlights !== false && (doc.flights ?? []).length > 0 && !doc.locked?.flight)}
                      className="mt-2 w-full rounded-lg bg-cyan/15 py-2 text-[13px] font-medium text-cyan ring-1 ring-cyan/40 transition hover:bg-cyan/25 disabled:opacity-40"
                    >
                      finalize reviewed plan · calendar untouched
                    </button>
                    <div className="mt-1 text-center text-[10px] text-slate">Individual iCloud Calendar events can be prepared separately for protected approval.</div>
                    {doc.includeFlights !== false && (doc.flights ?? []).length > 0 && !doc.locked?.flight && (
                      <div className="mt-1 text-center text-[10px] text-amber">Lock a specific flight before finalizing.</div>
                    )}
                  </>
                )}
                {doc.status === "planned" && (
                  <div className="mt-2 rounded-lg border border-emerald-400/20 bg-emerald-400/5 px-2.5 py-2 text-center text-[11px] text-emerald-300">
                    Plan finalized{doc.calendarSyncedAt ? ` · calendar synced ${new Date(doc.calendarSyncedAt).toLocaleString("en-GB")}` : " · calendar untouched"}
                  </div>
                )}
              </div>
              {activePlanDay && (
                <TripDayControls
                  day={activePlanDay}
                  availableActivities={activities.map((activity: any) => ({ id: String(activity.id ?? activity.name ?? ""), name: String(activity.name ?? "") })).filter((activity: { id: string; name: string }) => activity.id && activity.name)}
                  busy={Boolean(busy) || draftLocked}
                  onSelectDay={setActivePlanDate}
                  onSave={(payload) => void act("routing day", "schedule_day", { date: activePlanDay.date, ...payload })}
                  onLock={(locked) => void act(locked ? "locking day" : "unlocking day", locked ? "lock_day" : "unlock_day", { date: activePlanDay.date })}
                />
              )}
              <TripTimeline days={itineraryDays} activeDate={activePlanDay?.date ?? null} onSelectDay={setActivePlanDate} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

