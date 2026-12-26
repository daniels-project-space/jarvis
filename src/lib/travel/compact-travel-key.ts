import "server-only";
import type { TripBookingReference } from "./hub-action";
import { TRIP_BOOKING_REFERENCE_MAX_AGE_MS } from "./get-trip";

export const compactTravelKey = (value: string) =>
  value.toLocaleLowerCase("en-GB").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72) || "place";

export function validTripCenter(value: unknown): value is { lat: number; lng: number } {
  const point = value as { lat?: unknown; lng?: unknown } | null;
  return Boolean(point)
    && Number.isFinite(point?.lat)
    && Number.isFinite(point?.lng)
    && Math.abs(Number(point?.lat)) <= 90
    && Math.abs(Number(point?.lng)) <= 180;
}

export function currentTripBookingReference(reference: TripBookingReference | undefined, now: number): TripBookingReference | undefined {
  if (!reference) return undefined;
  const start = Number(reference.start);
  const end = Number(reference.end ?? reference.start);
  const verifiedAt = Number(reference.verifiedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < now || !Number.isFinite(verifiedAt)) return undefined;
  if (verifiedAt > now || now - verifiedAt > TRIP_BOOKING_REFERENCE_MAX_AGE_MS) return undefined;
  return reference;
}

