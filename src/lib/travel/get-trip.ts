import "server-only";
import { convexMutation, convexQuery } from "../context";
import type { ConfirmedBooking } from "../booking-email";
import { openStreetMapDistanceKm, searchOpenStreetMapPlaces, type OpenStreetMapPlace } from "../openstreetmap";
import { bookingsForTripWindow, tripWorkspaceRef } from "./hub-action";
import type { TripActivity, TripBookingReference, TripDoc, TripRecord, TripStay, TripStorageContext } from "./hub-action";
import { normalizeTripCityContexts } from "./normalize-trip-city-contexts";
import { tripTotals } from "./places-activities";
import { compactTravelKey } from "./compact-travel-key";

export async function getTrip(id: string, context: TripStorageContext = { storage: "creation" }): Promise<TripRecord | null> {
  if (context.storage === "draft") {
    const row: any = await convexQuery("travelDrafts:get", {
      id,
      ...(context.sourceMessageId ? { sourceMessageId: context.sourceMessageId } : {}),
    }).catch(() => null);
    if (!row?.data || row.state !== "draft") return null;
    try {
      const doc = JSON.parse(row.data) as TripDoc;
      normalizeTripCityContexts(doc);
      return { id: String(row._id), doc, storage: "draft" };
    } catch {
      return null;
    }
  }
  const row: any = await convexQuery("creations:get", { id }).catch(() => null);
  if (!row?.data || row.kind !== "trip") return null;
  try {
    const doc = JSON.parse(row.data) as TripDoc;
    normalizeTripCityContexts(doc);
    return { id: String(row._id), doc, storage: "creation" };
  } catch {
    return null;
  }
}

export async function saveTrip(
  id: string,
  doc: TripDoc,
  showPanel = true,
  context: TripStorageContext = { storage: "creation" },
): Promise<void> {
  normalizeTripCityContexts(doc);
  doc.totals = tripTotals(doc);
  if (context.storage === "draft") {
    const expectedPlanRevision = Number.isSafeInteger(doc.planRevision) ? Number(doc.planRevision) : 0;
    const result = await convexMutation("travelDrafts:updatePlan", {
      id,
      expectedPlanRevision,
      title: doc.title,
      destination: doc.destination,
      data: JSON.stringify(doc),
      ...(context.sourceMessageId ? { sourceMessageId: context.sourceMessageId } : {}),
    });
    if (!result?.ok) {
      if (result?.reason === "stale") throw new Error("This trip changed while you were editing it. Reopen the live workspace and try again.");
      if (result?.reason === "locked") throw new Error("This trip has already been locked into the saved travel library.");
      throw new Error(`Trip draft could not be saved${result?.reason ? `: ${result.reason}` : ""}`);
    }
    doc.planRevision = result.planRevision;
    if (showPanel)
      await convexMutation("ui:setPanel", { type: "trip", value: JSON.stringify(tripWorkspaceRef("draft", id)), title: `trip · ${doc.title}` });
    return;
  }
  await convexMutation("creations:update", { id, title: doc.title, data: JSON.stringify(doc) });
  if (showPanel)
    await convexMutation("ui:setPanel", { type: "trip", value: JSON.stringify(tripWorkspaceRef("creation", id)), title: `trip · ${doc.title}` });
}

const CITY_BOOKING_MAX_DISTANCE_KM = 35;

const CITY_BOOKING_SEARCH_RADIUS_METRES = 48_000;

/** Stable across reopening/reordering, including places with the same name in different towns. */
export function tripActivityId(activity: Pick<TripActivity, "id" | "name" | "lat" | "lng">): string {
  if (activity.id?.trim()) return activity.id.slice(0, 180);
  const lat = Number(activity.lat);
  const lng = Number(activity.lng);
  const coordinates = Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(5)}:${lng.toFixed(5)}` : "unmapped";
  return `osm:${compactTravelKey(activity.name)}:${coordinates}`.slice(0, 180);
}

export function tripStayId(stay: Pick<TripStay, "id" | "name" | "lat" | "lng" | "city">, city = stay.city ?? ""): string {
  if (stay.id?.trim()) return stay.id.slice(0, 180);
  const lat = Number(stay.lat);
  const lng = Number(stay.lng);
  const coordinates = Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(5)}:${lng.toFixed(5)}` : "unmapped";
  return `stay:${compactTravelKey(city)}:${compactTravelKey(stay.name)}:${coordinates}`.slice(0, 180);
}

export function tripActivityFromPlace(place: OpenStreetMapPlace, city: string, discoveryId: string, cityContextId?: string): TripActivity {
  return {
    id: `${discoveryId}:place:${compactTravelKey(place.name)}:${place.lat.toFixed(5)}:${place.lng.toFixed(5)}`.slice(0, 180),
    name: place.name.slice(0, 120),
    lat: place.lat,
    lng: place.lng,
    address: place.address.slice(0, 180) || undefined,
    mapsLink: place.mapsUri,
    ...(place.openingHours ? { openingHours: place.openingHours } : {}),
    ...(place.charge ? { charge: place.charge } : {}),
    ...(place.websiteUrl ? { websiteUrl: place.websiteUrl } : {}),
    ...(place.wikipedia ? { wikipedia: place.wikipedia } : {}),
    ...(place.wikipediaArticle ? { wikipediaArticle: place.wikipediaArticle } : {}),
    ...(place.wikipediaArticle?.thumbnailUrl ? { photo: place.wikipediaArticle.thumbnailUrl } : {}),
    city,
    discoveryId,
    ...(cityContextId ? { cityContextId } : {}),
    source: "OpenStreetMap",
  };
}

function liveTripStayCandidates(doc: TripDoc, candidates: ConfirmedBooking[], now: number): ConfirmedBooking[] {
  return bookingsForTripWindow(candidates, doc.departDate, doc.returnDate)
    .filter((booking) => {
      const start = Number(booking.start);
      const end = Number(booking.end ?? booking.start);
      return booking.kind === "stay" && Boolean(booking.location?.trim()) && Number.isFinite(start) && Number.isFinite(end) && end >= now;
    })
    .sort((left, right) => {
      const leftActive = Number(left.start) <= now && Number(left.end ?? left.start) >= now;
      const rightActive = Number(right.start) <= now && Number(right.end ?? right.start) >= now;
      if (leftActive !== rightActive) return leftActive ? -1 : 1;
      return Number(left.start) - Number(right.start);
    });
}

/**
 * A Gmail stay is displayed only after its address was independently geocoded
 * within the selected city. It remains a read-only reference, never a booking
 * instruction or an inferred location.
 */
export async function verifyTripCityBookingReference(args: {
  doc: TripDoc;
  city: string;
  center: { lat: number; lng: number };
  bookings?: ConfirmedBooking[];
  now?: number;
}): Promise<TripBookingReference | undefined> {
  const now = args.now ?? Date.now();
  for (const booking of liveTripStayCandidates(args.doc, args.bookings ?? args.doc.confirmedBookings ?? [], now)) {
    const lookup = await searchOpenStreetMapPlaces(booking.location!, {
      center: args.center,
      radiusMetres: CITY_BOOKING_SEARCH_RADIUS_METRES,
      maxResults: 1,
    }).catch(() => []);
    const place = lookup[0];
    if (!place) continue;
    const distanceKm = openStreetMapDistanceKm(args.center, place);
    if (!Number.isFinite(distanceKm) || distanceKm > CITY_BOOKING_MAX_DISTANCE_KM) continue;
    const start = Number(booking.start);
    const end = Number(booking.end ?? booking.start);
    return {
      city: args.city.slice(0, 120),
      title: booking.title.slice(0, 180),
      bookingName: booking.bookingName?.slice(0, 180),
      location: booking.location!.slice(0, 300),
      start,
      end,
      timeZone: booking.timeZone,
      lat: place.lat,
      lng: place.lng,
      distanceKm: Math.round(distanceKm * 10) / 10,
      state: start <= now && end >= now ? "active" : "upcoming",
      verifiedAt: now,
    };
  }
  return undefined;
}

export const TRIP_CITY_CONTEXT_LIMIT = 12;

export const TRIP_BOOKING_REFERENCE_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

export function sameTripCity(left: string, right: string): boolean {
  return compactTravelKey(left) === compactTravelKey(right);
}

export function tripCityContextId(city: string, center: { lat: number; lng: number }): string {
  return `city:${compactTravelKey(city)}:${center.lat.toFixed(3)}:${center.lng.toFixed(3)}`.slice(0, 180);
}

