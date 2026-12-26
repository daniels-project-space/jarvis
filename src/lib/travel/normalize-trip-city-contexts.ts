import "server-only";
import { lookupGmailBookingsReadOnly } from "../booking-email";
import { searchOpenStreetMapPlaces } from "../openstreetmap";
import { bookingsForTripWindow } from "./hub-action";
import type { TripBookingReference, TripCityContext, TripDoc } from "./hub-action";
import { compactTravelKey, currentTripBookingReference, validTripCenter } from "./compact-travel-key";
import { TRIP_CITY_CONTEXT_LIMIT, sameTripCity, tripCityContextId, verifyTripCityBookingReference } from "./get-trip";

/**
 * Makes legacy trip JSON city-aware on read and before each normal save. The
 * original global candidate arrays remain intact for backwards compatibility;
 * this is only the durable identity/selection layer that prevents unrelated
 * towns from being averaged into one meaningless map base.
 */
export function normalizeTripCityContexts(doc: TripDoc, now = Date.now()): TripCityContext[] {
  const known = new Map<string, TripCityContext>();
  const add = (cityValue: unknown, centerValue: unknown, source: TripCityContext["source"], preferredId?: unknown) => {
    const city = String(cityValue ?? "").trim().slice(0, 120);
    if (!city || !validTripCenter(centerValue)) return undefined;
    const center = { lat: Number(centerValue.lat), lng: Number(centerValue.lng) };
    const id = typeof preferredId === "string" && preferredId.trim()
      ? preferredId.trim().slice(0, 180)
      : tripCityContextId(city, center);
    const existing = known.get(id);
    const raw = (doc.cityContexts ?? []).find((entry) => entry?.id === id);
    const createdAt = Number.isFinite(Number(raw?.createdAt)) ? Number(raw?.createdAt) : now;
    const updatedAt = Number.isFinite(Number(raw?.updatedAt)) ? Number(raw?.updatedAt) : createdAt;
    const context: TripCityContext = {
      id,
      city,
      center,
      source: raw?.source === "destination" || raw?.source === "explore" ? raw.source : source,
      createdAt: existing?.createdAt ?? createdAt,
      updatedAt: Math.max(existing?.updatedAt ?? 0, updatedAt),
      ...(currentTripBookingReference(raw?.bookingReference, now) ? { bookingReference: raw!.bookingReference } : {}),
      ...(Number.isFinite(Number(raw?.bookingCheckedAt)) ? { bookingCheckedAt: Number(raw?.bookingCheckedAt) } : {}),
    };
    known.set(id, existing ? {
      ...existing,
      ...context,
      createdAt: existing.createdAt,
      updatedAt: Math.max(existing.updatedAt, context.updatedAt),
      ...(existing.bookingReference && !context.bookingReference ? { bookingReference: existing.bookingReference } : {}),
    } : context);
    return known.get(id)!;
  };

  for (const entry of doc.cityContexts ?? []) {
    add(entry?.city, entry?.center, entry?.source === "destination" ? "destination" : "explore", entry?.id);
  }
  // A verified booking is enough to restore a legacy city context even when an
  // old draft predates `destinationCenter`. Never use the globe's fallback
  // point for that purpose: an un-geocoded city must not quietly become
  // Barcelona (the historical default globe position).
  for (const reference of doc.bookingReferences ?? []) {
    add(reference.city, { lat: reference.lat, lng: reference.lng }, "explore", reference.cityContextId);
  }
  const legacyCenter = validTripCenter(doc.destinationCenter)
    ? doc.destinationCenter
    : (!doc.discoveries?.length && validTripCenter(doc.center) ? doc.center : undefined);
  const destinationContext = add(doc.destination, legacyCenter, "destination");
  for (const discovery of doc.discoveries ?? []) {
    const context = add(discovery.city, discovery.center, "explore", discovery.cityContextId);
    if (!context) continue;
    discovery.cityContextId = context.id;
    for (const item of discovery.items ?? []) {
      if (!item.cityContextId) item.cityContextId = context.id;
    }
  }

  const contexts = [...known.values()]
    .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  const activeId = typeof doc.activeCityContextId === "string" ? doc.activeCityContextId : undefined;
  const keepIds = new Set<string>([
    ...(destinationContext ? [destinationContext.id] : []),
    ...(activeId && known.has(activeId) ? [activeId] : []),
  ]);
  const retained = contexts.filter((context) => keepIds.has(context.id));
  for (const context of contexts) {
    if (retained.length >= TRIP_CITY_CONTEXT_LIMIT) break;
    if (!retained.some((entry) => entry.id === context.id)) retained.push(context);
  }
  const retainedIds = new Set(retained.map((context) => context.id));

  for (const stay of doc.stays ?? []) {
    if (stay.cityContextId && retainedIds.has(stay.cityContextId)) continue;
    const match = retained.find((context) => sameTripCity(context.city, stay.city ?? doc.destination));
    if (match) stay.cityContextId = match.id;
  }
  if (doc.locked.stay && (!doc.locked.stay.cityContextId || !retainedIds.has(doc.locked.stay.cityContextId))) {
    const match = retained.find((context) => sameTripCity(context.city, doc.locked.stay?.city ?? doc.destination));
    if (match) doc.locked.stay.cityContextId = match.id;
  }
  for (const activity of doc.activities ?? []) {
    if (activity.cityContextId && retainedIds.has(activity.cityContextId)) continue;
    const match = retained.find((context) => sameTripCity(context.city, activity.city ?? doc.destination));
    if (match) activity.cityContextId = match.id;
  }
  const scopedContexts = new Map(retained.map((context) => [context.id, context]));
  for (const reference of doc.bookingReferences ?? []) {
    let match = reference.cityContextId && retainedIds.has(reference.cityContextId)
      ? scopedContexts.get(reference.cityContextId)
      : undefined;
    if (!match) match = retained.find((context) => sameTripCity(context.city, reference.city));
    if (!match) continue;
    reference.cityContextId = match.id;
    const live = currentTripBookingReference(reference, now);
    if (!live) continue;
    const current = currentTripBookingReference(match.bookingReference, now);
    if (!current || live.verifiedAt >= current.verifiedAt) {
      const projected = { ...live, cityContextId: match.id };
      const next = {
        ...match,
        bookingReference: projected,
        bookingCheckedAt: Math.max(Number(match.bookingCheckedAt) || 0, projected.verifiedAt),
      };
      scopedContexts.set(match.id, next);
      const index = retained.findIndex((context) => context.id === match.id);
      if (index >= 0) retained[index] = next;
    }
  }

  doc.cityContexts = retained;
  if (!doc.activeCityContextId || !retainedIds.has(doc.activeCityContextId)) {
    doc.activeCityContextId = destinationContext && retainedIds.has(destinationContext.id)
      ? destinationContext.id
      : retained[0]?.id;
  }
  return retained;
}

export function activeTripCityContext(doc: TripDoc, now = Date.now()): TripCityContext | undefined {
  const contexts = normalizeTripCityContexts(doc, now);
  return contexts.find((context) => context.id === doc.activeCityContextId) ?? contexts[0];
}

export function setTripBookingReference(
  existing: TripBookingReference[] | undefined,
  reference: TripBookingReference | undefined,
  city: string,
  cityContextId?: string,
): TripBookingReference[] | undefined {
  const cityKey = compactTravelKey(city);
  const retained = (existing ?? []).filter((entry) => cityContextId
    ? entry.cityContextId !== cityContextId
    : compactTravelKey(entry.city) !== cityKey);
  const scoped = reference
    ? { ...reference, ...(cityContextId ? { cityContextId } : {}) }
    : undefined;
  return scoped ? [...retained, scoped].slice(-8) : retained.length ? retained.slice(-8) : undefined;
}

/** Selects an already-known city base. Call the refresh helper separately for Gmail freshness. */
export function selectTripCityContext(doc: TripDoc, cityContextId: string, now = Date.now()): TripCityContext {
  const context = normalizeTripCityContexts(doc, now).find((entry) => entry.id === cityContextId);
  if (!context) throw new Error("Choose one of this trip's saved cities before changing the map base.");
  doc.activeCityContextId = context.id;
  return context;
}

export function setTripCityContextBookingReference(
  doc: TripDoc,
  cityContextId: string,
  reference: TripBookingReference | undefined,
  checkedAt = Date.now(),
): TripCityContext {
  const context = normalizeTripCityContexts(doc, checkedAt).find((entry) => entry.id === cityContextId);
  if (!context) throw new Error("Choose one of this trip's saved cities before updating its booking reference.");
  const scoped = reference ? { ...reference, cityContextId: context.id } : undefined;
  doc.cityContexts = (doc.cityContexts ?? []).map((entry) => entry.id === context.id ? {
    ...entry,
    updatedAt: checkedAt,
    bookingCheckedAt: checkedAt,
    ...(scoped ? { bookingReference: scoped } : { bookingReference: undefined }),
  } : entry);
  doc.bookingReferences = setTripBookingReference(doc.bookingReferences, scoped, context.city, context.id);
  return (doc.cityContexts ?? []).find((entry) => entry.id === context.id) ?? context;
}

/**
 * Revalidates one selected city against Gmail. A provider failure deliberately
 * retains the last verified reference rather than fabricating a newer check.
 */
export async function refreshTripCityContextBookings(args: {
  doc: TripDoc;
  cityContextId: string;
  now?: number;
}): Promise<{ context: TripCityContext; bookingReference?: TripBookingReference; refreshed: boolean }> {
  const now = args.now ?? Date.now();
  const context = selectTripCityContext(args.doc, args.cityContextId, now);
  const bookings = await lookupGmailBookingsReadOnly({ days: 730, maxResults: 24 }).catch(() => undefined);
  if (!bookings) {
    return {
      context,
      bookingReference: currentTripBookingReference(context.bookingReference, now),
      refreshed: false,
    };
  }
  const relevant = bookingsForTripWindow(bookings, args.doc.departDate, args.doc.returnDate);
  args.doc.confirmedBookings = relevant;
  args.doc.bookingsCheckedAt = now;
  const reference = await verifyTripCityBookingReference({
    doc: args.doc,
    city: context.city,
    center: context.center,
    bookings: relevant,
    now,
  });
  const updated = setTripCityContextBookingReference(args.doc, context.id, reference, now);
  return { context: updated, bookingReference: reference, refreshed: true };
}

/** Upserts a map-valid city base, selects it, and performs one read-only Gmail refresh. */
export async function activateTripCityContext(args: {
  doc: TripDoc;
  city: string;
  source: TripCityContext["source"];
  center?: { lat: number; lng: number };
  now?: number;
}): Promise<{ context: TripCityContext; bookingReference?: TripBookingReference; refreshed: boolean }> {
  const city = args.city.trim().slice(0, 120);
  if (!city) throw new Error("Name the city or town to set as the travel map base.");
  let center = args.center;
  if (!validTripCenter(center)) {
    const match = (await searchOpenStreetMapPlaces(city, { maxResults: 1 }))[0];
    if (!match) throw new Error(`I couldn't locate ${city} on the map.`);
    center = { lat: match.lat, lng: match.lng };
  }
  const now = args.now ?? Date.now();
  const id = tripCityContextId(city, center);
  const contexts = normalizeTripCityContexts(args.doc, now);
  const prior = contexts.find((entry) => entry.id === id);
  const next: TripCityContext = {
    id,
    city,
    center,
    source: prior?.source === "destination" ? "destination" : args.source,
    createdAt: prior?.createdAt ?? now,
    updatedAt: now,
    ...(prior?.bookingReference ? { bookingReference: prior.bookingReference } : {}),
    ...(prior?.bookingCheckedAt ? { bookingCheckedAt: prior.bookingCheckedAt } : {}),
  };
  args.doc.cityContexts = [...contexts.filter((entry) => entry.id !== id), next];
  args.doc.activeCityContextId = id;
  return await refreshTripCityContextBookings({ doc: args.doc, cityContextId: id, now });
}

