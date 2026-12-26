import "server-only";
import { convexMutation } from "../context";
import type { ConfirmedBooking } from "../booking-email";
import { enrichOpenStreetMapPlacesWithWikimedia, openStreetMapDirectionsUrl, routeOpenStreetMapItinerary, searchOpenStreetMapPlaces } from "../openstreetmap";
import { isTripTime, isTripTravelMode, stableTripItemId, type TripDayRoute, type TripItineraryItem, type TripTravelMode } from "../trip-itinerary";
import { tripWorkspaceRef } from "./hub-action";
import type { TripActivity, TripBookingReference, TripDiscovery, TripDoc, TripStorage, TripStorageContext } from "./hub-action";
import { compactTravelKey, currentTripBookingReference, validTripCenter } from "./compact-travel-key";
import { activateTripCityContext } from "./normalize-trip-city-contexts";
import { saveTrip, tripActivityFromPlace, tripActivityId } from "./get-trip";

async function routeTripDiscovery(
  items: TripActivity[],
  mode: TripTravelMode,
  bookingReference?: TripBookingReference,
): Promise<TripDayRoute> {
  const mapped = items.filter((item): item is TripActivity & { id: string; lat: number; lng: number } =>
    Boolean(item.id) && Number.isFinite(item.lat) && Number.isFinite(item.lng),
  );
  const calculatedAt = Date.now();
  const liveBooking = currentTripBookingReference(bookingReference, calculatedAt);
  const bookedBase = liveBooking && validTripCenter(liveBooking)
    ? {
      id: `booking:${liveBooking.cityContextId ?? compactTravelKey(liveBooking.city)}:${liveBooking.start}`.slice(0, 180),
      lat: Number(liveBooking.lat),
      lng: Number(liveBooking.lng),
    }
    : undefined;
  const stops = bookedBase ? [bookedBase, ...mapped] : mapped;
  if (stops.length < 2 || mode === "transit") return { mode, status: "unavailable", calculatedAt };
  const route = await routeOpenStreetMapItinerary({ points: stops.map((item) => ({ lat: item.lat, lng: item.lng })), mode });
  if (!route) return { mode, status: "unavailable", calculatedAt };
  return {
    mode,
    status: "ready",
    coordinates: route.coordinates,
    durationSeconds: route.durationSeconds,
    distanceMeters: route.distanceMeters,
    legs: route.legs.map((leg, index) => ({
      fromItemId: stops[index]!.id,
      toItemId: stops[index + 1]!.id,
      durationSeconds: leg.durationSeconds,
      distanceMeters: leg.distanceMeters,
    })),
    attribution: route.attribution,
    directionsUrl: openStreetMapDirectionsUrl({
      origin: stops[0]!,
      destination: stops[stops.length - 1]!,
      waypoints: stops.slice(1, -1),
      mode,
    }),
    calculatedAt,
  };
}

/** Persist one real, source-backed arbitrary-city discovery on the trip itself. */
export async function discoverTripPlaces(args: {
  id: string;
  doc: TripDoc;
  storage?: TripStorage;
  sourceMessageId?: string;
  city: string;
  query: string;
  mode?: TripTravelMode;
  includeRoute?: boolean;
}): Promise<{ doc: TripDoc; discovery: TripDiscovery }> {
  const city = args.city.trim().slice(0, 120);
  const query = args.query.trim().slice(0, 120);
  if (!city) throw new Error("Name the city or town to explore.");
  if (!query) throw new Error("Name the kind of places to find.");
  const cityLookup = await searchOpenStreetMapPlaces(city, { maxResults: 1 });
  const cityMatch = cityLookup[0];
  if (!cityMatch) throw new Error(`I couldn't locate ${city} on the map.`);
  const center = { lat: cityMatch.lat, lng: cityMatch.lng };
  const raw = await searchOpenStreetMapPlaces(`${query} in ${city}`, { center, radiusMetres: 28_000, maxResults: 10 });
  const places = await enrichOpenStreetMapPlacesWithWikimedia(raw);
  if (!places.length) throw new Error(`I couldn't find source-backed places for ${query} in ${city}.`);

  const fetchedAt = Date.now();
  const discoveryId = `discovery:${fetchedAt.toString(36)}:${compactTravelKey(city)}:${compactTravelKey(query)}`.slice(0, 180);
  const activated = await activateTripCityContext({
    doc: args.doc,
    city,
    center,
    source: "explore",
    now: fetchedAt,
  });
  const items = places.map((place) => tripActivityFromPlace(place, city, discoveryId, activated.context.id));
  const mode = isTripTravelMode(args.mode) ? args.mode : "walking";
  const route = args.includeRoute === false
    ? undefined
    : await routeTripDiscovery(items.slice(0, 8), mode, activated.bookingReference);
  const discovery: TripDiscovery = {
    id: discoveryId,
    cityContextId: activated.context.id,
    city,
    query,
    center,
    fetchedAt,
    provider: "OpenStreetMap",
    items,
    route,
    ...(activated.bookingReference ? { bookingReference: activated.bookingReference } : {}),
  };
  const matchingCityAndQuery = (entry: TripDiscovery) => (
    entry.cityContextId === activated.context.id
    || compactTravelKey(entry.city) === compactTravelKey(city)
  ) && compactTravelKey(entry.query) === compactTravelKey(query);
  args.doc.discoveries = [...(args.doc.discoveries ?? []).filter((entry) => !matchingCityAndQuery(entry)), discovery].slice(-8);
  const known = new Set(args.doc.activities.map((activity) => tripActivityId(activity)));
  args.doc.activities = [...args.doc.activities, ...items.filter((item) => !known.has(tripActivityId(item)))];
  await saveTrip(args.id, args.doc, true, { storage: args.storage ?? "creation", sourceMessageId: args.sourceMessageId });
  return { doc: args.doc, discovery };
}

/** Atomically promotes an already-CAS-saved draft and its deterministic mind map. */
export async function lockTripDraft(
  id: string,
  doc: TripDoc,
  context: Omit<TripStorageContext, "storage"> = {},
): Promise<{ creationId: string; mindmapCreationId?: string; alreadyLocked: boolean }> {
  const expectedPlanRevision = Number.isSafeInteger(doc.planRevision) ? Number(doc.planRevision) : 0;
  const result = await convexMutation("travelDrafts:lockDraft", {
    id,
    expectedPlanRevision,
    ...(context.sourceMessageId ? { sourceMessageId: context.sourceMessageId } : {}),
  });
  if (!result?.ok || !result.creationId) {
    if (result?.reason === "stale") throw new Error("This trip changed while it was being locked. Reopen the live workspace and try again.");
    if (result?.reason === "expired") throw new Error("This travel draft expired before it could be locked. Start a fresh plan to continue.");
    throw new Error(`Trip could not be locked${result?.reason ? `: ${result.reason}` : ""}`);
  }
  const creationId = String(result.creationId);
  const mindmapCreationId = result.mindmapCreationId ? String(result.mindmapCreationId) : undefined;
  await convexMutation("ui:setPanel", {
    type: "trip",
    value: JSON.stringify(tripWorkspaceRef("creation", creationId)),
    title: `trip · ${doc.title}`,
  });
  await convexMutation("chatQueue:postCard", {
    threadId: doc.threadId,
    type: "trip",
    value: JSON.stringify(tripWorkspaceRef("creation", creationId)),
    title: `trip · ${doc.title}`,
  }).catch(() => {});
  return { creationId, mindmapCreationId, alreadyLocked: result.alreadyLocked === true };
}

export function bookingDate(booking: ConfirmedBooking): string | undefined {
  if (!booking.start) return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: booking.timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(booking.start);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    return year && month && day ? `${year}-${month}-${day}` : undefined;
  } catch {
    return new Date(booking.start).toISOString().slice(0, 10);
  }
}

export function bookingTime(booking: ConfirmedBooking): string | undefined {
  if (booking.allDay || !booking.start) return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: booking.timeZone || "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(booking.start);
    const hour = parts.find((part) => part.type === "hour")?.value;
    const minute = parts.find((part) => part.type === "minute")?.value;
    return hour && minute && isTripTime(`${hour}:${minute}`) ? `${hour}:${minute}` : undefined;
  } catch {
    return undefined;
  }
}

export function activityForItem(doc: TripDoc, item: TripItineraryItem): TripActivity | undefined {
  return doc.activities.find((activity) => activity.id === item.placeId)
    ?? doc.activities.find((activity) => activity.name === item.placeId || activity.name === item.title);
}

export function itemCoordinates(doc: TripDoc, item: TripItineraryItem): { lat: number; lng: number } | undefined {
  if (Number.isFinite(item.lat) && Number.isFinite(item.lng)) return { lat: Number(item.lat), lng: Number(item.lng) };
  const activity = activityForItem(doc, item);
  if (Number.isFinite(activity?.lat) && Number.isFinite(activity?.lng)) return { lat: Number(activity?.lat), lng: Number(activity?.lng) };
  if (item.kind === "hotel" && Number.isFinite(doc.locked.stay?.lat) && Number.isFinite(doc.locked.stay?.lng)) {
    return { lat: Number(doc.locked.stay?.lat), lng: Number(doc.locked.stay?.lng) };
  }
  return undefined;
}

export function defaultActivityItems(doc: TripDoc, date: string, pool: TripActivity[], offset: number): TripItineraryItem[] {
  return ["10:00", "14:30"].flatMap((time, index) => {
    const activity = pool[offset + index];
    if (!activity) return [];
    return [{
      id: stableTripItemId(date, "activity", activity.name, index),
      date,
      time,
      durationMinutes: 90,
      title: activity.name,
      kind: "activity" as const,
      placeId: tripActivityId(activity),
      cityContextId: activity.cityContextId,
      lat: Number.isFinite(activity.lat) ? activity.lat : undefined,
      lng: Number.isFinite(activity.lng) ? activity.lng : undefined,
      link: activity.mapsLink,
      note: activity.rating ? `★ ${activity.rating}` : "Suggested time",
      source: "recommendation" as const,
    }];
  });
}

