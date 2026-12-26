import "server-only";
import { convexMutation } from "../context";
import type { ConfirmedBooking } from "../booking-email";
import { isTripTime, isTripTravelMode, normalizeTripItinerary, routeNeedsRefresh, sortTripItineraryItems, stableTripItemId, type TripItineraryDay, type TripItineraryItem, type TripTravelMode } from "../trip-itinerary";
import { hubAction } from "./hub-action";
import type { TripActivity, TripDoc, TripStorage, TripStorageContext } from "./hub-action";
import { saveTrip, tripActivityId } from "./get-trip";
import { buildItinerary, refreshTripDayRoute, routeItemsForDay } from "./build-itinerary";

export async function saveTripItinerary(
  id: string,
  doc: TripDoc,
  itinerary: TripItineraryDay[],
  mindmapCreationId?: string,
  context: TripStorageContext = { storage: "creation" },
  ensureMindmap = false,
): Promise<TripDoc> {
  const normalized = normalizeTripItinerary(itinerary);
  if (context.storage === "draft") {
    const next: TripDoc = { ...doc, itinerary: normalized, mindmapCreationId: mindmapCreationId ?? doc.mindmapCreationId };
    await saveTrip(id, next, true, context);
    return next;
  }
  const planRevision = Math.max(0, Number(doc.planRevision) || 0) + 1;
  const result: any = await convexMutation("creations:updateTripItinerary", {
    id,
    itinerary: JSON.stringify(normalized),
    planRevision,
    mindmapCreationId,
    ensureMindmap,
  });
  if (!result?.ok) {
    if (result?.reason === "stale") throw new Error("This trip changed while its route was being refreshed. Please try that day again.");
    throw new Error("Trip itinerary could not be saved.");
  }
  const persistedMindmapCreationId = typeof result.mindmapCreationId === "string"
    ? result.mindmapCreationId
    : mindmapCreationId ?? doc.mindmapCreationId;
  return { ...doc, itinerary: normalized, planRevision, mindmapCreationId: persistedMindmapCreationId };
}

export async function scheduleTripDay(args: {
  id: string;
  doc: TripDoc;
  storage?: TripStorage;
  sourceMessageId?: string;
  date: string;
  activityNames?: string[];
  times?: string[];
  mode?: TripTravelMode;
  lock?: boolean;
}): Promise<TripDoc> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error("Use a specific itinerary date (YYYY-MM-DD).");
  const itinerary = buildItinerary(args.doc);
  const dayIndex = itinerary.findIndex((day) => day.date === args.date);
  if (dayIndex < 0) throw new Error("That day is outside this trip's dates.");
  const day = itinerary[dayIndex];
  if (day.status === "locked" && args.lock !== false) throw new Error("That day is locked. Explicitly unlock it before changing the route.");
  const names = args.activityNames?.slice(0, 8) ?? day.items
    .filter((item) => item.kind === "activity")
    .map((item) => item.placeId ?? item.title)
    .filter(Boolean);
  const activities = names.map((name) =>
    args.doc.activities.find((activity) => activity.id === name)
      ?? args.doc.activities.find((activity) => activity.name === name),
  ).filter(Boolean) as TripActivity[];
  if (activities.length !== names.length) throw new Error("Choose activities from this trip's current place list.");
  const kept = args.activityNames ? day.items.filter((item) => item.kind !== "activity") : day.items.filter((item) => item.kind !== "activity");
  const activityItems = activities.map((activity, index) => ({
    id: stableTripItemId(args.date, "activity", activity.name, index),
    date: args.date,
    time: isTripTime(args.times?.[index]) ? args.times?.[index] : undefined,
    durationMinutes: 90,
    title: activity.name,
    kind: "activity" as const,
    placeId: tripActivityId(activity),
    cityContextId: activity.cityContextId,
    lat: activity.lat,
    lng: activity.lng,
    link: activity.mapsLink,
    note: activity.rating ? `★ ${activity.rating}` : undefined,
    source: "owner" as const,
    locked: args.lock === true || undefined,
  }));
  const replacement: TripItineraryDay = {
    ...day,
    status: args.lock === true ? "locked" : args.lock === false ? "draft" : day.status,
    items: sortTripItineraryItems([...kept, ...activityItems]),
  };
  const mode = isTripTravelMode(args.mode) ? args.mode : replacement.route?.mode ?? "walking";
  itinerary[dayIndex] = await refreshTripDayRoute(args.doc, replacement, mode);
  return saveTripItinerary(args.id, args.doc, itinerary, undefined, { storage: args.storage ?? "creation", sourceMessageId: args.sourceMessageId });
}

/** Adds one user-requested, geocoded place without pretending it came from the scout list. */
export async function addTripPlaceToDay(args: {
  id: string;
  doc: TripDoc;
  storage?: TripStorage;
  sourceMessageId?: string;
  date: string;
  place: { id?: string; name: string; lat: number; lng: number; link?: string; note?: string; cityContextId?: string };
  time?: string;
  mode?: TripTravelMode;
}): Promise<TripDoc> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error("Use a specific itinerary date (YYYY-MM-DD).");
  if (!args.place.name.trim() || !Number.isFinite(args.place.lat) || !Number.isFinite(args.place.lng) || Math.abs(args.place.lat) > 90 || Math.abs(args.place.lng) > 180) {
    throw new Error("That place did not include a valid mapped location.");
  }
  const itinerary = buildItinerary(args.doc);
  const dayIndex = itinerary.findIndex((day) => day.date === args.date);
  if (dayIndex < 0) throw new Error("That day is outside this trip's dates.");
  const day = itinerary[dayIndex];
  if (day.status === "locked") throw new Error("That day is locked. Explicitly unlock it before adding a new place.");
  const placeId = args.place.id?.trim().slice(0, 180) || tripActivityId(args.place);
  const duplicate = day.items.find((item) => item.placeId === placeId || (item.title.toLowerCase() === args.place.name.trim().toLowerCase() && item.lat === args.place.lat && item.lng === args.place.lng));
  const item: TripItineraryItem = duplicate ?? {
    id: stableTripItemId(args.date, "activity", args.place.name, day.items.filter((entry) => entry.kind === "activity").length),
    date: args.date,
    time: isTripTime(args.time) ? args.time : undefined,
    durationMinutes: 90,
    title: args.place.name.trim().slice(0, 180),
    kind: "activity",
    placeId,
    cityContextId: args.place.cityContextId?.trim().slice(0, 180) || undefined,
    lat: args.place.lat,
    lng: args.place.lng,
    link: args.place.link,
    note: args.place.note,
    source: "owner",
  };
  const nextDay: TripItineraryDay = {
    ...day,
    items: sortTripItineraryItems(duplicate ? day.items : [...day.items, item]),
  };
  const mode = isTripTravelMode(args.mode) ? args.mode : nextDay.route?.mode ?? "walking";
  itinerary[dayIndex] = await refreshTripDayRoute(args.doc, nextDay, mode);
  return saveTripItinerary(args.id, args.doc, itinerary, undefined, { storage: args.storage ?? "creation", sourceMessageId: args.sourceMessageId });
}

/** Bounded sequential refresh keeps public OSRM routing courteous and honest. */
export async function refreshTripItineraryRoutes(doc: TripDoc, itinerary: TripItineraryDay[], mode: TripTravelMode = "walking"): Promise<TripItineraryDay[]> {
  const refreshed: TripItineraryDay[] = [];
  for (const day of itinerary) {
    if (refreshed.length >= 14) {
      refreshed.push(routeNeedsRefresh(day, day.route?.mode ?? mode));
      continue;
    }
    const points = routeItemsForDay(doc, day);
    refreshed.push(points.length >= 2 ? await refreshTripDayRoute(doc, day, day.route?.mode ?? mode) : day);
  }
  return refreshed;
}

// Airport transfer from the locked hotel's coordinates — real drive time.
export async function computeTransfer(doc: TripDoc): Promise<TripDoc["transfer"]> {
  const stay = doc.locked.stay;
  if (!stay?.lat || !stay?.lng || !doc.airport?.lat) return undefined;
  try {
    const r = await hubAction("travelActions:routeLeg", {
      fromLat: doc.airport.lat,
      fromLng: doc.airport.lng,
      toLat: stay.lat,
      toLng: stay.lng,
      mode: "car",
    });
    if (!r?.available) return undefined;
    return { durationText: r.durationText, distanceText: r.distanceText, mode: "car", fareText: r.fareText };
  } catch {
    return undefined;
  }
}

export const addDays = (date: string, n: number) => {
  const d = new Date(Date.parse(date) + n * 86_400_000);
  return d.toISOString().slice(0, 10);
};

export const dayLabel = (date: string) =>
  new Date(date + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

export const hhmm = (s?: string) => (s && /\d{2}:\d{2}/.test(s) ? s.match(/(\d{2}:\d{2})/)![1] : "");

export function mergeConfirmedBookings(doc: TripDoc, bookings: ConfirmedBooking[]): number {
  const existing = new Map((doc.confirmedBookings ?? []).map((booking) => [booking.marker, booking]));
  for (const booking of bookings) existing.set(booking.marker, booking);
  doc.confirmedBookings = [...existing.values()].sort((left, right) => (left.start ?? Number.MAX_SAFE_INTEGER) - (right.start ?? Number.MAX_SAFE_INTEGER));
  if (doc.departDate && doc.returnDate) doc.itinerary = buildItinerary(doc);
  return doc.confirmedBookings.length;
}

/** A successful Gmail scan is authoritative for this trip window. */
export function replaceConfirmedBookings(doc: TripDoc, bookings: ConfirmedBooking[]): number {
  doc.confirmedBookings = [...bookings].sort((left, right) => (left.start ?? Number.MAX_SAFE_INTEGER) - (right.start ?? Number.MAX_SAFE_INTEGER));
  if (doc.departDate && doc.returnDate) doc.itinerary = buildItinerary(doc);
  return doc.confirmedBookings.length;
}

