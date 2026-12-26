import "server-only";
import { convexMutation, convexQuery } from "../context";
import { searchOpenStreetMapPlaces } from "../openstreetmap";
import { fixIata } from "./hub-action";
import type { TripActivity, TripCityContext, TripDoc, TripRecord } from "./hub-action";
import { tripActivityId, tripCityContextId } from "./get-trip";

export async function placesActivities(destination: string, vibe?: string, limit = 14): Promise<TripActivity[]> {
  // The adapter serialises public Nominatim requests and never invents the
  // ratings, hours, or photos its public data source does not provide.
  const queries = [`attractions in ${destination}`];
  if (vibe) queries.push(`${vibe} in ${destination}`);
  const seen = new Set<string>();
  const out: TripActivity[] = [];
  for (const query of queries) {
    // The provider serialises public Nominatim requests to respect its policy.
    const places = await searchOpenStreetMapPlaces(query, { maxResults: Math.min(10, limit) }).catch(() => []);
    for (const place of places) {
      const identity = `${place.name}\u0000${place.lat}\u0000${place.lng}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      out.push({
        id: tripActivityId({ name: place.name, lat: place.lat, lng: place.lng }),
        name: place.name.slice(0, 70),
        lat: place.lat,
        lng: place.lng,
        address: place.address.slice(0, 100) || undefined,
        mapsLink: place.mapsUri,
        ...(place.openingHours ? { openingHours: place.openingHours } : {}),
        ...(place.charge ? { charge: place.charge } : {}),
        ...(place.websiteUrl ? { websiteUrl: place.websiteUrl } : {}),
        ...(place.wikipedia ? { wikipedia: place.wikipedia } : {}),
        ...(place.wikipediaArticle ? { wikipediaArticle: place.wikipediaArticle } : {}),
        // The adapter permits this only for an exact OpenStreetMap Wikipedia
        // tag and records the article/attribution alongside it above.
        ...(place.wikipediaArticle?.thumbnailUrl ? { photo: place.wikipediaArticle.thumbnailUrl } : {}),
        city: destination,
        source: "OpenStreetMap",
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export async function findAirport(destIata: string, destination: string): Promise<TripDoc["airport"]> {
  const place = (await searchOpenStreetMapPlaces(`${destIata} airport ${destination}`, { maxResults: 1 }).catch(() => []))[0];
  return place ? { name: place.name.slice(0, 60), lat: place.lat, lng: place.lng } : undefined;
}

export function tripTotals(doc: TripDoc): TripDoc["totals"] {
  const nights = Math.max(1, Math.round((Date.parse(doc.returnDate) - Date.parse(doc.departDate)) / 86_400_000));
  const flights = (doc.locked.flight?.priceGbp ?? doc.flights[0]?.priceGbp ?? 0) * doc.adults;
  const projectedStay = doc.locked.stay ?? doc.stays[0];
  const stay = projectedStay?.totalGbp ?? (projectedStay?.priceGbp ?? 0) * nights;
  const activitiesEst = doc.locked.activities.length * 25 * doc.adults;
  const lockedFlights = (doc.locked.flight?.priceGbp ?? 0) * doc.adults;
  const lockedStay = doc.locked.stay?.totalGbp ?? (doc.locked.stay?.priceGbp ?? 0) * nights;
  return {
    flights: Math.round(flights),
    stay: Math.round(stay),
    activitiesEst,
    total: Math.round(flights + stay + activitiesEst),
    projectedTotal: Math.round(flights + stay + activitiesEst),
    lockedTotal: Math.round(lockedFlights + lockedStay + activitiesEst),
  };
}

// Spawn the globe the moment trip talk starts. Until Daniel explicitly locks
// it, this is a conversation-scoped draft rather than a saved library record.
export async function openTrip(a: {
  destination: string;
  destIata?: string;
  departDate?: string;
  returnDate?: string;
  /** Trusted host provenance when this starts from a chat message. */
  sourceMessageId?: string;
  /** Host-selected conversation thread; worker calls are verified by Convex. */
  threadId?: string;
}): Promise<TripRecord> {
  const destIata = a.destIata ? fixIata(a.destIata) : "";
  const [activeThread, geocode, airport] = await Promise.all([
    convexQuery("ui:getActiveThread", {}).then((value) => (typeof value === "string" && value ? value : "main")),
    fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(a.destination)}&count=1&language=en`, {
      signal: AbortSignal.timeout(6000),
    })
      .then((response) => response.json())
      .catch(() => null),
    destIata ? findAirport(destIata, a.destination) : Promise.resolve(undefined),
  ]);
  const threadId = a.threadId || activeThread;
  let center = { lat: 41.39, lng: 2.17 };
  let destinationCenter: { lat: number; lng: number } | undefined;
  const geocoded = (geocode as any)?.results?.[0];
  if (Number.isFinite(geocoded?.latitude) && Number.isFinite(geocoded?.longitude)) {
    center = { lat: geocoded.latitude, lng: geocoded.longitude };
    destinationCenter = center;
  }
  const openedAt = Date.now();
  const initialCityContext = destinationCenter ? {
    id: tripCityContextId(a.destination, destinationCenter),
    city: a.destination.trim().slice(0, 120),
    center: destinationCenter,
    source: "destination" as const,
    createdAt: openedAt,
    updatedAt: openedAt,
  } satisfies TripCityContext : undefined;
  const doc: TripDoc = {
    kind: "trip",
    title: `${a.destination} · planning`,
    destination: a.destination,
    destIata,
    origin: "LHR",
    // The globe opens before provider work starts. Keep dates that were
    // already spoken in that first durable draft rather than briefly showing
    // an undated trip until the scout's later provider patch arrives.
    departDate: a.departDate?.trim() ?? "",
    returnDate: a.returnDate?.trim() ?? "",
    adults: 2,
    budgetGbp: 0,
    status: "scouting",
    includeFlights: undefined,
    threadId,
    center,
    destinationCenter,
    ...(initialCityContext ? { cityContexts: [initialCityContext], activeCityContextId: initialCityContext.id } : {}),
    airport,
    flights: [],
    stays: [],
    activities: [],
    locked: { activities: [] },
    providers: {
      flights: { status: "queued", source: "Google Flights" },
      stays: { status: "queued", source: "Google Hotels" },
      activities: { status: "queued", source: "OpenStreetMap" },
      airport: { status: airport ? "ready" : "queued", source: "OpenStreetMap", count: airport ? 1 : 0, checkedAt: airport ? Date.now() : undefined },
    },
  };
  const created = await convexMutation("travelDrafts:createDraft", {
    threadId,
    title: doc.title,
    destination: doc.destination,
    data: JSON.stringify(doc),
    ...(a.sourceMessageId ? { sourceMessageId: a.sourceMessageId } : {}),
  });
  if (!created?.ok || !created.id) throw new Error(`Trip draft could not be created${created?.reason ? `: ${created.reason}` : ""}`);
  const id = String(created.id);
  doc.planRevision = Number.isSafeInteger(created.planRevision) ? created.planRevision : 0;
  await convexMutation("ui:setPanel", { type: "trip", value: JSON.stringify({ draftId: id }), title: `trip · ${a.destination}` });
  return { id, doc, storage: "draft" };
}

