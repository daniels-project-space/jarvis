import "server-only";
import type { ConfirmedBooking } from "../booking-email";

function mergeTripBookings(existing: ConfirmedBooking[] | undefined, incoming: ConfirmedBooking[]): ConfirmedBooking[] {
  const byMarker = new Map((existing ?? []).map((booking) => [booking.marker, booking]));
  for (const booking of incoming) byMarker.set(booking.marker, booking);
  return [...byMarker.values()].sort((left, right) => (left.start ?? Number.MAX_SAFE_INTEGER) - (right.start ?? Number.MAX_SAFE_INTEGER));
}

