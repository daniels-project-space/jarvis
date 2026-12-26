"use client";
import "maplibre-gl/dist/maplibre-gl.css";
import { belongsToCityContext, cityName, validLatLng } from "./coordinate";
import type { CityContext, Coordinate, ItineraryDay, ItineraryRoute, TripDoc } from "./coordinate";
import { itineraryItemKey } from "./trip-location-follow-control";

export type TripCityContext = {
  id: string;
  city: string;
  center: { lat: number; lng: number };
  source?: string;
  createdAt?: number;
  updatedAt?: number;
  bookingReference?: TripBookedStayReferenceValue;
  bookingCheckedAt?: number;
};

export type TripMapMarker = { key: string; lat: number; lng: number; kind: "stay" | "activity" | "airport"; name: string; locked?: boolean; discoveryId?: string };

export type Marker = TripMapMarker;

export const KIND_COLOR: Record<string, string> = { stay: "#00ff88", activity: "#5cc8ff", airport: "#ffb454" };

export const sameCity = (left: unknown, right: unknown) => {
  const normalizedLeft = cityName(left).toLocaleLowerCase("en-GB");
  const normalizedRight = cityName(right).toLocaleLowerCase("en-GB");
  return Boolean(normalizedLeft && normalizedRight && normalizedLeft === normalizedRight);
};

export const cityContextsForTrip = (doc: TripDoc | null): CityContext[] => {
  const contexts = Array.isArray(doc?.cityContexts)
    ? doc.cityContexts.filter(
        (context: unknown): context is CityContext =>
          Boolean(context)
          && typeof context === "object"
          && typeof (context as CityContext).id === "string"
          && Boolean(cityName((context as CityContext).city))
          && validLatLng((context as CityContext).center?.lat, (context as CityContext).center?.lng),
      )
    : [];
  if (contexts.length) return contexts;

  const legacyCity = cityName(doc?.destination ?? doc?.city);
  const legacyCenter = validLatLng(doc?.center?.lat, doc?.center?.lng)
    ? { lat: Number(doc?.center?.lat), lng: Number(doc?.center?.lng) }
    : { lat: 51.5074, lng: -0.1278 };
  return legacyCity
    ? [{ id: "legacy-trip-city", city: legacyCity, center: legacyCenter, source: "legacy trip" }]
    : [];
};

/**
 * The map, candidate lists, and timeline are all projected onto one saved city
 * context. Keep the persistent "locked in" summary on that same boundary: the
 * transfer document is attached to the one globally locked stay, so it is only
 * meaningful while that stay is visible in the selected city.
 */
export function cityScopedLockedPlan(
  doc: TripDoc,
  activeCityContext: CityContext | null,
  cityContexts: CityContext[],
) {
  const stay = belongsToCityContext(doc.locked?.stay, activeCityContext, cityContexts)
    ? doc.locked?.stay
    : undefined;
  const lockedActivityRefs = new Set(
    Array.isArray(doc.locked?.activities)
      ? doc.locked.activities.map((activity: unknown) => String(activity).trim()).filter(Boolean)
      : [],
  );
  const activities = Array.isArray(doc.activities)
    ? doc.activities.filter((activity: unknown) => {
        const entry = activity as { id?: unknown; name?: unknown };
        return belongsToCityContext(activity, activeCityContext, cityContexts)
          && (lockedActivityRefs.has(String(entry.id ?? "")) || lockedActivityRefs.has(String(entry.name ?? "")));
      })
    : [];

  return {
    stay,
    activities,
    transfer: stay ? doc.transfer : undefined,
  };
}

/**
 * Projects persisted multi-city itinerary data onto the active map base.
 *
 * A route stores geometry for the full original day rather than per-stop
 * segments. When a day contains stops from more than one city, retaining that
 * geometry for either city would draw a route from the other one. Keep the
 * relevant tiles, but deliberately withhold the unverifiable mixed-city route
 * until a city-specific route is saved.
 */
export function cityScopedItineraryDays(
  days: ItineraryDay[],
  activeCityContext: CityContext | null,
  cityContexts: CityContext[],
): ItineraryDay[] {
  return days.flatMap((day) => {
    const items = day.items.filter((item) => belongsToCityContext(item, activeCityContext, cityContexts));
    if (!items.length) return [];
    const routeIsEntirelyInActiveCity = items.length === day.items.length;
    return [{ ...day, items, route: routeIsEntirelyInActiveCity ? day.route : undefined }];
  });
}

/** The itinerary-only marker projection used by the active-city map. */
export function itineraryMapMarkers(
  days: ItineraryDay[],
  doc: TripDoc,
): TripMapMarker[] {
  return days.flatMap((day) => day.items.flatMap((item, index) => {
    const lat = Number(item.lat);
    const lng = Number(item.lng);
    if (!validLatLng(lat, lng)) return [];
    const kind: TripMapMarker["kind"] = item.kind === "flight" ? "airport" : item.kind === "hotel" || item.kind === "stay" ? "stay" : "activity";
    return [{
      key: `it:${itineraryItemKey(day, item, index)}`,
      lat,
      lng,
      kind,
      name: item.title,
      locked: item.source === "confirmed" || item.source === "gmail" || doc.status === "planned",
    }];
  }));
}

export const validRouteCoordinates = (route?: ItineraryRoute | null): Coordinate[] =>
  (route?.coordinates ?? []).filter(
    (coordinate): coordinate is Coordinate =>
      Array.isArray(coordinate) && coordinate.length >= 2 && validLatLng(coordinate[1], coordinate[0]),
  );

export const routeModeLabel = (mode?: string) => {
  switch (mode) {
    case "walking":
      return "walk";
    case "bicycling":
    case "cycling":
      return "cycle";
    case "driving":
      return "drive";
    case "transit":
      return "transit";
    default:
      return mode;
  }
};

export const durationText = (minutes: unknown) => {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) return null;
  const wholeMinutes = Math.round(minutes);
  const hours = Math.floor(wholeMinutes / 60);
  return hours ? `${hours}h${wholeMinutes % 60 ? ` ${wholeMinutes % 60}m` : ""}` : `${wholeMinutes} min`;
};

export const durationSecondsText = (seconds: unknown) =>
  typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 ? durationText(seconds / 60) : null;

export const distanceText = (meters: unknown) => {
  if (typeof meters !== "number" || !Number.isFinite(meters) || meters < 0) return null;
  return meters >= 1000 ? `${(meters / 1000).toFixed(meters >= 10_000 ? 0 : 1)} km` : `${Math.round(meters)} m`;
};

export type TripBookedStayReferenceValue = {
  cityContextId?: string;
  city?: string;
  title?: string;
  bookingName?: string;
  location?: string;
  start?: number;
  end?: number;
  timeZone?: string;
  lat?: number;
  lng?: number;
  distanceKm?: number;
  verifiedAt?: number;
};

export const BOOKING_REFERENCE_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

export function isFreshTripBookedStayReference(
  booking: TripBookedStayReferenceValue,
  city: string,
  now = Date.now(),
) {
  const bookingCity = typeof booking.city === "string" ? booking.city.trim().toLocaleLowerCase("en-GB") : "";
  const selectedCity = city.trim().toLocaleLowerCase("en-GB");
  const start = Number(booking.start);
  const end = Number(booking.end ?? booking.start);
  const verifiedAt = Number(booking.verifiedAt);
  return Boolean(bookingCity && bookingCity === selectedCity && booking.location)
    && Number.isFinite(start)
    && Number.isFinite(end)
    && end >= now
    && Number.isFinite(verifiedAt)
    && verifiedAt <= now
    && now - verifiedAt <= BOOKING_REFERENCE_MAX_AGE_MS;
}

/**
 * A fresh Gmail reference belongs to the selected city context, not merely to
 * the legacy top-level booking projection. This keeps its pin present when a
 * saved plan only carries the canonical city-context reference.
 */
export function bookedStayMapMarker(
  booking: TripBookedStayReferenceValue,
  activeCityContext: Pick<CityContext, "id" | "city"> | null,
  now = Date.now(),
): TripMapMarker | null {
  if (!activeCityContext) return null;
  if (booking.cityContextId && booking.cityContextId !== activeCityContext.id) return null;
  const city = cityName(booking.city) || activeCityContext.city;
  const scopedBooking = { ...booking, city, cityContextId: booking.cityContextId ?? activeCityContext.id };
  if (!isFreshTripBookedStayReference(scopedBooking, activeCityContext.city, now)) return null;
  const lat = Number(scopedBooking.lat);
  const lng = Number(scopedBooking.lng);
  if (!validLatLng(lat, lng)) return null;
  return {
    key: `booking:${scopedBooking.cityContextId}:${scopedBooking.start}`,
    lat,
    lng,
    kind: "stay",
    name: `Booked location · ${city}`,
    locked: true,
  };
}

/**
 * Keep one visual pin per exact place and type, while ensuring a verified
 * booked stay is never hidden behind a suggested or previously locked stay
 * at the same coordinates. The booking pin has the distinct locked treatment
 * and label that lets someone orient themselves on the active city's map.
 */
export function mergeTripMapMarker(markers: TripMapMarker[], marker: TripMapMarker): TripMapMarker[] {
  const existingIndex = markers.findIndex(
    (existing) => existing.lat === marker.lat && existing.lng === marker.lng && existing.kind === marker.kind,
  );
  if (existingIndex < 0) return [...markers, marker];

  const existing = markers[existingIndex];
  const incomingIsBooked = marker.key.startsWith("booking:");
  const existingIsBooked = existing.key.startsWith("booking:");
  if ((incomingIsBooked && !existingIsBooked) || (marker.locked && !existing.locked)) {
    const next = [...markers];
    next[existingIndex] = marker;
    return next;
  }
  return markers;
}

const bookingDateText = (value: number | undefined, timeZone?: string) => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: timeZone || "UTC",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(value);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(value);
  }
};

export function TripBookedStayReference({ booking, checkedAt, now = Date.now() }: { booking: TripBookedStayReferenceValue; checkedAt?: number; now?: number }) {
  if (typeof booking.end === "number" && booking.end < now) return null;
  const active = typeof booking.start === "number" && booking.start <= now && (!booking.end || booking.end >= now);
  const start = bookingDateText(booking.start, booking.timeZone);
  const end = bookingDateText(booking.end, booking.timeZone);
  const checked = bookingDateText(checkedAt, booking.timeZone);
  return (
    <div aria-label="Booked stay reference" className="pointer-events-none absolute bottom-9 left-3 max-w-[calc(100%-1.5rem)] rounded-lg border border-emerald-300/25 bg-black/65 px-2.5 py-2 text-left shadow-lg backdrop-blur">
      <div className="hud-label !text-[8px] !text-emerald-200">booked location{booking.city ? ` · ${booking.city}` : ""} · {active ? "active" : "upcoming"}</div>
      <div className="mt-0.5 truncate text-[11px] font-medium text-ice">{booking.bookingName || booking.title || "confirmed stay"}</div>
      {booking.location && <div className="mt-0.5 line-clamp-2 text-[9px] leading-snug text-slate">{booking.location}</div>}
      {(start || end || checked) && <div className="mt-1 text-[8px] text-slate">Read-only Gmail · {[start, end].filter(Boolean).join(" → ")}{typeof booking.distanceKm === "number" ? ` · verified ${booking.distanceKm} km from centre` : ""}{checked ? ` · checked ${checked}` : ""}</div>}
    </div>
  );
}

