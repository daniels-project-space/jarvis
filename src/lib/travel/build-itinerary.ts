import "server-only";
import { openStreetMapDirectionsUrl, routeOpenStreetMapItinerary } from "../openstreetmap";
import { normalizeTripItinerary, routeNeedsRefresh, sortTripItineraryItems, type TripDayRoute, type TripItineraryDay, type TripItineraryItem, type TripTravelMode } from "../trip-itinerary";
import type { TripBookingReference, TripDoc } from "./hub-action";
import { activeTripCityContext, normalizeTripCityContexts } from "./normalize-trip-city-contexts";
import { tripActivityId } from "./get-trip";
import { addDays, dayLabel, hhmm } from "./save-trip-itinerary";
import { activityForItem, bookingDate, bookingTime, defaultActivityItems, itemCoordinates } from "./discover-trip-places";
import { currentTripBookingReference } from "./compact-travel-key";

/**
 * Builds a durable, backward-compatible skeleton. Existing owner-edited or
 * locked days are retained, while unplanned days get clearly marked suggested
 * slots. Route data is never faked here: edits mark it stale until refreshed.
 */
export function buildItinerary(doc: TripDoc): TripItineraryDay[] {
  const existing = new Map(normalizeTripItinerary(doc.itinerary).map((day) => [day.date, day]));
  const activeCity = activeTripCityContext(doc);
  const f = doc.locked.flight;
  const returnFlight = doc.locked.returnFlight;
  const stay = doc.locked.stay;
  const cityActivities = activeCity
    ? doc.activities.filter((activity) => activity.cityContextId === activeCity.id)
    : doc.activities;
  const picked = cityActivities.filter((activity) => doc.locked.activities.includes(tripActivityId(activity)) || doc.locked.activities.includes(activity.name));
  const pool = picked.length ? picked : cityActivities.slice(0, 8);
  const nights = Math.max(1, Math.round((Date.parse(doc.returnDate) - Date.parse(doc.departDate)) / 86_400_000));
  const days: TripItineraryDay[] = [];
  let activityOffset = 0;

  for (let index = 0; index <= nights; index++) {
    const date = addDays(doc.departDate, index);
    const prior = existing.get(date);
    const hasOwnerItems = Boolean(prior?.status === "locked" || prior?.items.some((item) => item.source === "owner" || item.locked));
    const items = prior?.items.map((item) => ({ ...item, date })) ?? [];

    for (const booking of doc.confirmedBookings ?? []) {
      if (bookingDate(booking) !== date) continue;
      const id = `gmail:${booking.marker}`.slice(0, 180);
      if (items.some((item) => item.id === id)) continue;
      items.push({
        id,
        date,
        time: bookingTime(booking),
        title: booking.title,
        kind: booking.kind === "stay" ? "hotel" : booking.kind === "activity" ? "activity" : "booking",
        link: booking.sourceUrl,
        note: `Confirmed${booking.confirmationCode ? ` · ref ${booking.confirmationCode}` : ""}`,
        source: "gmail",
        locked: true,
      });
    }

    if (!hasOwnerItems) {
      if (index === 0) {
        if (f && !items.some((item) => item.id === "flight-out")) {
          items.push({
            id: "flight-out",
            date,
            time: hhmm(f.departTime) || undefined,
            title: `Flight ${doc.origin} → ${doc.destIata} (${f.airline ?? "flight"})`,
            kind: "flight",
            link: f.bookLink,
            note: f.arriveTime ? `lands ${hhmm(f.arriveTime)}` : undefined,
            source: "generated",
            locked: true,
          });
        }
        if (doc.transfer && stay) {
          const transfer = items.find((item) => item.id === "arrival-transfer");
          if (transfer) {
            // Transfers are calculated from the one locked hotel, so retain
            // that hotel's city identity when a saved itinerary is rebuilt.
            // Without it the multi-city timeline correctly rejects the tile
            // as ambiguous and hides the real transfer timing everywhere.
            if (!transfer.cityContextId) transfer.cityContextId = stay.cityContextId;
          } else {
            items.push({
              id: "arrival-transfer",
              date,
              title: `Transfer to ${stay.name}`,
              kind: "transfer",
              cityContextId: stay.cityContextId,
              note: `${doc.transfer.durationText} · ${doc.transfer.distanceText}`,
              source: "generated",
            });
          }
        }
        if (stay && !items.some((item) => item.id === "check-in")) {
          items.push({
            id: "check-in",
            date,
            time: "15:00",
            title: `Check in — ${stay.name}`,
            kind: "hotel",
            cityContextId: stay.cityContextId,
            lat: stay.lat,
            lng: stay.lng,
            link: stay.link,
            source: "generated",
            locked: true,
          });
        }
      } else if (index === nights) {
        if (stay && !items.some((item) => item.id === "check-out")) {
          items.push({
            id: "check-out",
            date,
            time: "11:00",
            title: `Check out — ${stay.name}`,
            kind: "hotel",
            cityContextId: stay.cityContextId,
            lat: stay.lat,
            lng: stay.lng,
            source: "generated",
            locked: true,
          });
        }
        if (doc.transfer) {
          const transfer = items.find((item) => item.id === "departure-transfer");
          if (transfer) {
            if (!transfer.cityContextId && stay?.cityContextId) transfer.cityContextId = stay.cityContextId;
          } else {
            items.push({
              id: "departure-transfer",
              date,
              title: `Transfer to ${doc.airport?.name ?? doc.destIata}`,
              kind: "transfer",
              cityContextId: stay?.cityContextId,
              note: `${doc.transfer.durationText} · ${doc.transfer.distanceText}`,
              source: "generated",
            });
          }
        }
        if (returnFlight && !items.some((item) => item.id === "flight-home")) {
          items.push({
            id: "flight-home",
            date,
            time: hhmm(returnFlight.departTime) || undefined,
            title: `Flight ${doc.destIata} → ${doc.origin} (${returnFlight.airline ?? "flight"})`,
            kind: "flight",
            link: returnFlight.bookLink,
            note: returnFlight.arriveTime ? `lands ${hhmm(returnFlight.arriveTime)}` : undefined,
            source: "generated",
            locked: true,
          });
        }
      } else if (!items.some((item) => item.kind === "activity")) {
        const additions = defaultActivityItems(doc, date, pool, activityOffset);
        activityOffset += additions.length;
        items.push(...additions);
      }
    }

    const next: TripItineraryDay = {
      date,
      label: dayLabel(date),
      status: prior?.status === "locked" ? "locked" : "draft",
      items: sortTripItineraryItems(items),
      route: prior?.route,
    };
    days.push(prior?.route?.status === "ready" && !hasOwnerItems ? routeNeedsRefresh(next) : next);
  }
  return days;
}

function bookingOverlapsTripDay(reference: TripBookingReference, date: string): boolean {
  const dayStart = Date.parse(`${date}T00:00:00Z`);
  const dayEnd = dayStart + 86_400_000 - 1;
  return Number.isFinite(dayStart) && Number(reference.start) <= dayEnd && Number(reference.end ?? reference.start) >= dayStart;
}

function itemCityContextId(doc: TripDoc, item: TripItineraryItem): string | undefined {
  if (item.cityContextId) return item.cityContextId;
  const activity = activityForItem(doc, item);
  if (activity?.cityContextId) return activity.cityContextId;
  if (item.kind === "hotel") return doc.locked.stay?.cityContextId;
  return undefined;
}

export function routeItemsForDay(doc: TripDoc, day: TripItineraryDay): Array<{ item: TripItineraryItem; lat: number; lng: number }> {
  const contexts = normalizeTripCityContexts(doc);
  const stops = day.items.flatMap((item) => {
    const point = itemCoordinates(doc, item);
    return point ? [{ item, ...point }] : [];
  });
  const firstContextId = day.items.map((item) => itemCityContextId(doc, item)).find(Boolean);
  const cityContext = contexts.find((context) => context.id === firstContextId)
    ?? (firstContextId ? undefined : activeTripCityContext(doc));
  const hasCityHotel = stops.some((stop) => stop.item.kind === "hotel"
    && (!cityContext || itemCityContextId(doc, stop.item) === cityContext.id));
  const currentBooking = cityContext ? currentTripBookingReference(cityContext.bookingReference, Date.now()) : undefined;
  const bookingReference = currentBooking && bookingOverlapsTripDay(currentBooking, day.date)
    ? currentBooking
    : undefined;
  // A Gmail booking is an independently geocoded, time-valid base for this
  // city. It is deliberately scoped to its own context, so an old Barcelona
  // hotel cannot become the origin of a Seville walking route.
  if (stops.length && bookingReference && !hasCityHotel) {
    stops.unshift({
      item: {
        id: `booking:${cityContext!.id}:${day.date}`.slice(0, 180),
        cityContextId: cityContext!.id,
        date: day.date,
        title: bookingReference.bookingName ?? bookingReference.title,
        kind: "hotel",
        lat: bookingReference.lat,
        lng: bookingReference.lng,
        note: "Gmail booking reference · independently geocoded",
        source: "gmail",
        locked: true,
      },
      lat: bookingReference.lat,
      lng: bookingReference.lng,
    });
    return stops;
  }
  // On a free day the selected city's locked hotel is an implicit first stop:
  // it gives the map a real first-mile leg without inventing a visible tile.
  if (
    stops.length &&
    !hasCityHotel &&
    Number.isFinite(doc.locked.stay?.lat) &&
    Number.isFinite(doc.locked.stay?.lng) &&
    (!cityContext || doc.locked.stay?.cityContextId === cityContext.id)
  ) {
    stops.unshift({
      item: {
        id: `stay:${day.date}`,
        cityContextId: doc.locked.stay?.cityContextId,
        date: day.date,
        title: doc.locked.stay?.name ?? "Booked stay",
        kind: "hotel",
        lat: Number(doc.locked.stay?.lat),
        lng: Number(doc.locked.stay?.lng),
        source: "generated",
      },
      lat: Number(doc.locked.stay?.lat),
      lng: Number(doc.locked.stay?.lng),
    });
  }
  return stops;
}

/** Gets honest OSRM geometry for one ordered day, or records it as unavailable. */
export async function refreshTripDayRoute(doc: TripDoc, day: TripItineraryDay, mode: TripTravelMode): Promise<TripItineraryDay> {
  const stops = routeItemsForDay(doc, day);
  if (stops.length < 2 || mode === "transit") {
    return { ...day, route: { mode, status: "unavailable", calculatedAt: Date.now() } };
  }
  const route = await routeOpenStreetMapItinerary({ points: stops.map(({ lat, lng }) => ({ lat, lng })), mode });
  if (!route) return { ...day, route: { mode, status: "unavailable", calculatedAt: Date.now() } };
  const legs = route.legs.map((leg, index) => ({
    fromItemId: stops[index].item.id,
    toItemId: stops[index + 1].item.id,
    durationSeconds: leg.durationSeconds,
    distanceMeters: leg.distanceMeters,
  }));
  const directionsUrl = openStreetMapDirectionsUrl({
    origin: { lat: stops[0].lat, lng: stops[0].lng },
    destination: { lat: stops[stops.length - 1].lat, lng: stops[stops.length - 1].lng },
    waypoints: stops.slice(1, -1).map(({ lat, lng }) => ({ lat, lng })),
    mode,
  });
  const dayRoute: TripDayRoute = {
    mode,
    status: "ready",
    coordinates: route.coordinates,
    durationSeconds: route.durationSeconds,
    distanceMeters: route.distanceMeters,
    legs,
    attribution: route.attribution,
    directionsUrl,
    calculatedAt: Date.now(),
  };
  return { ...day, route: dayRoute };
}

