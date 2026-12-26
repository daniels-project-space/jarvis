import "server-only";
import { convexMutation, convexQuery } from "../context";
import { lookupGmailBookingsReadOnly, type ConfirmedBooking } from "../booking-email";
import { bookingsForTripWindow, fixIata, hubAction, tripWorkspaceRef } from "./hub-action";
import type { TripDoc, TripFlight, TripProviderState, TripRecord, TripStay, TripStorage } from "./hub-action";
import { getTrip, sameTripCity, saveTrip, tripStayId, verifyTripCityBookingReference } from "./get-trip";
import { findAirport, openTrip, placesActivities, tripTotals } from "./places-activities";
import { activeTripCityContext, normalizeTripCityContexts, setTripBookingReference, setTripCityContextBookingReference } from "./normalize-trip-city-contexts";

// Progressive scout: the workspace appears immediately, and each provider
// patches the same trip atomically as soon as it returns.
export async function scoutTrip(a: {
  destination: string;
  destIata: string;
  origin: string;
  departDate: string;
  returnDate: string;
  adults: number;
  budgetGbp: number;
  vibe?: string;
  maxPricePerNight?: number;
  vacationRentals?: boolean;
  includeFlights?: boolean; // Daniel doesn't always fly — never assume
  reuseId?: string; // populate the exact already-open workspace only
  reuseStorage?: TripStorage;
  sourceMessageId?: string;
  /** Trusted chat provenance for a newly opened workspace. */
  threadId?: string;
}): Promise<TripRecord> {
  const nights = Math.max(1, Math.round((Date.parse(a.returnDate) - Date.parse(a.departDate)) / 86_400_000));
  // Budget shaping: stays get ~45% of total budget unless caller overrides.
  const perNightCap = a.maxPricePerNight ?? Math.max(30, Math.round((a.budgetGbp * 0.45) / nights));
  const origin = fixIata(a.origin);
  const destIata = fixIata(a.destIata);
  // This is read-only and intentionally starts alongside trip setup. A failed
  // Gmail connection must never prevent an unrelated city plan from opening.
  const bookingLookup = lookupGmailBookingsReadOnly({ days: 730, maxResults: 24 })
    .then((bookings) => ({ bookings, checkedAt: Date.now() }))
    .catch(() => ({ bookings: [] as ConfirmedBooking[], checkedAt: undefined }));

  let id = a.reuseId;
  let storage: TripStorage = a.reuseStorage ?? "draft";
  let prior: TripDoc | undefined;
  if (id) {
    const existing = await getTrip(id, { storage, sourceMessageId: a.sourceMessageId });
    if (existing) {
      prior = existing.doc;
      storage = existing.storage;
    } else {
      id = undefined;
    }
  }
  if (!id) {
    const opened = await openTrip({
      destination: a.destination,
      destIata,
      departDate: a.departDate,
      returnDate: a.returnDate,
      sourceMessageId: a.sourceMessageId,
      threadId: a.threadId,
    });
    id = opened.id;
    prior = opened.doc;
    storage = opened.storage;
  }
  if (!id) throw new Error("Trip workspace could not be created");
  const tripId = id;
  const priorActiveCity = prior ? activeTripCityContext(prior) : undefined;
  // A worker turn may finish after the owner has selected another chat. The
  // turn's provenance, not that global UI selection, owns any new trip draft.
  const threadId = prior?.threadId || a.threadId || ((await convexQuery("ui:getActiveThread", {})) as string) || "main";
  const preservePlan = Boolean(prior && prior.departDate === a.departDate && prior.returnDate === a.returnDate);
  const doc: TripDoc = {
    kind: "trip",
    title: `${a.destination} · ${a.departDate.slice(5)} → ${a.returnDate.slice(5)}`,
    destination: a.destination,
    destIata,
    origin,
    departDate: a.departDate,
    returnDate: a.returnDate,
    adults: a.adults,
    budgetGbp: a.budgetGbp,
    vibe: a.vibe,
    status: storage === "creation" && preservePlan && prior?.status === "planned" ? "planned" : "scouting",
    includeFlights: a.includeFlights !== false,
    threadId,
    center: priorActiveCity?.center ?? prior?.center ?? { lat: 41.39, lng: 2.17 },
    destinationCenter: prior?.destinationCenter,
    cityContexts: prior?.cityContexts,
    activeCityContextId: prior?.activeCityContextId,
    airport: prior?.airport,
    flights: [],
    stays: [],
    activities: [],
    locked: preservePlan ? prior?.locked ?? { activities: [] } : { activities: [] },
    transfer: preservePlan ? prior?.transfer : undefined,
    itinerary: preservePlan ? prior?.itinerary : undefined,
    planRevision: storage === "draft" ? prior?.planRevision : preservePlan ? prior?.planRevision : undefined,
    mindmapCreationId: storage === "creation" && preservePlan ? prior?.mindmapCreationId : undefined,
    confirmedBookings: preservePlan ? prior?.confirmedBookings : undefined,
    providers: {
      flights: { status: a.includeFlights === false ? "skipped" : "searching", source: "Google Flights", checkedAt: a.includeFlights === false ? Date.now() : undefined },
      stays: { status: "searching", source: "Google Hotels" },
      activities: { status: "searching", source: "OpenStreetMap" },
      airport: { status: "searching", source: "OpenStreetMap" },
    },
  };
  const freshBookings = await bookingLookup;
  const matchingBookings = bookingsForTripWindow(freshBookings.bookings, doc.departDate, doc.returnDate);
  if (freshBookings.checkedAt) {
    // A successful Gmail refresh is authoritative for this trip window so a
    // changed/cancelled confirmation cannot linger as a live map reference.
    doc.confirmedBookings = matchingBookings;
    doc.bookingsCheckedAt = freshBookings.checkedAt;
  }
  doc.totals = tripTotals(doc);
  await saveTrip(tripId, doc, false, { storage, sourceMessageId: a.sourceMessageId });
  const workspace = tripWorkspaceRef(storage, tripId);
  await convexMutation("ui:setPanel", { type: "trip", value: JSON.stringify(workspace), title: `trip · ${doc.title}` });
  await convexMutation("chatQueue:postCard", {
    threadId,
    type: "trip",
    value: JSON.stringify(workspace),
    title: `trip · ${doc.title}`,
  }).catch(() => {});

  const patchProvider = async (
    provider: "flights" | "stays" | "activities" | "airport",
    status: TripProviderState["status"],
    source: string,
    items?: unknown,
    error?: string,
  ) => {
    if (storage === "draft") {
      const result = await convexMutation("travelDrafts:patchProvider", {
        id: tripId,
        provider,
        status,
        source,
        ...(items !== undefined ? { itemsJson: JSON.stringify(items) } : {}),
        ...(error !== undefined ? { error: error.slice(0, 300) } : {}),
        ...(a.sourceMessageId ? { sourceMessageId: a.sourceMessageId } : {}),
      });
      // A late scout result must never turn a newly locked permanent plan back
      // into an error state. The lock is the terminal authority boundary.
      if (!result?.ok && !["locked", "expired"].includes(String(result?.reason))) {
        throw new Error(`Trip provider update failed${result?.reason ? `: ${result.reason}` : ""}`);
      }
      return;
    }
    await convexMutation("creations:updateTripProvider", {
      id: tripId,
      provider,
      status,
      source,
      ...(items !== undefined ? { items } : {}),
      ...(error !== undefined ? { error: error.slice(0, 300) } : {}),
    });
  };

  const updateProvider = async (
    provider: "flights" | "stays" | "activities" | "airport",
    source: string,
    task: () => Promise<any>,
    select: (result: any) => any,
  ) => {
    try {
      const result = await task();
      const items = select(result);
      const available = result?.available !== false && (provider !== "airport" || Boolean(items));
      await patchProvider(provider, available ? "ready" : "error", source, items, available ? undefined : String(result?.reason ?? `${source} returned no airport`));
    } catch (error: any) {
      await patchProvider(provider, "error", source, undefined, String(error?.message ?? error)).catch(() => {});
    }
  };

  const searchStaysProgressively = async () => {
    const base = {
      query: `${a.destination} hotels`,
      checkIn: a.departDate,
      checkOut: a.returnDate,
      adults: a.adults,
      maxPricePerNight: perNightCap,
      vacationRentals: a.vacationRentals ?? false,
    };
    try {
      const first = await hubAction("travelActions:searchStays", { ...base, maxPages: 1 });
      if (first?.available === false) {
        await patchProvider("stays", "error", "Google Hotels", undefined, String(first?.reason ?? "No stays returned"));
        return;
      }
      const initial = ((first?.options ?? []).slice(0, 16) as TripStay[]).map((stay) => {
        const scoped = { ...stay, city: a.destination, source: "Google Hotels" };
        return { ...scoped, id: tripStayId(scoped) };
      });
      await patchProvider("stays", "ready", "Google Hotels · first page", initial);
      if (!first?.nextPageToken) return;
      await patchProvider("stays", "searching", "Google Hotels · enriching");
      const more = await hubAction("travelActions:searchStays", {
        ...base,
        maxPages: 2,
        pageToken: first.nextPageToken,
      });
      const merged = [...initial, ...((more?.options ?? []) as TripStay[]).map((stay) => {
        const scoped = { ...stay, city: a.destination, source: "Google Hotels" };
        return { ...scoped, id: tripStayId(scoped) };
      })]
        .filter((stay, index, all) => all.findIndex((candidate) => candidate.name === stay.name) === index)
        .slice(0, 36);
      await patchProvider("stays", "ready", "Google Hotels · 3 pages", merged, more?.available === false ? String(more?.reason ?? "Enrichment stopped") : undefined);
    } catch (error: any) {
      await patchProvider("stays", "error", "Google Hotels", undefined, String(error?.message ?? error)).catch(() => {});
    }
  };

  const work: Promise<void>[] = [
    searchStaysProgressively(),
    updateProvider("activities", "OpenStreetMap", () => placesActivities(a.destination, a.vibe), (result) => result ?? []),
    updateProvider("airport", "OpenStreetMap", () => findAirport(destIata, a.destination), (result) => result),
  ];
  if (a.includeFlights !== false)
    work.push(
      updateProvider(
        "flights",
        "Google Flights",
        () =>
          hubAction("travelActions:searchFlights", {
            origin,
            destination: destIata,
            outboundDate: a.departDate,
            returnDate: a.returnDate,
            adults: a.adults,
          }),
        (result) =>
          ((result?.options ?? []).slice(0, 8) as TripFlight[]).map((flight) => ({ ...flight, roundTrip: Boolean(a.returnDate) })),
      ),
    );
  await Promise.allSettled(work);
  const finalTrip = await getTrip(tripId, { storage, sourceMessageId: a.sourceMessageId });
  if (finalTrip && freshBookings.checkedAt && finalTrip.doc.destinationCenter) {
    const reference = await verifyTripCityBookingReference({
      doc: finalTrip.doc,
      city: finalTrip.doc.destination,
      center: finalTrip.doc.destinationCenter,
      bookings: freshBookings.bookings,
      now: freshBookings.checkedAt,
    });
    const destinationContext = normalizeTripCityContexts(finalTrip.doc, freshBookings.checkedAt)
      .find((context) => sameTripCity(context.city, finalTrip.doc.destination));
    if (destinationContext) {
      setTripCityContextBookingReference(finalTrip.doc, destinationContext.id, reference, freshBookings.checkedAt);
    } else {
      finalTrip.doc.bookingReferences = setTripBookingReference(finalTrip.doc.bookingReferences, reference, finalTrip.doc.destination);
    }
    try {
      await saveTrip(finalTrip.id, finalTrip.doc, false, { storage: finalTrip.storage, sourceMessageId: a.sourceMessageId });
    } catch (error: any) {
      // Locking wins over a late read-only Gmail refresh; never surface it as a
      // failed provider or overwrite the permanent plan after promotion.
      if (!/already been locked/i.test(String(error?.message ?? error))) throw error;
    }
  }
  return finalTrip ?? { id: tripId, doc, storage };
}

export async function latestTrip(): Promise<TripRecord | null> {
  const row: any = await convexQuery("creations:latest", { kind: "trip" });
  if (!row?.data) return null;
  try {
    const doc = JSON.parse(row.data) as TripDoc;
    normalizeTripCityContexts(doc);
    return { id: String(row._id), doc, storage: "creation" };
  } catch {
    return null;
  }
}

