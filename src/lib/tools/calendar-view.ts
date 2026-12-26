import "server-only";
import { createHash } from "node:crypto";
import { iCloudCalendarConfigured, listICloudEvents, type ICloudCalendar } from "../icloud-calendar";
import { iCloudCalendarApprovalMarker, issueICloudCalendarApproval, type ICloudCalendarApprovalEvent } from "../icloud-calendar-approval.server";
import { lookupGmailBookingsReadOnly, scanGmailBookingConfirmations, type ConfirmedBooking } from "../booking-email";
import type { ToolInvocationContext } from "../tool-invocation-context";
import { exactTravelWorkspace, londonDateStr, londonMs, londonTimeStr, rentalQuery, showWidget } from "./show-results-panel";

// The frosted-glass calendar widget: live iCloud events plus rental
// pickups/returns in one day / week / month view.
export async function calendarView(args: any): Promise<string> {
  const view = ["day", "week", "month"].includes(String(args.view)) ? String(args.view) : "week";
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date ?? "")) ? String(args.date) : londonDateStr(Date.now());
  const anchorMs = londonMs(anchor, "12:00");
  const DAY = 86_400_000;
  let startMs: number, count: number;
  if (view === "day") {
    startMs = anchorMs;
    count = 1;
  } else if (view === "week") {
    const dow = (new Date(anchorMs).getUTCDay() + 6) % 7; // Monday = 0 (close enough at noon London)
    startMs = anchorMs - dow * DAY;
    count = 7;
  } else {
    const [y, mo] = anchor.split("-").map(Number);
    const first = londonMs(`${y}-${String(mo).padStart(2, "0")}-01`, "12:00");
    const dow = (new Date(first).getUTCDay() + 6) % 7;
    startMs = first - dow * DAY;
    const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    count = Math.ceil((dow + daysInMonth) / 7) * 7;
  }
  const stripStart = londonDateStr(startMs);
  const [iCloudEvents, strip] = await Promise.all([
    listICloudEvents(startMs, startMs + count * DAY).catch(() => []),
    rentalQuery("calendar:getCalendarStrip", { accountSlug: null, startDate: stripStart, days: Math.min(count, 30) }),
  ]);
  const byDate: Record<string, any[]> = {};
  for (const e of iCloudEvents) {
    const d = londonDateStr(e.start);
    (byDate[d] ??= []).push({
      title: String(e.title).slice(0, 60),
      time: e.allDay ? "" : londonTimeStr(e.start),
      kind: "event",
      location: e.location ? String(e.location).slice(0, 40) : undefined,
      source: "iCloud",
    });
  }
  const short = (s: string) => String(s || "").split(/[|,]/)[0].split(/\s+/).slice(0, 3).join(" ");
  for (const day of Array.isArray(strip) ? strip : []) {
    const d = day.date ?? day.day ?? "";
    for (const p of day.pickups ?? []) (byDate[d] ??= []).push({ title: `↑ ${short(p.items?.[0]?.name ?? p.imageAlt ?? "pickup")}`, time: p.pickupTime ?? "", kind: "pickup" });
    for (const r of day.returns ?? []) (byDate[d] ??= []).push({ title: `↓ ${short(r.items?.[0]?.name ?? r.imageAlt ?? "return")}`, time: "", kind: "return" });
    if ((day.away ?? []).length) (byDate[d] ??= []).push({ title: `${(day.away ?? []).length} out`, time: "", kind: "away" });
  }
  const anchorMonth = anchor.slice(0, 7);
  const days = Array.from({ length: count }, (_, i) => {
    const ms = startMs + i * DAY;
    const date = londonDateStr(ms);
    return {
      date,
      dow: new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short" }).format(ms),
      inMonth: view !== "month" || date.slice(0, 7) === anchorMonth,
      today: date === londonDateStr(Date.now()),
      events: (byDate[date] ?? []).sort((a, b) => String(a.time).localeCompare(String(b.time))).slice(0, view === "month" ? 3 : 12),
      more: Math.max(0, (byDate[date] ?? []).length - (view === "month" ? 3 : 12)),
    };
  });
  const label =
    view === "day"
      ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long", day: "numeric", month: "long" }).format(anchorMs)
      : view === "week"
        ? `Week of ${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short" }).format(startMs)}`
        : new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", month: "long", year: "numeric" }).format(anchorMs);
  await showWidget({ kind: "calendar", view, anchor, label, days }, `calendar · ${label}`);
  const busyDays = days.filter((d) => d.events.length);
  const spokenBits = busyDays.slice(0, 4).map((d) => `${d.dow} ${d.date.slice(8)}: ${d.events.slice(0, 3).map((e: any) => e.title).join(", ")}`);
  return (
    `Calendar (${label}) is on screen.` +
    (spokenBits.length ? ` Highlights — ${spokenBits.join("; ")}.` : " Nothing scheduled.") +
    " (Speak one short sentence only.)"
  );
}

export function bookingDisplayWhen(booking: ConfirmedBooking): string {
  if (!booking.start) return "date not found";
  try {
    return new Date(booking.start).toLocaleString("en-GB", {
      timeZone: booking.timeZone ?? "UTC",
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: booking.allDay ? undefined : "2-digit",
      minute: booking.allDay ? undefined : "2-digit",
    });
  } catch {
    return new Date(booking.start).toISOString();
  }
}

function bookingBoardItem(booking: ConfirmedBooking) {
  const where = booking.location ? ` · ${booking.location}` : "";
  return {
    type: booking.kind,
    title: booking.title,
    provider: booking.provider,
    when: `${bookingDisplayWhen(booking)}${where}`,
    reference: booking.confirmationCode,
    calendar: Boolean(booking.start),
    location: booking.location,
    sourceUrl: booking.sourceUrl,
  };
}

function bookingSourceDedupeKey(booking: ConfirmedBooking): string {
  return createHash("sha256")
    .update("jarvis-gmail-booking-v1\0")
    .update(booking.id)
    .update("\0")
    .update(booking.marker)
    .digest("hex");
}

export function bookingCalendarSelectionId(booking: ConfirmedBooking): string {
  return `booking-${bookingSourceDedupeKey(booking).slice(0, 16)}`;
}

function bookingCalendarEvent(booking: ConfirmedBooking): ICloudCalendarApprovalEvent | null {
  if (typeof booking.start !== "number" || !Number.isFinite(booking.start)) return null;
  const start = booking.start;
  const end = typeof booking.end === "number" && Number.isFinite(booking.end) && booking.end > start
    ? booking.end
    : start + (booking.allDay ? 86_400_000 : 60 * 60_000);
  const title = String(booking.title || booking.provider || "Confirmed booking").trim().slice(0, 140) || "Confirmed booking";
  const location = booking.location?.trim().slice(0, 140);
  return {
    title,
    start,
    end,
    allDay: booking.allDay,
    ...(location ? { location } : {}),
    notes: `Confirmed ${booking.kind} imported from Gmail.`,
  };
}

export async function bookingsLookup(args: any): Promise<string> {
  const days = Math.max(7, Math.min(730, Math.round(Number(args.days) || 365)));
  const maxResults = Math.max(1, Math.min(40, Math.round(Number(args.max_results) || 20)));
  const query = String(args.query ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const bookings = await lookupGmailBookingsReadOnly({ days, maxResults, search: query || undefined });
  await showWidget({
    kind: "bookings",
    label: `Confirmed bookings · read-only${query ? ` · ${query}` : ""}`,
    calendarAdded: 0,
    readOnly: true,
    items: bookings.map((booking) => ({ ...bookingBoardItem(booking), calendar: false })),
  }, query ? `bookings · ${query.slice(0, 24)}` : "confirmed bookings");
  const located = bookings.filter((booking) => booking.location).length;
  return `Read-only Gmail lookup found ${bookings.length} confirmed booking${bookings.length === 1 ? "" : "s"}${located ? `, including ${located} with a usable address` : ""}. Calendar and trip data were left untouched. Keep the booking board visible and summarise only what Daniel asked for.`;
}

export async function bookingsCheck(args: any, invocationContext?: ToolInvocationContext): Promise<string> {
  const workspaceResult = exactTravelWorkspace(args);
  if (workspaceResult.error) return workspaceResult.error;
  const days = Math.max(7, Math.min(730, Math.round(Number(args.days) || 365)));
  const bookings = await scanGmailBookingConfirmations({ days });
  const syncCalendar = args.sync_calendar === true;
  let tripNote = "";
  let cardThreadId = invocationContext?.threadId;
  const workspace = workspaceResult.workspace;
  if (workspace) {
    const {
      bookingsForTripWindow,
      getTrip,
      normalizeTripCityContexts,
      replaceConfirmedBookings,
      saveTrip,
      setTripCityContextBookingReference,
      verifyTripCityBookingReference,
    } = await import("../travel");
    const tripContext = workspace.storage === "draft"
      ? { storage: "draft" as const, ...(invocationContext?.userMessageId ? { sourceMessageId: invocationContext.userMessageId } : {}) }
      : { storage: "creation" as const };
    const trip = await getTrip(workspace.id, tripContext);
    if (!trip) return `I found ${bookings.length} confirmed booking${bookings.length === 1 ? "" : "s"}, but ${workspace.field} ${workspace.id} was not found.`;
    // An exact saved workspace already has an owner conversation. A later
    // refresh request must not move its booking card into whichever chat
    // happens to invoke the tool after the UI switched.
    cardThreadId = String(trip.doc.threadId ?? "").trim() || cardThreadId;
    const matching = bookingsForTripWindow(bookings, trip.doc.departDate, trip.doc.returnDate);
    const total = replaceConfirmedBookings(trip.doc, matching);
    const checkedAt = Date.now();
    trip.doc.bookingsCheckedAt = checkedAt;
    const cities = normalizeTripCityContexts(trip.doc, checkedAt);
    let verified = 0;
    for (const place of cities) {
      const reference = await verifyTripCityBookingReference({ doc: trip.doc, city: place.city, center: place.center, bookings: matching, now: checkedAt });
      setTripCityContextBookingReference(trip.doc, place.id, reference, checkedAt);
      if (reference) verified++;
    }
    await saveTrip(trip.id, trip.doc, true, tripContext);
    tripNote = ` ${matching.length} matching confirmation${matching.length === 1 ? "" : "s"} refreshed into ${trip.doc.title}'s itinerary (${total} saved; ${verified} city-verified booked-location reference${verified === 1 ? "" : "s"}).`;
  }
  await showWidget({
    kind: "bookings",
    label: `Confirmed bookings · last ${days} days`,
    calendarAdded: 0,
    readOnly: !workspace,
    items: bookings.map(bookingBoardItem),
  }, "confirmed bookings", cardThreadId);
  let calendarNote = " Calendar left untouched.";
  let calendarApprovalMarker = "";
  if (syncCalendar) {
    const importable = bookings.flatMap((booking) => {
      const event = bookingCalendarEvent(booking);
      return event ? [{ booking, event }] : [];
    });
    const requestedBookingId = String(args.booking_id ?? "").trim();
    const selected = requestedBookingId
      ? importable.find(({ booking }) => bookingCalendarSelectionId(booking) === requestedBookingId)
      : importable.length === 1 ? importable[0] : undefined;
    if (requestedBookingId && !selected) {
      calendarNote = " Calendar import was not prepared: that booking selection is not a current dated Gmail confirmation. Nothing was added.";
    } else if (!importable.length) {
      calendarNote = " Calendar import was not prepared because none of these Gmail confirmations has a usable start date. Nothing was added.";
    } else if (!selected) {
      const choices = importable
        .map(({ booking }) => `${bookingCalendarSelectionId(booking)} (${String(booking.title).slice(0, 100)})`)
        .join("; ");
      calendarNote = ` Calendar import needs one explicit booking_id because ${importable.length} dated confirmations are available: ${choices}. Nothing was added.`;
    } else if (!await iCloudCalendarConfigured()) {
      calendarNote = " Calendar import was not prepared because iCloud Calendar is unavailable. Nothing was added.";
    } else {
      try {
        const approval = issueICloudCalendarApproval(selected.event);
        calendarNote = ` Ready for your approval: add Gmail confirmation \"${selected.event.title}\" to iCloud Calendar. Nothing has been added yet; use the protected Approve iCloud event button below within 10 minutes. No invitations or updates will be sent.`;
        calendarApprovalMarker = iCloudCalendarApprovalMarker(approval);
      } catch {
        calendarNote = " Calendar import was not prepared because iCloud Calendar readiness could not be verified. Nothing was added.";
      }
    }
  }
  return `Found ${bookings.length} confirmed booking${bookings.length === 1 ? "" : "s"} in Gmail.${calendarNote}${tripNote} Speak one short summary and leave the full booking board on screen.${calendarApprovalMarker ? `\n${calendarApprovalMarker}` : ""}`;
}

type OfflineMapCalendarStatus = "approval_required" | "needs_connection" | "needs_reconnect";

export type OfflineMapCalendarPlan = { provider: "icloud"; status: OfflineMapCalendarStatus; calendar?: ICloudCalendar };

export type StoredICloudTravelCalendarEvent = {
  calendarUrl: string;
  eventUrl: string;
  etag: string;
  revision: number;
  nonce: string;
};

export type StoredICloudTravelCalendarAttempt = {
  sourceKey: string;
  calendarUrl: string;
  eventUrl: string;
  revision: number;
  nonce: string;
  action: "create" | "update";
  expectedEtag?: string;
  observedEtag?: string;
  recovery?: { revision: number; nonce: string; etag: string };
  missingAt?: number;
};

export function storedICloudTravelCalendarUrl(value: unknown, trailingSlash = false): string | null {
  if (typeof value !== "string" || value.length < 1 || value.length > 2_000 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash
      || (hostname !== "caldav.icloud.com" && !/^p\d+-caldav\.icloud\.com$/.test(hostname))) return null;
    if (trailingSlash && !url.pathname.endsWith("/")) url.pathname = `${url.pathname}/`;
    return url.toString();
  } catch {
    return null;
  }
}

