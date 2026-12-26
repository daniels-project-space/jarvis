import "server-only";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { searchOpenStreetMapPlaces } from "../openstreetmap";
import { exactTravelWorkspace } from "./show-results-panel";

export async function tripUpdateTool(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const {
    activateTripCityContext,
    addTripPlaceToDay,
    computeTransfer,
    discoverTripPlaces,
    getTrip,
    hubAction,
    refreshTripCityContextBookings,
    saveTrip,
    scheduleTripDay,
    selectTripCityContext,
    tripActivityId,
    tripStayId,
  } = await import("../travel");
  const workspace = exactTravelWorkspace(args);
  if (workspace.error) return workspace.error;
  if (!workspace.workspace) return "TRIP ID MISSING — use draft_id for the live workspace or creation_id for a saved plan; never edit an implicit latest trip.";
  const draftContext = workspace.workspace.storage === "draft"
    ? { storage: "draft" as const, ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}) }
    : undefined;
  const t = await getTrip(workspace.workspace.id, draftContext);
  if (!t) return `${workspace.workspace.field} ${workspace.workspace.id} was not found.`;
  const { doc } = t;
  const storage = t.storage ?? workspace.workspace.storage;
  const saveCurrent = async () => {
    if (storage === "draft") return await saveTrip(t.id, doc, true, draftContext ?? { storage: "draft" });
    return await saveTrip(t.id, doc);
  };
  const action = String(args.action ?? "");
  if (action === "show") {
    await saveCurrent();
    return `Trip "${doc.title}" is back on the globe screen.`;
  }
  if (action === "select_city_context") {
    const cityContextId = String(args.city_context_id ?? "").trim();
    if (!cityContextId) return "Choose one of the saved city bases from the travel globe first.";
    try {
      const selected = selectTripCityContext(doc, cityContextId);
      const refreshed = await refreshTripCityContextBookings({ doc, cityContextId: selected.id });
      await saveCurrent();
      const bookingText = refreshed.bookingReference
        ? ` Gmail booking reference: ${refreshed.bookingReference.bookingName ?? refreshed.bookingReference.title}.`
        : refreshed.refreshed
          ? " No locally verified Gmail stay is currently attached to this city."
          : " The last verified booking reference is retained until Gmail can refresh again.";
      return `${refreshed.context.city} is now the active map base. Its stays, places, route markers, and future itinerary additions are scoped there.${bookingText}`;
    } catch (error: any) {
      return String(error?.message ?? "That city base could not be selected.");
    }
  }
  if (action === "lock_flight") {
    const selected = Number(args.flight_index);
    if (!Number.isInteger(selected) || selected < 1) return "Choose a specific flight from the list before locking it.";
    const i = selected - 1;
    if (!doc.flights[i]) return `Only ${doc.flights.length} flights on the list.`;
    doc.locked.flight = doc.flights[i];
    await saveCurrent();
    const f = doc.locked.flight;
    return `Flight locked: ${f.airline} £${f.priceGbp}pp, ${f.departTime} → ${f.arriveTime}. Running total £${doc.totals?.total}.`;
  }
  if (action === "lock_stay") {
    const q = String(args.stay ?? "").toLowerCase().trim();
    const hit = doc.stays.find((s) => String(s.id ?? "").toLowerCase() === q || s.name.toLowerCase().includes(q));
    if (!hit)
      return `No stay matches "${args.stay}". Options: ${doc.stays.slice(0, 8).map((s) => s.name).join(" | ")}.`;
    try {
      const existingContext = hit.cityContextId && doc.cityContexts?.some((context) => context.id === hit.cityContextId)
        ? await refreshTripCityContextBookings({ doc, cityContextId: hit.cityContextId })
        : await activateTripCityContext({
          doc,
          city: hit.city ?? doc.destination,
          source: (hit.city ?? doc.destination).toLocaleLowerCase("en-GB") === doc.destination.toLocaleLowerCase("en-GB") ? "destination" : "explore",
        });
      hit.cityContextId = existingContext.context.id;
    } catch (error: any) {
      return String(error?.message ?? "That stay could not be connected to a valid city map base.");
    }
    doc.locked.stay = hit;
    doc.transfer = await computeTransfer(doc);
    await saveCurrent();
    return (
      `Locked ${hit.name} (★${hit.rating ?? "?"}, £${hit.totalGbp ?? "?"} total, ${(hit.amenities ?? []).join(", ")}).` +
      (doc.transfer ? ` Airport transfer from the hotel: ${doc.transfer.durationText}, ${doc.transfer.distanceText} by car.` : "") +
      ` Running total £${doc.totals?.total} of £${doc.budgetGbp}.`
    );
  }
  if (action === "toggle_activity") {
    const q = String(args.activity ?? "").toLowerCase().trim();
    const hit = doc.activities.find((a) => String(a.id ?? "").toLowerCase() === q || a.name.toLowerCase().includes(q));
    if (!hit) return `No activity matches "${args.activity}". Have: ${doc.activities.map((a) => a.name).slice(0, 10).join(" | ")}.`;
    const activityRef = String(hit.id ?? hit.name);
    const idx = doc.locked.activities.indexOf(activityRef);
    if (idx >= 0) doc.locked.activities.splice(idx, 1);
    else doc.locked.activities.push(activityRef);
    await saveCurrent();
    return `${idx >= 0 ? "Removed" : "Added"} ${hit.name}${idx >= 0 ? " from" : " to"} the plan (${doc.locked.activities.length} activities picked).`;
  }
  if (action === "discover_places") {
    const city = String(args.location ?? args.city ?? doc.destination).trim();
    const query = String(args.query ?? args.place ?? doc.vibe ?? "attractions").trim();
    const mode = String(args.transport_mode ?? "").trim();
    try {
      const { discovery } = await discoverTripPlaces({
        id: t.id,
        doc,
        storage,
        sourceMessageId: storage === "draft" ? invocationContext?.userMessageId : undefined,
        city,
        query,
        mode: ["walking", "bicycling", "driving", "transit"].includes(mode) ? mode as any : undefined,
        includeRoute: args.route !== false,
      });
      const route = discovery.route;
      const routeText = route?.status === "ready"
        ? ` The linked ${route.mode} route is ${Math.max(1, Math.round((route.durationSeconds ?? 0) / 60))} min across ${Math.round((route.distanceMeters ?? 0) / 100) / 10} km.`
        : route?.mode === "transit"
          ? " Transit timing remains unavailable until a real provider is connected."
          : " Markers are shown without invented route timing.";
      const bookingText = discovery.bookingReference
        ? ` A read-only Gmail stay was verified ${discovery.bookingReference.distanceKm} km from ${discovery.city}'s centre.`
        : " No Gmail stay was claimed for this city unless its address could be verified locally.";
      return `Found ${discovery.items.length} OpenStreetMap places in ${discovery.city} and kept them on the live globe.${routeText}${bookingText}`;
    } catch (error: any) {
      return String(error?.message ?? "That city could not be explored.");
    }
  }
  if (action === "add_discovery_to_day") {
    const date = String(args.date ?? "").trim();
    const discoveryId = String(args.discovery_id ?? "").trim();
    const candidateId = String(args.candidate_id ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Choose the exact trip day first (YYYY-MM-DD).";
    const discovery = doc.discoveries?.find((entry) => entry.id === discoveryId);
    const candidate = discovery?.items.find((item) => item.id === candidateId);
    if (!discovery || !candidate || !Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lng))
      return "Choose one exact mapped place from the current travel exploration before adding it.";
    const mode = String(args.transport_mode ?? "").trim();
    try {
      const updated = await addTripPlaceToDay({
        id: t.id,
        doc,
        ...(storage === "draft" ? draftContext : {}),
        date,
        place: {
          id: candidate.id,
          name: candidate.name,
          lat: Number(candidate.lat),
          lng: Number(candidate.lng),
          link: candidate.mapsLink,
          note: `OpenStreetMap · ${discovery.city}${candidate.address ? ` · ${candidate.address}` : ""}`,
          cityContextId: candidate.cityContextId ?? discovery.cityContextId,
        },
        time: args.time ? String(args.time) : undefined,
        mode: ["walking", "bicycling", "driving", "transit"].includes(mode) ? mode as any : undefined,
      });
      const day = updated.itinerary?.find((item) => item.date === date);
      return `Added ${candidate.name} from ${discovery.city} to ${day?.label ?? date}. The map now uses that exact source-backed place.`;
    } catch (error: any) {
      return String(error?.message ?? "That place could not be added to the day.");
    }
  }
  if (action === "add_place") {
    const date = String(args.date ?? "").trim();
    const query = String(args.place ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Choose the exact trip day first (YYYY-MM-DD).";
    if (!query) return "Name the place you want to add and route.";
    const { searchOpenStreetMapPlaces } = await import("../openstreetmap");
    const city = String(args.location ?? args.city ?? doc.destination).trim();
    const hits = await searchOpenStreetMapPlaces(`${query} in ${city}`, { maxResults: 5 }).catch(() => []);
    const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
    const queryKey = normalized(query);
    const place = hits.find((candidate) => normalized(candidate.name).includes(queryKey) || queryKey.includes(normalized(candidate.name))) ?? hits[0];
    if (!place) return `I couldn't find a mapped OpenStreetMap result for "${query}" in or near ${city}. Try a more specific name or neighbourhood.`;
    const activity = {
      id: tripActivityId({ name: place.name, lat: place.lat, lng: place.lng }),
      name: place.name,
      lat: place.lat,
      lng: place.lng,
      mapsLink: place.mapsUri,
      address: place.address || undefined,
      openingHours: place.openingHours,
      charge: place.charge,
      websiteUrl: place.websiteUrl,
      wikipedia: place.wikipedia,
      wikipediaArticle: place.wikipediaArticle,
      photo: place.wikipediaArticle?.thumbnailUrl,
      city,
      cityContextId: undefined as string | undefined,
      source: "OpenStreetMap" as const,
    };
    try {
      const activated = await activateTripCityContext({ doc, city, source: "explore" });
      activity.cityContextId = activated.context.id;
    } catch (error: any) {
      return String(error?.message ?? `I couldn't make ${city} an active map base.`);
    }
    if (!doc.activities.some((candidate) => tripActivityId(candidate) === activity.id)) doc.activities.push(activity);
    const mode = String(args.transport_mode ?? "").trim();
    try {
      const updated = await addTripPlaceToDay({
        id: t.id,
        doc,
        ...(storage === "draft" ? draftContext : {}),
        date,
        place: {
          id: activity.id,
          name: place.name,
          lat: place.lat,
          lng: place.lng,
          link: place.mapsUri,
          note: `OpenStreetMap${place.address ? ` · ${place.address}` : ""}`,
          cityContextId: activity.cityContextId,
        },
        time: args.time ? String(args.time) : undefined,
        mode: ["walking", "bicycling", "driving", "transit"].includes(mode) ? mode as any : undefined,
      });
      const day = updated.itinerary?.find((item) => item.date === date);
      const route = day?.route;
      const routeText = route?.status === "ready"
        ? ` Real ${route.mode} timing is ${Math.round((route.durationSeconds ?? 0) / 60)} min.`
        : route?.mode === "transit"
          ? " Transit is honestly marked unavailable until a real transit provider is connected."
          : " Its verified marker is saved; no route timing was invented.";
      return `Added ${place.name}${place.address ? ` · ${place.address}` : ""} to ${day?.label ?? date} from OpenStreetMap.${routeText}`;
    } catch (error: any) {
      return String(error?.message ?? "That mapped place could not be added.");
    }
  }
  if (["schedule_day", "set_day_transport", "lock_day", "unlock_day"].includes(action)) {
    const date = String(args.date ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Choose the exact trip day first (YYYY-MM-DD).";
    const mode = String(args.transport_mode ?? "").trim();
    if (action === "schedule_day" && (!Array.isArray(args.activities) || !args.activities.length))
      return "Name the ordered activities for that day; I only schedule places already on this trip.";
    if (action === "set_day_transport" && !["walking", "bicycling", "driving", "transit"].includes(mode))
      return "Choose walking, bicycling, driving, or transit for that day.";
    const activityNames = Array.isArray(args.activities)
      ? args.activities.map((value: unknown) => String(value ?? "").trim()).filter(Boolean).slice(0, 8)
      : undefined;
    const times = Array.isArray(args.times)
      ? args.times.map((value: unknown) => String(value ?? "").trim()).slice(0, 8)
      : undefined;
    if (times?.some((time: string) => time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)))
      return "Use local times as HH:mm, for example 10:30.";
    try {
      const updated = await scheduleTripDay({
        id: t.id,
        doc,
        ...(storage === "draft" ? draftContext : {}),
        date,
        activityNames,
        times,
        mode: ["walking", "bicycling", "driving", "transit"].includes(mode) ? mode as any : undefined,
        lock: action === "lock_day" ? true : action === "unlock_day" ? false : undefined,
      });
      const day = updated.itinerary?.find((item) => item.date === date);
      const route = day?.route;
      const routeText = route?.status === "ready"
        ? ` Real ${route.mode} route: ${Math.round((route.durationSeconds ?? 0) / 60)} min across ${Math.round((route.distanceMeters ?? 0) / 100) / 10} km.`
        : route?.status === "unavailable"
          ? route.mode === "transit"
            ? " Transit is marked unavailable because no real transit provider is connected; markers remain visible."
            : " A route was not available, so only the verified place markers are shown."
          : " Route is waiting for a refresh.";
      if (action === "lock_day") return `${day?.label ?? date} is locked.${routeText}`;
      if (action === "unlock_day") return `${day?.label ?? date} is editable again.${routeText}`;
      if (action === "set_day_transport") return `${day?.label ?? date} now uses ${route?.mode ?? mode}.${routeText}`;
      return `${day?.label ?? date} is ordered on the live map with ${day?.items.filter((item) => item.kind === "activity").length ?? 0} places.${routeText}`;
    } catch (error: any) {
      return String(error?.message ?? "That day could not be updated.");
    }
  }
  if (action === "set_budget") {
    const b = Number(args.budget_total_gbp) || 0;
    if (b <= 0) return "Give me the new total budget in pounds.";
    doc.budgetGbp = b;
    await saveCurrent();
    return `Budget set to £${b}. Currently at £${doc.totals?.total}.`;
  }
  if (action === "rescout_stays") {
    const city = String(args.location ?? args.city ?? doc.destination).trim();
    let cityContextId: string;
    let bookingReference: { bookingName?: string; title: string } | undefined;
    try {
      const activated = await activateTripCityContext({
        doc,
        city,
        source: city.toLocaleLowerCase("en-GB") === doc.destination.toLocaleLowerCase("en-GB") ? "destination" : "explore",
      });
      cityContextId = activated.context.id;
      bookingReference = activated.bookingReference;
    } catch (error: any) {
      return String(error?.message ?? `I couldn't make ${city} an active map base.`);
    }
    const res = await hubAction("travelActions:searchStays", {
      query: `${city} hotels`,
      checkIn: doc.departDate,
      checkOut: doc.returnDate,
      adults: doc.adults,
      maxPricePerNight: Number(args.max_price_per_night) || undefined,
      vacationRentals: !!args.vacation_rentals,
      maxPages: 1,
    }).catch(() => ({ options: [] }));
    const stays = (res.options ?? []).slice(0, 24).map((stay: any) => {
      const scoped = { ...stay, city, cityContextId, source: "Google Hotels" };
      return { ...scoped, id: tripStayId(scoped) };
    });
    if (!stays.length) return "That search came back empty — loosen the limits.";
    const cityKey = city.toLocaleLowerCase("en-GB").trim();
    const retained = doc.stays.filter((stay) => stay.cityContextId !== cityContextId
      && (stay.cityContextId || (stay.city ?? doc.destination).toLocaleLowerCase("en-GB").trim() !== cityKey));
    doc.stays = [...retained, ...stays];
    await saveCurrent();
    return `Re-scouted ${city}: ${stays.length} ${args.vacation_rentals ? "rentals" : "hotels"} are now attached to that map base without replacing other cities (top: ${stays.slice(0, 4).map((s: any) => `${s.name} £${s.totalGbp ?? s.priceGbp}`).join(", ")}).${bookingReference ? ` Verified Gmail stay reference: ${bookingReference.bookingName ?? bookingReference.title}.` : ""}`;
  }
  return "Unknown trip action.";
}

