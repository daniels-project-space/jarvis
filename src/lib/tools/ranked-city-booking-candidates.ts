import "server-only";
import type { ConfirmedBooking } from "../booking-email";
import type { TravelMapPoint } from "../travel-map";
import { openStreetMapDistanceKm } from "../openstreetmap";
import { searchTravelPlaces } from "./show-results-panel";
import type { CityBookingState } from "./show-results-panel";
import { CITY_BOOKING_MAX_DISTANCE_KM, CITY_BOOKING_SEARCH_RADIUS_METRES, MAX_CITY_BOOKING_CANDIDATES, cityBookingState } from "./visual-scene-tool";
import type { LocalTravelBooking } from "./visual-scene-tool";

function rankedCityBookingCandidates(
  bookings: ConfirmedBooking[],
  location: string | undefined,
  now: number,
): Array<{ booking: ConfirmedBooking; state: CityBookingState; index: number }> {
  const needle = String(location ?? "").trim().toLocaleLowerCase();
  return bookings
    .map((booking, index) => ({ booking, state: cityBookingState(booking, now), index }))
    .filter((candidate): candidate is { booking: ConfirmedBooking; state: CityBookingState; index: number } =>
      candidate.booking.kind === "stay" && Boolean(candidate.booking.location) && Boolean(candidate.state),
    )
    .sort((left, right) => {
      const leftText = needle && `${left.booking.bookingName ?? ""} ${left.booking.location ?? ""}`.toLocaleLowerCase().includes(needle) ? 1 : 0;
      const rightText = needle && `${right.booking.bookingName ?? ""} ${right.booking.location ?? ""}`.toLocaleLowerCase().includes(needle) ? 1 : 0;
      if (leftText !== rightText) return rightText - leftText;
      const leftActive = left.state === "active" ? 1 : 0;
      const rightActive = right.state === "active" ? 1 : 0;
      if (leftActive !== rightActive) return rightActive - leftActive;
      const startOrder = Number(left.booking.start) - Number(right.booking.start);
      return startOrder || left.index - right.index;
    })
    .slice(0, MAX_CITY_BOOKING_CANDIDATES);
}

/**
 * Finds a time-valid stay actually inside the mapped city. A textual city
 * match is only a ranking hint: place aliases and street-only confirmations
 * are resolved against the city bounds before any booking details are shown.
 */
export async function findLocalTravelBooking(
  bookings: ConfirmedBooking[],
  center: TravelMapPoint,
  location: string | undefined,
  now: number,
): Promise<LocalTravelBooking | undefined> {
  for (const candidate of rankedCityBookingCandidates(bookings, location, now)) {
    const lookup = await searchTravelPlaces(candidate.booking.location!, {
      center,
      radiusMetres: CITY_BOOKING_SEARCH_RADIUS_METRES,
      maxResults: 1,
    }).catch(() => undefined);
    const place = lookup?.places[0];
    if (!place || openStreetMapDistanceKm(center, place) > CITY_BOOKING_MAX_DISTANCE_KM) continue;
    return { booking: candidate.booking, place, state: candidate.state };
  }
  return undefined;
}

export function currentAddressBearingStay(bookings: ConfirmedBooking[], now = Date.now()): ConfirmedBooking | undefined {
  // Booking timestamps are already normalized through the confirmation's stated
  // timezone in booking-email.ts. Do not guess from a future or expired stay.
  return [...bookings]
    .filter((booking) => booking.kind === "stay" && Boolean(booking.location))
    .filter((booking) => {
      const start = Number(booking.start);
      const end = Number(booking.end ?? booking.start);
      return Number.isFinite(start) && Number.isFinite(end) && end >= start && start <= now && now <= end;
    })
    .sort((left, right) => Number(right.start) - Number(left.start))[0];
}

