import "server-only";
import { createHubTodo, listHubTodos, updateHubTodo } from "../hub-actions";
import { iCloudCalendarConfigured, resolveICloudTravelCalendar } from "../icloud-calendar";
import type { ConfirmedBooking } from "../booking-email";
import { appleMapsOfflineHubTodoTag, currentAppleMapsOfflineCityProof, matchesAppleMapsOfflineHubTodoTag, matchesAppleMapsOfflineCityProof, type AppleMapsOfflineCityProof } from "../apple-maps-offline-refresh";
import { storedICloudTravelCalendarUrl } from "./calendar-view";
import type { OfflineMapCalendarPlan, StoredICloudTravelCalendarAttempt, StoredICloudTravelCalendarEvent } from "./calendar-view";

function storedICloudTravelCalendarMarker(value: unknown): { revision: number; nonce: string; etag?: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const marker = value as Record<string, unknown>;
  if (typeof marker.revision !== "number" || !Number.isSafeInteger(marker.revision) || marker.revision <= 0
    || typeof marker.nonce !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(marker.nonce)
    || (marker.etag !== undefined && (typeof marker.etag !== "string" || !/^"[^"\u0000-\u001f\u007f]*"$/.test(marker.etag)))) return null;
  return { revision: marker.revision, nonce: marker.nonce, ...(typeof marker.etag === "string" ? { etag: marker.etag } : {}) };
}

/**
 * Only saved TripDocs can prepare an iCloud Calendar write because their
 * durable registry row is revalidated at the protected approval click.
 */
export async function offlineMapCalendarPlan(
  storage: "draft" | "creation",
  requestedCalendar: unknown,
): Promise<OfflineMapCalendarPlan> {
  if (storage !== "creation" || !await iCloudCalendarConfigured()) {
    return { provider: "icloud", status: "needs_connection" };
  }
  try {
    const requested = typeof requestedCalendar === "string" ? requestedCalendar.trim() || undefined : undefined;
    return {
      provider: "icloud",
      status: "approval_required",
      calendar: await resolveICloudTravelCalendar(requested),
    };
  } catch {
    return { provider: "icloud", status: "needs_connection" };
  }
}

export function storedICloudTravelCalendarEvent(value: unknown): StoredICloudTravelCalendarEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (typeof event.calendarUrl !== "string" || typeof event.eventUrl !== "string" || typeof event.etag !== "string"
    || typeof event.nonce !== "string" || typeof event.revision !== "number" || !Number.isSafeInteger(event.revision) || event.revision <= 0
    || event.calendarUrl.length > 2_000 || event.eventUrl.length > 2_000 || event.etag.length > 512
    || !/^[A-Za-z0-9_-]{16,64}$/.test(event.nonce)) return null;
  try {
    const calendarUrl = storedICloudTravelCalendarUrl(event.calendarUrl, true);
    const normalizedEventUrl = storedICloudTravelCalendarUrl(event.eventUrl);
    if (!calendarUrl || !normalizedEventUrl || !/^"[^"\u0000-\u001f\u007f]*"$/.test(event.etag)) return null;
    const calendar = new URL(calendarUrl);
    const eventUrl = new URL(normalizedEventUrl);
    if (calendarUrl !== event.calendarUrl || normalizedEventUrl !== event.eventUrl
      || eventUrl.origin !== calendar.origin || !eventUrl.pathname.startsWith(calendar.pathname) || !eventUrl.pathname.endsWith(".ics")) return null;
    return {
      calendarUrl,
      eventUrl: normalizedEventUrl,
      etag: event.etag,
      revision: event.revision,
      nonce: event.nonce,
    };
  } catch {
    return null;
  }
}

export function storedICloudTravelCalendarAttempt(value: unknown, sourceKey: string): StoredICloudTravelCalendarAttempt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const attempt = value as Record<string, unknown>;
  const calendarUrl = storedICloudTravelCalendarUrl(attempt.calendarUrl, true);
  const eventUrl = storedICloudTravelCalendarUrl(attempt.eventUrl);
  const marker = storedICloudTravelCalendarMarker(attempt);
  if (!calendarUrl || !eventUrl || !marker || attempt.sourceKey !== sourceKey
    || (attempt.action !== "create" && attempt.action !== "update")
    || (attempt.action === "create" && attempt.expectedEtag !== undefined)
    || (attempt.action === "update" && (typeof attempt.expectedEtag !== "string" || !/^"[^"\u0000-\u001f\u007f]*"$/.test(attempt.expectedEtag)))
    || (attempt.observedEtag !== undefined && (typeof attempt.observedEtag !== "string" || !/^"[^"\u0000-\u001f\u007f]*"$/.test(attempt.observedEtag)))
    || (attempt.missingAt !== undefined && (!Number.isSafeInteger(attempt.missingAt) || Number(attempt.missingAt) <= 0))
    || (attempt.missingAt !== undefined && attempt.observedEtag !== undefined)) return null;
  const calendar = new URL(calendarUrl);
  const resource = new URL(eventUrl);
  if (calendarUrl !== attempt.calendarUrl || eventUrl !== attempt.eventUrl
    || resource.origin !== calendar.origin || !resource.pathname.startsWith(calendar.pathname) || !resource.pathname.endsWith(".ics")) return null;
  const recovery = attempt.recovery === undefined ? undefined : storedICloudTravelCalendarMarker(attempt.recovery);
  if (attempt.recovery !== undefined && (!recovery || !recovery.etag)) return null;
  return {
    sourceKey,
    calendarUrl,
    eventUrl,
    revision: marker.revision,
    nonce: marker.nonce,
    action: attempt.action,
    ...(typeof attempt.expectedEtag === "string" ? { expectedEtag: attempt.expectedEtag } : {}),
    ...(typeof attempt.observedEtag === "string" ? { observedEtag: attempt.observedEtag } : {}),
    ...(recovery?.etag ? { recovery: { revision: recovery.revision, nonce: recovery.nonce, etag: recovery.etag } } : {}),
    ...(attempt.missingAt !== undefined ? { missingAt: Number(attempt.missingAt) } : {}),
  };
}

/**
 * Schedules only Jarvis-owned preparation work. Apple keeps downloading and
 * deleting offline map regions inside the Maps app, so the URL/card is a
 * truthful handoff rather than a claimed device action.
 */
function appleMapsOfflineTodoTags(sourceKey: string): string[] {
  return ["jarvis", "travel", "apple-maps", appleMapsOfflineHubTodoTag(sourceKey)];
}

function appleMapsOfflineCityKey(value: unknown): string {
  return String(value ?? "")
    .split(",")[0]
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("en-GB")
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 120);
}

/**
 * A date-window Gmail flight is not enough to attach an Apple Maps action to a
 * trip: another journey can fall on the same day. Require the existing
 * independently geocoded, time-valid Gmail stay proof for this exact city.
 */
export function freshDestinationBookingReference(doc: any, now = Date.now()): AppleMapsOfflineCityProof | undefined {
  const city = appleMapsOfflineCityKey(doc?.destination);
  if (!city) return undefined;
  const references = [
    ...(Array.isArray(doc?.bookingReferences) ? doc.bookingReferences : []),
    ...(Array.isArray(doc?.cityContexts)
      ? doc.cityContexts.map((context: any) => context?.bookingReference && {
        ...context.bookingReference,
        city: context.bookingReference.city ?? context.city,
      }).filter(Boolean)
      : []),
  ];
  const reference = references.find((reference: any) => {
    const verifiedAt = Number(reference?.verifiedAt);
    const end = Number(reference?.end ?? reference?.start);
    return appleMapsOfflineCityKey(reference?.city) === city
      && Number.isFinite(end)
      && end >= now
      && Number.isFinite(verifiedAt)
      && verifiedAt <= now
      && now - verifiedAt <= 24 * 60 * 60_000;
  });
  if (!reference) return undefined;
  const proof: AppleMapsOfflineCityProof = {
    city: String(reference.city).slice(0, 120),
    title: String(reference.title ?? "Booked stay").slice(0, 180),
    ...(reference.bookingName ? { bookingName: String(reference.bookingName).slice(0, 180) } : {}),
    location: String(reference.location).slice(0, 300),
    start: Number(reference.start),
    end: Number(reference.end ?? reference.start),
    ...(reference.timeZone ? { timeZone: String(reference.timeZone).slice(0, 80) } : {}),
    lat: Number(reference.lat),
    lng: Number(reference.lng),
    distanceKm: Number(reference.distanceKm),
    verifiedAt: Number(reference.verifiedAt),
  };
  return currentAppleMapsOfflineCityProof(proof, now);
}

export function exactCityProofBooking(bookings: ConfirmedBooking[], proof: AppleMapsOfflineCityProof): ConfirmedBooking | undefined {
  const matches = bookings.filter((booking) => matchesAppleMapsOfflineCityProof(booking, proof));
  return matches.length === 1 ? matches[0] : undefined;
}

export async function upsertAppleMapsOfflineTodo(preflight: {
  sourceKey: string;
  todoText: string;
  at: number;
}): Promise<"created" | "existing" | "needs_retry"> {
  const tags = appleMapsOfflineTodoTags(preflight.sourceKey);
  const findExisting = (todos: unknown): any | undefined => Array.isArray(todos)
    ? todos.find((todo: any) => !todo?.done
      && Array.isArray(todo?.tags)
      && todo.tags.some((tag: unknown) => matchesAppleMapsOfflineHubTodoTag(tag, preflight.sourceKey)))
    : undefined;
  const reflectsPreflight = (todo: any): boolean => Boolean(todo)
    && String(todo.text ?? "") === preflight.todoText
    && Number(todo.dueDate) === preflight.at
    && Array.isArray(todo.tags)
    && todo.tags.some((tag: unknown) => matchesAppleMapsOfflineHubTodoTag(tag, preflight.sourceKey));
  try {
    const existing = findExisting(await listHubTodos());
    if (existing?.id) {
      await updateHubTodo({
        id: existing.id,
        text: preflight.todoText,
        dueDate: preflight.at,
      });
      return "existing";
    }
    await createHubTodo({ text: preflight.todoText, dueDate: preflight.at, tags });
    return "created";
  } catch {
    // A network error after the bounded Hub facade accepted a create is
    // ambiguous. Re-list by the stable source tag before exposing a retry
    // state, so a retry cannot create a duplicate travel task.
    try {
      const existing = findExisting(await listHubTodos());
      if (reflectsPreflight(existing)) return "existing";
    } catch {
      // The durable Jarvis reminder remains available; surface an honest retry.
    }
    return "needs_retry";
  }
}

