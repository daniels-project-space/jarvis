import "server-only";
import { convexQuery } from "../context";
import { createHubTodo, hubActionsFailureMessage, listHubTodos, updateHubTodo } from "../hub-actions";
import { iCloudCalendarConfigured, listICloudEvents } from "../icloud-calendar";
import { iCloudCalendarApprovalMarker, issueICloudCalendarApproval, type ICloudCalendarApprovalEvent } from "../icloud-calendar-approval.server";
import { cryptoSparks, fetchMarketData, fetchWeatherData } from "./rental-stats";
import { londonMs, londonTimeStr, rentalQuery, showWidget } from "./show-results-panel";

export async function briefingWidget(): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const currentLocation = await convexQuery("currentState:getActive", {
    key: "profile.current_location",
  }).catch(() => null) as { value?: string } | null;
  const weatherLocation = currentLocation?.value?.trim() || "London";
  const [w, strip, todos, iCloudEvents, markets, sparks] = await Promise.all([
    fetchWeatherData(weatherLocation).catch(() => null),
    rentalQuery("calendar:getCalendarStrip", { accountSlug: null, startDate: today, days: 1 }),
    listHubTodos().catch(() => null),
    listICloudEvents(Date.now() - 60_000, Date.now() + 14 * 86_400_000).catch(() => []),
    fetchMarketData(["bitcoin", "ethereum"], ["GC=F"]).catch(() => []),
    cryptoSparks(),
  ]);
  const short = (x: string) => String(x || "").split(/[|,]/)[0].split(/\s+/).slice(0, 4).join(" ");
  const day0 = Array.isArray(strip) ? strip[0] : null;
  // rentals as a TIMELINE: markers with times + cards
  const rentalMarks: { time: string; kind: string; name: string }[] = [];
  for (const pck of day0?.pickups ?? []) rentalMarks.push({ time: pck.pickupTime || "12:00", kind: "pickup", name: short(pck.items?.[0]?.name ?? pck.imageAlt ?? "item") });
  for (const r of day0?.returns ?? []) rentalMarks.push({ time: r.returnTime || "18:00", kind: "return", name: short(r.items?.[0]?.name ?? r.imageAlt ?? "item") });
  const hubTodosUnavailable = todos === null;
  const open = (Array.isArray(todos) ? todos : []).filter((t: any) => !t.done);
  // Keep the briefing instant and deterministic. The foreground Codex worker
  // supplies any judgement in its spoken summary; this data helper never calls
  // a second model or spends a separate inference credit.
  const picked: { text: string; why: string }[] = open
    .slice()
    .sort((left: any, right: any) =>
      Number(right.priority ?? 0) - Number(left.priority ?? 0) ||
      Number(left.dueAt ?? Number.MAX_SAFE_INTEGER) - Number(right.dueAt ?? Number.MAX_SAFE_INTEGER),
    )
    .slice(0, 6)
    .map((todo: any) => ({
      text: String(todo.text).slice(0, 90),
      why: todo.dueAt ? "due soon" : todo.priority ? "high priority" : "open next action",
    }));
  const now = Date.now();
  const upcoming = [...iCloudEvents]
    .filter((e: any) => (e.start ?? 0) >= now)
    .sort((a: any, b: any) => a.start - b.start)
    .slice(0, 4);
  const widget = {
    kind: "briefing2",
    date: new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }),
    weather: w ? { location: weatherLocation, icon: w.icon, temp: w.temp, desc: w.desc, hours: (w.hours ?? []).slice(0, 8) } : null,
    wealth: null,
    rentals: rentalMarks.sort((a, b) => a.time.localeCompare(b.time)),
    awayCount: (day0?.away ?? []).length,
    todos: picked,
    calendar: upcoming.map((e: any) => ({
      title: String(e.title).slice(0, 60),
      when: new Date(e.start).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) + (e.allDay ? "" : " " + londonTimeStr(e.start)),
    })),
    markets: (markets ?? []).map((r: any) => ({ label: r.label, price: r.price, change: r.change, unit: r.unit, spark: sparks[r.label] })),
  };
  await showWidget(widget, `briefing · ${today}`);
  return (
    `Briefing 2.0 on screen (rentals timeline, tickable day-picks, calendar, markets). ` +
    `Spoken summary material: ${w ? weatherLocation + " " + w.temp + "° " + w.desc : ""}; ${rentalMarks.length} rental movements; top pick: ${picked[0]?.text ?? "none"}.` +
    (hubTodosUnavailable ? " Project Hub to-dos are unavailable until its scoped Jarvis connection is configured." : "") +
    " Speak two short sentences max."
  );
}

export async function todoAdd(args: any): Promise<string> {
  const text = String(args.text ?? "").trim();
  if (!text) return "What should the to-do say?";
  try {
    await createHubTodo({
      text: text.slice(0, 200),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(args.due_date ?? "")) ? londonMs(String(args.due_date), "12:00") : undefined,
      tags: Array.isArray(args.tags) ? args.tags.map(String).slice(0, 4) : ["jarvis"],
    });
  } catch (error) {
    return hubActionsFailureMessage(error);
  }
  try {
    const open = (await listHubTodos()).filter((todo) => !todo.done).length;
    return `Done — "${text}" is now on the hub to-do list (${open} open). Confirm it casually in one line.`;
  } catch {
    // The creation receipt already crossed the exact Hub boundary. A later
    // read only affects the optional count, never whether the to-do exists.
    return `Done — "${text}" is now on the hub to-do list. I could not refresh the open count.`;
  }
}

async function matchTodo(match: string, includeDone: boolean): Promise<{ hit: any | null; note: string }> {
  let todos: any[];
  try {
    todos = await listHubTodos();
  } catch (error) {
    return { hit: null, note: `TOOL FAILED — ${hubActionsFailureMessage(error)}` };
  }
  const pool = includeDone ? todos : todos.filter((t: any) => !t.done);
  const m = match.toLowerCase().trim();
  const hits = pool.filter((t: any) => String(t.text).toLowerCase().includes(m));
  if (hits.length === 1) return { hit: hits[0], note: "" };
  if (hits.length === 0)
    return {
      hit: null,
      note: `TOOL FAILED — nothing changed. No to-do matches "${match}". Tell Daniel honestly. Items: ${pool.slice(0, 8).map((t: any) => `"${t.text}"`).join(", ") || "none"}.`,
    };
  return { hit: null, note: `TOOL DID NOTHING — several match "${match}": ${hits.slice(0, 5).map((t: any) => `"${t.text}"`).join(", ")} — ask Daniel which one.` };
}

export async function todoDone(args: any): Promise<string> {
  const { hit, note } = await matchTodo(String(args.match ?? ""), false);
  if (!hit) return note;
  try {
    await updateHubTodo({ id: hit.id, done: true });
    return `Ticked off: "${hit.text}".`;
  } catch (error) {
    return hubActionsFailureMessage(error);
  }
}

export async function todoRemove(args: any): Promise<string> {
  return "Project Hub's scoped Jarvis connection cannot delete to-dos. Nothing changed; I can mark the item done instead.";
}

export async function calendarAdd(_args: any): Promise<string> {
  return "Calendar changes require protected owner approval, which is unavailable from this tool. Nothing was added.";
}

function addDateDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function isCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isExactLondonDateTime(epochMs: number, date: string, time: string): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(epochMs).map((part) => [part.type, part.value]));
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}` === date && `${hour}:${parts.minute}` === time;
}

type PreparedICloudCalendarEvent = {
  event: ICloudCalendarApprovalEvent;
  date: string;
  time: string | null;
};

function prepareICloudCalendarEvent(args: any): PreparedICloudCalendarEvent | string {
  const title = String(args.title ?? "").trim();
  const date = String(args.date ?? "");
  if (!title || !isCalendarDate(date)) return "I need a title and a real date (YYYY-MM-DD).";
  if (args.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(args.time))) return "I need the start time as HH:MM (24-hour).";
  if (args.end_time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(args.end_time))) return "I need the end time as HH:MM (24-hour).";
  const allDay = !args.time;
  const start = allDay ? londonMs(date, "00:00") : londonMs(date, String(args.time));
  if (!allDay && !isExactLondonDateTime(start, date, String(args.time))) {
    return "That local time does not exist in Europe/London because of the daylight-saving change. Choose another time.";
  }
  let end: number;
  if (allDay) {
    end = londonMs(addDateDays(date, 1), "00:00");
  } else if (args.end_time) {
    let endDate = date;
    end = londonMs(endDate, String(args.end_time));
    if (end <= start) {
      endDate = addDateDays(date, 1);
      end = londonMs(endDate, String(args.end_time));
    }
    if (!isExactLondonDateTime(end, endDate, String(args.end_time))) {
      return "That local end time does not exist in Europe/London because of the daylight-saving change. Choose another time.";
    }
  } else {
    end = start + 60 * 60_000;
  }
  const reminderMinutesBefore = args.reminder_minutes_before == null ? undefined : Number(args.reminder_minutes_before);
  if (reminderMinutesBefore != null && (!Number.isInteger(reminderMinutesBefore) || reminderMinutesBefore < 1 || reminderMinutesBefore > 40_320)) {
    return "The iCloud Calendar popup reminder must be a whole number from 1 to 40320 minutes before the event.";
  }
  return {
    event: {
      title: title.slice(0, 140),
      start,
      end,
      allDay,
      location: args.location ? String(args.location).slice(0, 140) : undefined,
      notes: args.notes ? String(args.notes).slice(0, 500) : undefined,
      reminderMinutesBefore,
    },
    date,
    time: args.time ? String(args.time) : null,
  };
}

export async function iCloudCalendarCreate(args: any): Promise<string> {
  const prepared = prepareICloudCalendarEvent(args);
  if (typeof prepared === "string") return prepared;
  if (!await iCloudCalendarConfigured()) {
    return "iCloud Calendar is not configured in this Jarvis environment, so no approval receipt was created.";
  }
  // A model can prepare an event, but it cannot infer an owner click. The
  // route behind this signed, short-lived receipt is the only CalDAV writer.
  let approval: string;
  try {
    approval = issueICloudCalendarApproval(prepared.event);
  } catch {
    return "iCloud Calendar readiness could not be verified right now, so no approval receipt was created. Try again shortly.";
  }
  return `Ready for your approval: iCloud Calendar event "${prepared.event.title}" on ${prepared.date}${prepared.time ? ` at ${prepared.time}` : " (all day)"}. Nothing has been added yet; use the protected Approve iCloud event button below within 10 minutes. No invitations or updates will be sent.\n${iCloudCalendarApprovalMarker(approval)}`;
}

export async function calendarRemove(_args: any): Promise<string> {
  return "Calendar changes require protected owner approval, which is unavailable from this tool. Nothing was deleted.";
}

