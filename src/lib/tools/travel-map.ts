import "server-only";
import { convexQuery } from "../context";
import { lookupGmailBookingsReadOnly, type ConfirmedBooking } from "../booking-email";
import { normalizeTravelMapRequest, orderTravelMapPoints, placeSearchTextQuery, type TravelMapPoint } from "../travel-map";
import { enrichOpenStreetMapPlacesWithWikimedia, openStreetMapDistanceKm, openStreetMapDirectionsUrl, routeOpenStreetMapItinerary } from "../openstreetmap";
import { deviceLocationFreshness, freshCurrentLocation, freshDeviceLocation } from "../live-location";
import { searchTravelPlaces, showWidget } from "./show-results-panel";
import type { TravelProvider } from "./show-results-panel";
import { currentAddressBearingStay, findLocalTravelBooking } from "./ranked-city-booking-candidates";

export async function travelMap(args: any): Promise<string> {
  const request = normalizeTravelMapRequest(args ?? {});
  try {
    const now = Date.now();
    const bookingsPromise: Promise<{ bookings: ConfirmedBooking[]; unavailable: boolean }> = request.includeBookings
      // Search confirmation mail broadly, then validate the selected stay
      // against the mapped city. Exact Gmail text such as "Sevilla" misses
      // legitimate confirmations that use "Seville" or only a street address.
      ? lookupGmailBookingsReadOnly({ days: 730, maxResults: 24 })
        .then((bookings) => ({ bookings, unavailable: false }))
        .catch(() => ({ bookings: [] as ConfirmedBooking[], unavailable: true }))
      : Promise.resolve({ bookings: [] as ConfirmedBooking[], unavailable: false });
    let center: (TravelMapPoint & {
      label: string;
      detail?: string;
      source: "saved_location" | "current_state" | "gmail_current_stay" | TravelProvider;
      capturedAt?: number;
    }) | null = null;
    let bookingLookup: { bookings: ConfirmedBooking[]; unavailable: boolean } | undefined;
    let currentStay: ConfirmedBooking | undefined;
    if (request.location) {
      const locationLookup = await searchTravelPlaces(request.location, { maxResults: 1 });
      const locationMatch = locationLookup.places[0];
      if (!locationMatch) return `I couldn't locate ${request.location} on the map.`;
      center = {
        lat: locationMatch.lat,
        lng: locationMatch.lng,
        label: request.location,
        detail: locationMatch.address || locationMatch.name,
        source: locationLookup.provider,
      };
    } else {
      const [currentState, saved] = await Promise.all([
        convexQuery("currentState:getActive", { key: "profile.current_location" }).catch(() => null) as Promise<{ value?: string; observedAt?: number } | null>,
        convexQuery("ui:getLocation", {}).catch(() => null) as Promise<any>,
      ]);
      const currentPlace = freshCurrentLocation(currentState, now);
      const liveDeviceLocation = freshDeviceLocation(saved, now);
      // A direct conversational correction may intentionally supersede a GPS
      // point, but a later live device update wins as Daniel moves around.
      const useCurrentPlace = currentPlace && (!liveDeviceLocation || currentPlace.observedAt >= liveDeviceLocation.updatedAt)
        ? currentPlace
        : undefined;
      if (useCurrentPlace) {
        const locationMatch = (await searchTravelPlaces(useCurrentPlace.value, { maxResults: 1 })).places[0];
        if (locationMatch) {
          center = {
            lat: locationMatch.lat,
            lng: locationMatch.lng,
            label: useCurrentPlace.value,
            detail: locationMatch.address || locationMatch.name,
            source: "current_state",
            capturedAt: useCurrentPlace.observedAt,
          };
        }
      }
      if (!center && liveDeviceLocation) {
        center = {
          lat: liveDeviceLocation.lat,
          lng: liveDeviceLocation.lng,
          label: liveDeviceLocation.label ?? "Live device location",
          source: "saved_location",
          capturedAt: liveDeviceLocation.updatedAt,
        };
      }
      // Only an active, address-bearing confirmed stay may establish location.
      // This is a fallback after explicit profile/browser location, never a
      // guess from an upcoming or finished reservation.
      if (!center && request.includeBookings) {
        bookingLookup = await bookingsPromise;
        currentStay = currentAddressBearingStay(bookingLookup.bookings, now);
        if (currentStay?.location) {
          const stayLookup = await searchTravelPlaces(currentStay.location, { maxResults: 1 }).catch(() => undefined);
          const stay = stayLookup?.places[0];
          if (stay) {
            center = {
              lat: stay.lat,
              lng: stay.lng,
              label: currentStay.bookingName ?? stay.name,
              detail: currentStay.location,
              source: "gmail_current_stay",
            };
          } else {
            currentStay = undefined;
          }
        }
      }
      if (!center) return "I don't have a usable current location yet — share a city/address or enable location once in options.";
    }
    if (!center) return "I don't have a usable map location yet.";

    bookingLookup ??= await bookingsPromise;
    const localBooking = currentStay
      ? {
        booking: currentStay,
        place: { ...center, name: center.label, address: center.detail ?? center.label, dist: 0, mapsUri: "", provider: "openstreetmap" as const },
        state: "active" as const,
      }
      : await findLocalTravelBooking(bookingLookup.bookings, center, request.location ?? center.label, now);
    const placeQuery = currentStay?.location
      ? placeSearchTextQuery({ ...request, location: currentStay.location })
      : placeSearchTextQuery(request);
    // Do not parallelise public Nominatim requests: the shared adapter keeps
    // owner-scale usage within its rate limit.
    const foundLookup = await searchTravelPlaces(placeQuery, { center, radiusMetres: 14_000, maxResults: 10 });
    const found = await enrichOpenStreetMapPlacesWithWikimedia(foundLookup.places);
    if (!found.length) return `I couldn't find places matching “${placeQuery}”.`;

    const booking = localBooking?.booking;
    const bookingGeocode = localBooking?.place;
    const bookingState = localBooking?.state;
    const bookingStatus = !request.includeBookings
      ? "not_requested"
      : currentStay
        ? "current_stay"
      : booking
        ? "matched"
        : bookingLookup.unavailable
          ? "unavailable"
          : bookingLookup.bookings.length
            ? "no_local_match"
            : "not_found";

    const basePoint = bookingGeocode ? { lat: bookingGeocode.lat, lng: bookingGeocode.lng } : center;
    const selected = found
      .map((place) => ({ ...place, dist: Math.round(openStreetMapDistanceKm(basePoint, place) * 10) / 10 }))
      .sort((left, right) => (left.dist ?? 99) - (right.dist ?? 99))
      .slice(0, request.route ? 8 : 10);
    const places = request.route ? orderTravelMapPoints(basePoint, selected) : selected;
    const routePoints = [basePoint, ...places];
    const calculatedRoute = request.route && places.length
      ? await routeOpenStreetMapItinerary({ points: routePoints, mode: request.travelMode })
      : undefined;
    const routeUrl = request.route && places.length
      ? openStreetMapDirectionsUrl({
        origin: basePoint,
        waypoints: places.slice(0, -1),
        destination: places.at(-1)!,
        mode: request.travelMode,
      })
      : undefined;
    const route = request.route ? calculatedRoute ? {
      label: `Suggested ${request.travelMode} route · street geometry`,
      note: "Timed route follows public OpenStreetMap road/path data through the numbered stops in order.",
      mode: request.travelMode,
      coordinates: calculatedRoute.coordinates,
      directionsUrl: routeUrl,
      order: places.map((place) => place.name),
      distanceMeters: calculatedRoute.distanceMeters,
      durationSeconds: calculatedRoute.durationSeconds,
      legs: calculatedRoute.legs.map((leg, index) => ({ ...leg, to: places[index]!.name })),
      attribution: calculatedRoute.attribution,
    } : {
      label: request.travelMode === "transit"
        ? "Public-transit timing unavailable"
        : `Suggested ${request.travelMode} route unavailable`,
      note: request.travelMode === "transit"
        ? "This free router has no live public-transit profile, so Jarvis will not substitute walking or driving timing. Place markers and individual directions remain available."
        : "No verified street geometry or timing was returned. Jarvis is showing markers only, not a straight-line estimate.",
      mode: request.travelMode,
      directionsUrl: routeUrl,
      order: places.map((place) => place.name),
    } : undefined;
    const base = booking ? {
      label: booking.bookingName ?? booking.provider,
      address: booking.location,
      source: currentStay ? "Read-only Gmail current stay" : "Read-only Gmail booking",
      lat: bookingGeocode?.lat,
      lng: bookingGeocode?.lng,
      stayStatus: bookingState,
      start: booking.start,
      end: booking.end,
      timeZone: booking.timeZone,
      checkedAt: now,
    } : undefined;
    const locationLabel = request.location ?? center.label;
    await showWidget({
      kind: "places",
      activeTool: "travel_map",
      query: request.query,
      preferences: request.preferences,
      locationLabel,
      center,
      base,
      booking: {
        requested: request.includeBookings,
        status: bookingStatus,
        message: bookingStatus === "current_stay"
          ? "Confirmed active Gmail stay set the map centre and route base."
          : bookingStatus === "matched"
          ? `Confirmed ${bookingState === "active" ? "active" : "upcoming"} Gmail stay verified in this city.`
          : bookingStatus === "unavailable"
            ? "Gmail booking lookup is currently unavailable; the route starts from the map centre."
            : bookingStatus === "no_local_match"
              ? "Confirmed stays were found, but none could be verified near this map; the route starts from the map centre."
            : bookingStatus === "not_found"
                ? "No time-valid Gmail stay was found in this city; the route starts from the map centre."
                : undefined,
        stayStatus: bookingState,
        start: booking?.start,
        end: booking?.end,
        timeZone: booking?.timeZone,
        checkedAt: now,
      },
      route,
      provider: foundLookup.provider,
      items: places,
    }, `map · ${locationLabel.slice(0, 32)}`);
    const bookingResult = base
      ? currentStay
        ? `${base.label} is the confirmed active Gmail stay and set this map's centre and read-only booking base.`
        : `${base.label} is the confirmed ${bookingState} Gmail stay in ${locationLabel} and is shown as the read-only booked-location reference.`
      : request.includeBookings
        ? `${bookingStatus === "unavailable" ? "Gmail booking lookup was unavailable" : "No confirmed Gmail stay near this map was verified"}; the route starts from the map centre. Do not claim or imply that a booking address was used.`
        : "No booking base was requested.";
    const timingResult = calculatedRoute
      ? `The routed itinerary is ${Math.round(calculatedRoute.distanceMeters / 100) / 10} km and about ${Math.max(1, Math.round(calculatedRoute.durationSeconds / 60))} minutes across ${calculatedRoute.legs.length} leg${calculatedRoute.legs.length === 1 ? "" : "s"}.`
      : request.route
        ? request.travelMode === "transit"
          ? "Live public-transit timing is unavailable and was not estimated."
          : "No street route timing was available, so no straight-line estimate is shown."
        : "";
    return `Interactive OpenStreetMap opened for ${locationLabel} with ${places.length} place pin${places.length === 1 ? "" : "s"}. Opening hours and entry prices are shown only when OpenStreetMap tags them, with prices explicitly marked for venue verification. Linked Wikipedia images and articles appear only for exact OpenStreetMap Wikipedia tags${routeUrl ? `; the suggested ${request.travelMode} route link includes every stop` : ""}. ${timingResult} ${bookingResult} Keep the map visible and answer with a short, preference-aware summary.`;
  } catch (error: any) {
    return `Travel map lookup failed: ${String(error?.message ?? error).slice(0, 120)}.`;
  }
}

export async function placesNear(args: any): Promise<string> {
  const query = String(args.query ?? "").trim();
  if (!query) return "What am I looking for?";
  const loc: any = await convexQuery("ui:getLocation", {}).catch(() => null);
  const liveDeviceLocation = freshDeviceLocation(loc);
  if (!liveDeviceLocation) {
    const freshness = deviceLocationFreshness(loc);
    if (freshness === "stale") {
      return "Your live location is out of date. Refresh Location in options (⚙) or keep this Jarvis tab open, then try again.";
    }
    if (freshness === "invalid") return "Your saved location is invalid. Refresh it in options and try again.";
    return "I don't have your location yet, sir — enable Location in the options panel (⚙), then try again.";
  }
  const { lat, lng } = liveDeviceLocation;
  try {
    const lookup = await searchTravelPlaces(query, {
      center: { lat, lng },
      radiusMetres: 8_000,
      maxResults: 10,
    });
    const places = lookup.places;
    if (!places.length) return `Couldn't find "${query}" near you.`;
    await showWidget({
      kind: "places",
      query,
      provider: lookup.provider,
      center: { lat, lng, source: "saved_location", capturedAt: liveDeviceLocation.updatedAt },
      items: places.slice(0, 10),
    }, `near you · ${query.slice(0, 24)}`);
    const nearest = places[0];
    return `OPENSTREETMAP on screen (${places.length} pins near Daniel). Nearest: ${nearest.name}, ${nearest.dist}km. Opening hours and ratings are unverified; do not guess them.`;
  } catch (e: any) {
    return `Places lookup error: ${String(e?.message ?? e).slice(0, 100)}`;
  }
}

