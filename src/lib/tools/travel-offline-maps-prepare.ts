import "server-only";
import { convexMutation } from "../context";
import { inspectICloudTravelCalendarAttempt, resolveICloudTravelCalendar } from "../icloud-calendar";
import { iCloudCalendarApprovalMarker, issueICloudCalendarTravelApproval, type ICloudCalendarApprovalEvent } from "../icloud-calendar-approval.server";
import { scanGmailBookingConfirmations, type ConfirmedBooking } from "../booking-email";
import { buildAppleMapsOfflinePreflight, nextAppleMapsOfflinePreflightRefreshAt } from "../apple-maps-offline";
import { appleMapsOfflineGmailIdentity, appleMapsOfflinePreflightSourceKey } from "../apple-maps-offline-refresh";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { activeThread, exactTravelWorkspace } from "./show-results-panel";
import { bookingCalendarSelectionId, bookingDisplayWhen } from "./calendar-view";
import { exactCityProofBooking, freshDestinationBookingReference, offlineMapCalendarPlan, storedICloudTravelCalendarAttempt, storedICloudTravelCalendarEvent, upsertAppleMapsOfflineTodo } from "./stored-icloud-travel-calendar-marker";

export async function travelOfflineMapsPrepare(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const workspaceResult = exactTravelWorkspace(args);
  if (workspaceResult.error) return workspaceResult.error;
  if (!workspaceResult.workspace) return "Choose the exact trip first: use draft_id while planning or creation_id for a saved plan.";
  const workspace = workspaceResult.workspace;
  const { bookingsForTripWindow, getTrip, saveTrip } = await import("../travel");
  const tripContext = workspace.storage === "draft"
    ? { storage: "draft" as const, ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}) }
    : { storage: "creation" as const };
  const trip = await getTrip(workspace.id, tripContext);
  if (!trip) return `${workspace.field} ${workspace.id} was not found.`;
  // A saved trip is permanently bound to its conversation. If the owner
  // switches chats while this worker turn runs, keep reminders and the Apple
  // Maps handoff with the trip rather than the newly active UI thread.
  const tripThreadId = String(trip.doc.threadId ?? "").trim() || invocationContext?.threadId || await activeThread();

  const days = Math.max(7, Math.min(730, Math.round(Number(args.days) || 365)));
  let bookings: ConfirmedBooking[];
  try {
    bookings = await scanGmailBookingConfirmations({ days });
  } catch {
    return "Apple Maps preflight is waiting for a readable Gmail connection. No reminder, to-do, or Calendar proposal was created.";
  }
  const matching = bookingsForTripWindow(bookings, trip.doc.departDate, trip.doc.returnDate);
  const flightCandidates = matching.filter((booking) => booking.kind === "flight" && Number.isFinite(Number(booking.start)));
  const requestedFlightId = String(args.flight_id ?? "").trim().slice(0, 80);
  const selectedFlight = requestedFlightId
    ? flightCandidates.find((booking) => bookingCalendarSelectionId(booking) === requestedFlightId)
    : undefined;
  if (requestedFlightId && !selectedFlight) {
    return "That Apple Maps flight choice no longer matches a confirmed Gmail flight for this exact trip. Refresh the trip's bookings and choose again; no reminder, to-do, or Calendar proposal was created.";
  }
  const cityProof = freshDestinationBookingReference(trip.doc);
  if (!cityProof) {
    return "Apple Maps preflight is waiting for a fresh, city-verified Gmail stay reference for this exact trip. Refresh confirmed bookings for this trip first; no reminder, to-do, or Calendar proposal was created.";
  }
  if (!selectedFlight && flightCandidates.length !== 1) {
    if (!flightCandidates.length) {
      return "Apple Maps preflight is waiting for an upcoming confirmed Gmail flight for this exact trip. No reminder, to-do, or Calendar proposal was created.";
    }
    const choices = flightCandidates
      .filter((booking) => Number(booking.start) > Date.now())
      .slice(0, 6)
      .map((booking) => `${bookingCalendarSelectionId(booking)} · ${bookingDisplayWhen(booking)} · ${booking.title.slice(0, 100)}`)
      .join("\n");
    return `Choose the exact confirmed Gmail flight for this Apple Maps preflight, then use its opaque flight_id. No reminder, to-do, or Calendar proposal was created.\n${choices || "No upcoming flight choice is available."}`;
  }
  const selected = selectedFlight ?? flightCandidates[0];
  if (!selected) {
    return "Apple Maps preflight is waiting for an upcoming confirmed Gmail flight for this exact trip. No reminder, to-do, or Calendar proposal was created.";
  }
  const existingSavedSourceKey = String(trip.doc.offlineMapPreflight?.sourceKey ?? "");
  // Adopt the source key of a preflight made by the previous release. A saved
  // trip that is re-prepared after this upgrade must update that reminder and
  // Hub to-do instead of leaving an old one behind.
  const savedTripSourceKey = workspace.storage === "creation"
    ? (/^[a-f0-9]{64}$/.test(existingSavedSourceKey)
      ? existingSavedSourceKey
      : appleMapsOfflinePreflightSourceKey(workspace.id))
    : undefined;
  const result = buildAppleMapsOfflinePreflight({
    city: trip.doc.destination,
    flights: [{ ...selected, tripVerified: true }],
    sourceKey: savedTripSourceKey,
  });
  if (result.status === "needs_flight_confirmation") {
    return `Apple Maps preflight is waiting: ${result.reason}. No reminder, to-do, or Calendar proposal was created.`;
  }
  if (result.status === "too_late") {
    return `Apple Maps preflight was not scheduled because ${result.reason}. Open the trip now if you still want a manual Apple Maps handoff.`;
  }
  const preflight = result.preflight;

  // Persist Jarvis's own timed action first. Hub is a separate service, so a
  // failure there must never leave a to-do that claims a reminder exists.
  try {
    await convexMutation("reminders:add", {
      text: preflight.reminderText,
      at: preflight.at,
      sourceKey: preflight.sourceKey,
      originThreadId: tripThreadId,
    });
  } catch {
    return "Apple Maps preflight could not persist Jarvis's timed reminder. No Calendar proposal was created; retry this exact trip.";
  }
  const todoStatus = await upsertAppleMapsOfflineTodo(preflight);

  const calendarPlan = await offlineMapCalendarPlan(workspace.storage, args.calendar);
  let calendarStatus = calendarPlan.status;
  let calendarApprovalMarker = "";
  let registeredICloudCalendarEvent: unknown;
  let registeredICloudCalendarAttempt: unknown;

  // Background maintenance is opt-in and saved-trip only. It never lists the
  // travel library: each registry row contains the exact Gmail flight and stay
  // identities Daniel selected here, so a later refresh cannot drift to a
  // different trip sharing the same date or city.
  const now = Date.now();
  // A Hub outage should not leave this owner-visible to-do waiting for the
  // normal six-hour itinerary refresh. Near the live reminder, do not create
  // a background retry that could run inside its protected five-minute window.
  const nextRefreshAt = nextAppleMapsOfflinePreflightRefreshAt(
    preflight.at,
    now,
    todoStatus === "needs_retry",
  );
  let automaticRefresh: "scheduled" | "too_late" | "draft_manual_only" | "pending_city_identity" | "pending_registry" = workspace.storage === "creation"
    ? "pending_city_identity"
    : "draft_manual_only";
  if (workspace.storage === "creation") {
    if (nextRefreshAt === null) {
      automaticRefresh = "too_late";
    } else {
      const proofBooking = exactCityProofBooking(matching, cityProof);
      if (proofBooking) {
        try {
          const registered = await convexMutation("appleMapsOfflinePreflights:upsert", {
            creationId: trip.id,
            sourceKey: preflight.sourceKey,
            preflight,
            flightIdentity: appleMapsOfflineGmailIdentity(selected, bookingCalendarSelectionId(selected)),
            cityProofIdentity: appleMapsOfflineGmailIdentity(proofBooking, bookingCalendarSelectionId(proofBooking)),
            cityProof,
            nextRefreshAt,
          });
          if (registered?.ok) {
            automaticRefresh = "scheduled";
            registeredICloudCalendarEvent = registered.iCloudCalendarEvent;
            registeredICloudCalendarAttempt = registered.iCloudCalendarAttempt;
          } else {
            automaticRefresh = "pending_registry";
          }
        } catch {
          automaticRefresh = "pending_registry";
        }
      }
    }
  }

  trip.doc.offlineMapPreflight = {
    city: preflight.city,
    flightMarker: preflight.flightMarker,
    flightTitle: preflight.flightTitle,
    flightStart: preflight.flightStart,
    at: preflight.at,
    timeZone: preflight.timeZone,
    mapUrl: preflight.mapUrl,
    sourceKey: preflight.sourceKey,
    todoStatus,
    reminderStatus: "scheduled",
    calendarProvider: calendarPlan.provider,
    calendarStatus,
    refreshState: automaticRefresh,
    ...(automaticRefresh === "scheduled" && nextRefreshAt !== null
      ? { lastCheckedAt: now, nextRefreshAt, calendarRefreshRequired: false }
      : {}),
    ...(automaticRefresh === "too_late" ? {
      lastCheckedAt: now,
      refreshError: "The safe window for automatic preflight refresh has closed; the durable reminder stays unchanged.",
    } : {}),
    updatedAt: now,
  };
  if (calendarPlan.provider === "icloud" && calendarStatus === "approval_required") {
    const stored = storedICloudTravelCalendarEvent(registeredICloudCalendarEvent);
    const storedAttempt = storedICloudTravelCalendarAttempt(registeredICloudCalendarAttempt, preflight.sourceKey);
    const hasStoredBinding = registeredICloudCalendarEvent !== undefined && registeredICloudCalendarEvent !== null;
    const hasStoredAttempt = registeredICloudCalendarAttempt !== undefined && registeredICloudCalendarAttempt !== null;
    let selectedCalendar = calendarPlan.calendar;
    // Once an event is managed, preserve its selected calendar by default.
    // A default-calendar switch must not turn a harmless re-prepare into a
    // duplicate event in a different CalDAV collection.
    if ((stored || storedAttempt) && (typeof args.calendar !== "string" || !args.calendar.trim())) {
      try {
        selectedCalendar = await resolveICloudTravelCalendar((stored ?? storedAttempt)!.calendarUrl);
      } catch {
        selectedCalendar = undefined;
      }
    }
    let recoveredPending: { eventUrl: string; etag: string } | undefined;
    let safeMissingPending = false;
    if (storedAttempt && selectedCalendar?.url === storedAttempt.calendarUrl) {
      try {
        const inspection = await inspectICloudTravelCalendarAttempt({
          calendarUrl: storedAttempt.calendarUrl,
          eventUrl: storedAttempt.eventUrl,
          sourceKey: storedAttempt.sourceKey,
          markers: [
            { revision: storedAttempt.revision, nonce: storedAttempt.nonce },
            ...(storedAttempt.recovery ? [{ revision: storedAttempt.recovery.revision, nonce: storedAttempt.recovery.nonce }] : []),
          ],
        });
        const reconciled = await convexMutation("appleMapsOfflinePreflights:reconcileICloudCalendarAttempt", {
          creationId: trip.id,
          sourceKey: storedAttempt.sourceKey,
          calendarUrl: storedAttempt.calendarUrl,
          eventUrl: storedAttempt.eventUrl,
          revision: inspection.state === "present" ? inspection.revision : storedAttempt.revision,
          nonce: inspection.state === "present" ? inspection.nonce : storedAttempt.nonce,
          state: inspection.state,
          ...(inspection.state === "present" ? { etag: inspection.etag } : {}),
        });
        if (reconciled?.ok !== true) throw new Error("pending Calendar attempt changed");
        if (inspection.state === "missing") {
          // Only an unbound pending create may restart as create. An official
          // event going missing needs an explicit owner repair, never a blind
          // duplicate.
          if (stored) throw new Error("managed Calendar event is missing");
          safeMissingPending = true;
        } else {
          recoveredPending = { eventUrl: storedAttempt.eventUrl, etag: inspection.etag };
        }
      } catch {
        calendarStatus = "needs_reconnect";
        trip.doc.offlineMapPreflight.calendarStatus = calendarStatus;
      }
    }
    const effectiveStored = recoveredPending ?? stored;
    if (workspace.storage !== "creation" || automaticRefresh !== "scheduled" || !selectedCalendar
      || (hasStoredBinding && !stored) || (hasStoredAttempt && !storedAttempt)) {
      // A v2 receipt is usable only after the saved-trip registry exists. Do
      // not offer a generic iCloud create while persistence is unavailable or
      // a historical row is malformed.
      calendarStatus = "needs_connection";
      trip.doc.offlineMapPreflight.calendarStatus = calendarStatus;
    } else if ((effectiveStored && (stored ?? storedAttempt)!.calendarUrl !== selectedCalendar.url)
      || (storedAttempt && !recoveredPending && !safeMissingPending)) {
      // Moving a managed event to another calendar would create a second
      // reminder. A pending orphan also must be reconciled from its exact
      // Calendar resource before a new receipt may touch it.
      calendarStatus = "needs_reconnect";
      trip.doc.offlineMapPreflight.calendarStatus = calendarStatus;
    } else {
      try {
        const event: Omit<ICloudCalendarApprovalEvent, "calendar"> = {
          title: `Apple Maps offline · ${preflight.city}`,
          start: preflight.at,
          end: preflight.at + 30 * 60_000,
          allDay: false,
          location: preflight.city,
          notes: `Before ${preflight.flightTitle}: open the Apple Maps handoff, download ${preflight.city} for offline use, then remove an old unused map in Maps > Offline Maps. Jarvis cannot download or delete Apple offline maps.`,
          reminderMinutesBefore: 5,
        };
        const appleMapsOfflinePreflight = {
          tripId: trip.id,
          storage: "creation" as const,
          updatedAt: trip.doc.offlineMapPreflight.updatedAt,
          sourceKey: preflight.sourceKey,
          calendarUrl: selectedCalendar.url,
        };
        const approval = effectiveStored
          ? issueICloudCalendarTravelApproval({
            action: "update",
            event,
            eventUrl: effectiveStored.eventUrl,
            expectedEtag: effectiveStored.etag,
            appleMapsOfflinePreflight,
          })
          : issueICloudCalendarTravelApproval({
            action: "create",
            event,
            appleMapsOfflinePreflight,
          });
        calendarApprovalMarker = iCloudCalendarApprovalMarker(approval);
      } catch {
        calendarStatus = "needs_connection";
        trip.doc.offlineMapPreflight.calendarStatus = calendarStatus;
      }
    }
  }
  await saveTrip(trip.id, trip.doc, true, tripContext);
  await convexMutation("chatQueue:postCard", {
    threadId: tripThreadId,
    type: "url",
    value: preflight.mapUrl,
    title: `Apple Maps · ${preflight.city} ↗`,
  }).catch(() => {});

  const todoNote = todoStatus === "created"
    ? "A Hub to-do was added."
    : todoStatus === "existing"
      ? "The matching Hub to-do already exists."
      : "The Hub to-do needs a retry; the saved trip card keeps that state visible.";
  const calendarName = "iCloud Calendar";
  const calendarNote = calendarApprovalMarker
    ? `${calendarName} is ready for your protected one-click approval below; nothing has been written yet.`
    : workspace.storage === "draft"
      ? "This is still a live draft, so Calendar stays untouched until you save the trip."
      : calendarStatus === "needs_reconnect"
        ? "iCloud Calendar needs a fresh calendar choice before Jarvis can update the existing reminder; prepare this exact trip again after choosing it."
        : calendarStatus === "needs_connection"
          ? "iCloud Calendar is not ready for a protected approval yet; prepare this exact trip again after the connection or saved-trip registry is ready."
          : "iCloud Calendar approval is waiting for the durable saved-trip preflight; nothing has been written.";
  const refreshNote = automaticRefresh === "scheduled"
    ? "Jarvis will now refresh only this saved trip's exact Gmail flight and booked-stay sources, and update its existing reminder/to-do if that itinerary changes."
    : automaticRefresh === "too_late"
      ? "The safe window for automatic preflight refresh has closed; the durable reminder stays unchanged."
    : workspace.storage === "draft"
      ? "This is still a live draft, so its reminder is manual-only until you save the trip."
      : "The reminder is scheduled, but automatic refresh is waiting for one exact Gmail booked-stay identity; Jarvis will not guess one.";
  return `Apple Maps preflight is scheduled for ${preflight.city} one local calendar day before the confirmed flight: Jarvis push/spoken reminder is durable. ${todoNote} ${calendarNote} ${refreshNote} The Apple Maps card is a handoff only—on iPhone, choose Download, then remove the old unused map in Maps > Offline Maps.${calendarApprovalMarker ? `\n${calendarApprovalMarker}` : ""}`;
}

