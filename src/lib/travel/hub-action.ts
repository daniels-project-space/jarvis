import "server-only";
import type { ConfirmedBooking } from "../booking-email";
import type { OpenStreetMapWikipediaSource, WikimediaPlaceArticle } from "../openstreetmap";
import type { TripDayRoute, TripItineraryDay } from "../trip-itinerary";

// JARVIS travel engine — drives the SAME infrastructure the project-hub travel
// widget already proved out (its public Convex actions: hotel and flight search)
// plus an owner-scale OpenStreetMap place-search adapter.
// One orchestrated scout call fans out to every provider in parallel; the trip
// lives as a `creations` row (kind "trip") that the interactive globe panel
// reads reactively and the brain edits with trip_update / trip_finalize.

const HUB = "https://fantastic-roadrunner-485.convex.cloud";

export async function hubAction(path: string, args: unknown): Promise<any> {
  const r = await fetch(`${HUB}/api/action`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, args, format: "json" }),
  });
  const j = await r.json();
  if (j.status === "error") throw new Error(j.errorMessage ?? `${path} failed`);
  return j.value;
}

const METRO: Record<string, string> = {
  LON: "LHR", NYC: "JFK", PAR: "CDG", TYO: "NRT", MIL: "MXP", ROM: "FCO",
  STO: "ARN", CHI: "ORD", WAS: "IAD", SAO: "GRU", BUE: "EZE",
};

export const fixIata = (c: string) => METRO[c.toUpperCase().trim()] ?? c.toUpperCase().trim();

export type TripFlight = {
  airline?: string;
  priceGbp?: number;
  durationMin?: number;
  stops?: number;
  from?: string;
  to?: string;
  departTime?: string;
  arriveTime?: string;
  bookLink?: string;
  airlineLogo?: string;
  roundTrip?: boolean;
};

export type TripStay = {
  /** Stable provider candidate key, including city so comparisons never collide. */
  id?: string;
  name: string;
  priceGbp?: number;
  totalGbp?: number;
  rating?: number;
  hotelClass?: number;
  propertyType?: string;
  freeCancellation?: boolean;
  amenities?: string[];
  image?: string;
  thumb?: string;
  lat?: number;
  lng?: number;
  link?: string;
  googleLink?: string;
  /** City/region supplied to the hotel provider for this result set. */
  city?: string;
  /** Provider label retained when multiple cities are compared on one globe. */
  source?: string;
  /** Durable city/base identity, distinct from the display-only city label. */
  cityContextId?: string;
};

export type TripActivity = {
  /** Stable source-backed key; allows duplicate venue names across towns. */
  id?: string;
  name: string;
  rating?: number;
  ratings?: number;
  lat?: number;
  lng?: number;
  mapsLink: string;
  photo?: string;
  address?: string;
  /** Exact `opening_hours` value supplied by OpenStreetMap; venue verification may still be needed. */
  openingHours?: string;
  /** Exact `charge` value supplied by OpenStreetMap; never normalized or inferred. */
  charge?: string;
  /** Source-tagged venue website, validated by the OpenStreetMap adapter. */
  websiteUrl?: string;
  /** Exact language/title article reference supplied by OpenStreetMap. */
  wikipedia?: OpenStreetMapWikipediaSource;
  /** Source-attributed Wikipedia/Wikimedia article and optional thumbnail. */
  wikipediaArticle?: WikimediaPlaceArticle;
  /** City/region used to obtain this exact OpenStreetMap candidate. */
  city?: string;
  /** The persisted discovery collection that produced this candidate. */
  discoveryId?: string;
  /** Durable city/base identity for cross-city itinerary routing. */
  cityContextId?: string;
  source?: "OpenStreetMap";
};

export type TripBookingReference = {
  /** The exact city context this Gmail-derived reference was independently verified against. */
  cityContextId?: string;
  city: string;
  title: string;
  bookingName?: string;
  location: string;
  start: number;
  end: number;
  timeZone?: string;
  lat: number;
  lng: number;
  /** Geocoded distance from the named city centre, never inferred client-side. */
  distanceKm: number;
  state: "active" | "upcoming";
  verifiedAt: number;
};

export type TripCityContext = {
  /** Stable city-plus-coordinate key; never infer identity from a city name alone. */
  id: string;
  city: string;
  center: { lat: number; lng: number };
  source: "destination" | "explore";
  createdAt: number;
  updatedAt: number;
  /** Present only after an independently geocoded, time-valid Gmail stay match. */
  bookingReference?: TripBookingReference;
  /** Timestamp of the successful Gmail refresh for this exact city context. */
  bookingCheckedAt?: number;
};

export type TripDiscovery = {
  id: string;
  /** Links this collection, its route, and every candidate to one map base. */
  cityContextId?: string;
  city: string;
  query: string;
  center: { lat: number; lng: number };
  fetchedAt: number;
  provider: "OpenStreetMap";
  items: TripActivity[];
  route?: TripDayRoute;
  /** Present only when a time-valid Gmail stay was geocoded near this city. */
  bookingReference?: TripBookingReference;
};

export type TripProviderState = {
  status: "queued" | "searching" | "ready" | "error" | "skipped";
  source: string;
  count?: number;
  checkedAt?: number;
  error?: string;
};

export type TripDoc = {
  kind: "trip";
  title: string;
  destination: string;
  destIata: string;
  origin: string;
  departDate: string;
  returnDate: string;
  adults: number;
  budgetGbp: number;
  vibe?: string;
  status: "scouting" | "planned";
  threadId?: string;
  /** Immutable successful destination geocode; unlike `center`, providers never move it. */
  destinationCenter?: { lat: number; lng: number };
  center: { lat: number; lng: number };
  airport?: { name: string; lat: number; lng: number };
  flights: TripFlight[];
  stays: TripStay[];
  activities: TripActivity[];
  locked: { flight?: TripFlight; returnFlight?: TripFlight; stay?: TripStay; activities: string[] };
  transfer?: { durationText: string; distanceText: string; mode: string; fareText?: string };
  /** Ordered source-backed days shared by the globe, map overlay, and saved plan. */
  itinerary?: TripItineraryDay[];
  /** Monotonic version used to reject late route results after a day was edited. */
  planRevision?: number;
  /** Persistent canvas created on finalization, so the saved plan can reopen it. */
  mindmapCreationId?: string;
  timeZone?: string;
  totals?: { flights: number; stay: number; activitiesEst: number; total: number; projectedTotal?: number; lockedTotal?: number };
  providers?: Record<"flights" | "stays" | "activities" | "airport", TripProviderState>;
  searchCompletedAt?: number;
  calendarSyncedAt?: number;
  includeFlights?: boolean;
  // Read-only Gmail confirmations are distilled into structured trip facts;
  // raw email bodies and OAuth data never enter the trip document.
  confirmedBookings?: ConfirmedBooking[];
  /** Timestamp of the last successful read-only Gmail booking refresh. */
  bookingsCheckedAt?: number;
  /** Source-verified, city-scoped Gmail stay references for the active globe. */
  bookingReferences?: TripBookingReference[];
  /** Durable city bases shared by stays, discoveries, Gmail references, and the globe. */
  cityContexts?: TripCityContext[];
  /** Selected city/base restored when a live or permanent travel plan reopens. */
  activeCityContextId?: string;
  /** Persisted arbitrary-city exploration result sets shown on the same globe. */
  discoveries?: TripDiscovery[];
  /**
   * Owner-device Apple Maps offline handoff derived from one confirmed Gmail
   * flight. This records only Jarvis-owned reminders/actions; Maps download
   * and deletion remain an explicit action inside Apple's Maps app.
   */
  offlineMapPreflight?: {
    city: string;
    flightMarker: string;
    flightTitle: string;
    flightStart: number;
    at: number;
    timeZone: string;
    mapUrl: string;
    sourceKey: string;
    todoStatus: "created" | "existing" | "needs_retry";
    reminderStatus: "scheduled";
    /** Calendar provider selected for the protected approval, when any. */
    calendarProvider?: "icloud";
    calendarStatus: "approval_required" | "scheduled" | "needs_connection" | "needs_reconnect";
    /** Saved-trip-only background state; never implies an Apple Maps device action. */
    refreshState?: "scheduled" | "pending_refresh" | "pending_google" | "needs_flight_confirmation" | "needs_city_confirmation" | "too_late" | "trip_missing" | "draft_manual_only" | "pending_city_identity" | "pending_registry";
    refreshError?: string;
    lastCheckedAt?: number;
    nextRefreshAt?: number;
    flightSelectionId?: string;
    calendarRefreshRequired?: boolean;
    updatedAt: number;
  };
};

/** Keep live conversation workspaces distinct from permanent saved trip creations. */
export type TripStorage = "draft" | "creation";

export type TripWorkspaceRef = { draftId: string } | { creationId: string };

export type TripStorageContext = {
  storage: TripStorage;
  /** Trusted host provenance only; never model-authored tool input. */
  sourceMessageId?: string;
};

export type TripRecord = {
  id: string;
  doc: TripDoc;
  storage: TripStorage;
};

export function tripWorkspaceRef(storage: TripStorage, id: string): TripWorkspaceRef {
  return storage === "draft" ? { draftId: id } : { creationId: id };
}

export function bookingsForTripWindow(bookings: ConfirmedBooking[], departDate?: string, returnDate?: string): ConfirmedBooking[] {
  const start = Date.parse(`${departDate ?? ""}T00:00:00Z`);
  const end = Date.parse(`${returnDate ?? ""}T23:59:59Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  return bookings.filter((booking) => {
    const bookingStart = Number(booking.start);
    const bookingEnd = Number(booking.end ?? booking.start);
    return Number.isFinite(bookingStart) && Number.isFinite(bookingEnd) && bookingEnd >= start && bookingStart <= end;
  });
}

