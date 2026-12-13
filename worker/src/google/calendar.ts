// Google Calendar: the owner's open times from free/busy, and the events behind a booking.
//
// find_times never reads an event: it asks free/busy, which returns only busy ranges, and the scope
// requested (calendar.freebusy) could not read more. Titles and details of what the owner is busy
// with therefore never reach this code, let alone the assistant.

import { GoogleError, type GoogleClient } from "./client";
import type { MeetingRules } from "./config";
import {
  addDays,
  dayBefore,
  dayOf,
  sameDay,
  spokenSlot,
  weekdayFromName,
  weekdayOfDay,
  zonedTimeToUtc,
  type CalendarDay,
} from "./time";

const CALENDAR = "https://www.googleapis.com/calendar/v3";

/** Never more than this many slots in one answer. */
export const MAX_SLOTS = 3;

export type MeetingKind = "call" | "in_person";

export interface Busy {
  start: number;
  end: number;
}

export interface Slot {
  startMs: number;
  endMs: number;
  /** "Thursday at 9:30 AM", ready to read aloud. */
  spoken: string;
}

function windowFor(rules: MeetingRules, kind: MeetingKind): { start: number; end: number } {
  return kind === "call" ? { start: rules.callStart, end: rules.callEnd } : { start: rules.inPersonStart, end: rules.inPersonEnd };
}

/** The start times (ms) the rules allow on one day, ignoring the calendar. */
export function candidateStarts(rules: MeetingRules, kind: MeetingKind, day: CalendarDay): number[] {
  if (!rules.days.includes(weekdayOfDay(day))) return [];
  const w = windowFor(rules, kind);
  const out: number[] = [];
  for (let m = w.start; m + rules.slotMinutes <= w.end; m += rules.slotMinutes) {
    out.push(zonedTimeToUtc(day.year, day.month, day.day, Math.floor(m / 60), m % 60, rules.timeZone));
  }
  return out;
}

/** True when [start, end) plus the buffer on both sides touches no busy range. */
export function isOpen(rules: MeetingRules, busy: readonly Busy[], startMs: number): boolean {
  const end = startMs + rules.slotMinutes * 60_000;
  const buffer = rules.bufferMinutes * 60_000;
  return !busy.some((b) => b.start < end + buffer && b.end > startMs - buffer);
}

/** The first day that may be offered. */
export function firstDay(rules: MeetingRules, nowMs: number): CalendarDay {
  return addDays(dayOf(nowMs, rules.timeZone), rules.earliestDaysAhead);
}

/** The last day that may be offered or held: today plus the look-ahead. */
export function lastDay(rules: MeetingRules, nowMs: number): CalendarDay {
  return addDays(dayOf(nowMs, rules.timeZone), rules.horizonDays);
}

/** The range free/busy must cover for a search. */
export function searchRange(rules: MeetingRules, nowMs: number, preferred: CalendarDay | null): { from: number; to: number } {
  const first = firstDay(rules, nowMs);
  const begin = preferred && !dayBefore(preferred, first) ? preferred : first;
  const last = addDays(lastDay(rules, nowMs), 1);
  return {
    from: zonedTimeToUtc(begin.year, begin.month, begin.day, 0, 0, rules.timeZone),
    to: zonedTimeToUtc(last.year, last.month, last.day, 0, 0, rules.timeZone),
  };
}

/**
 * Up to `max` open slots. With a preferred day, that day's earliest open slots come first, then later
 * days. Without one, the earliest open slot of each of the next days with room, so the caller hears a spread.
 */
export function findSlots(
  rules: MeetingRules,
  kind: MeetingKind,
  busy: readonly Busy[],
  nowMs: number,
  preferred: CalendarDay | null,
  max = MAX_SLOTS,
): Slot[] {
  const first = firstDay(rules, nowMs);
  const start = preferred && !dayBefore(preferred, first) ? preferred : first;
  const out: Slot[] = [];
  const make = (startMs: number): Slot => ({
    startMs,
    endMs: startMs + rules.slotMinutes * 60_000,
    spoken: spokenSlot(startMs, nowMs, rules.timeZone),
  });
  const limit = lastDay(rules, nowMs);
  for (let offset = 0; out.length < max; offset++) {
    const day = addDays(start, offset);
    if (dayBefore(limit, day)) break;
    const open = candidateStarts(rules, kind, day).filter((s) => s > nowMs && isOpen(rules, busy, s));
    if (open.length === 0) continue;
    if (preferred && offset === 0 && sameDay(day, preferred)) out.push(...open.slice(0, max - out.length).map(make));
    else out.push(make(open[0] as number));
  }
  return out.slice(0, max);
}

/** Reads what the assistant passed as the preferred day: YYYY-MM-DD, a weekday name, or "tomorrow". */
export function parsePreferredDay(value: unknown, rules: MeetingRules, nowMs: number): CalendarDay | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v === "") return null;
  const today = dayOf(nowMs, rules.timeZone);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (iso) {
    const day = { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
    const check = new Date(Date.UTC(day.year, day.month - 1, day.day));
    return check.getUTCMonth() === day.month - 1 && check.getUTCDate() === day.day ? day : null;
  }
  if (v === "tomorrow") return addDays(today, 1);
  const name = v.replace(/^(next|this|on)\s+/, "");
  const weekday = weekdayFromName(name);
  if (weekday) {
    // The next such day after today.
    for (let i = 1; i <= 7; i++) {
      const day = addDays(today, i);
      if (weekdayOfDay(day) === weekday) return day;
    }
  }
  return null;
}

// -- Google calls -----------------------------------------------------------------------------------

interface FreeBusyResponse {
  calendars?: Record<string, { busy?: Array<{ start?: string; end?: string }>; errors?: Array<{ reason?: string }> }>;
}

/** Google answers at most this many calendars in one free/busy request (calendarExpansionMax). */
export const MAX_BUSY_CALENDARS = 50;

/**
 * Busy ranges from every listed calendar, merged, in one free/busy request. Position 1 is the first id in
 * `calendarIds`. If any calendar is missing from the answer or reports an error, this throws (so the
 * caller offers no times, never wrong ones), and the message names the failed positions, never an id.
 */
export async function freeBusy(google: GoogleClient, calendarIds: readonly string[], fromMs: number, toMs: number, timeZone: string): Promise<Busy[]> {
  if (calendarIds.length === 0 || calendarIds.length > MAX_BUSY_CALENDARS) {
    throw new GoogleError(`free/busy needs between 1 and ${MAX_BUSY_CALENDARS} calendars, not ${calendarIds.length}`, null);
  }
  const data = await google.json<FreeBusyResponse>("POST", `${CALENDAR}/freeBusy`, {
    timeMin: new Date(fromMs).toISOString(),
    timeMax: new Date(toMs).toISOString(),
    timeZone,
    items: calendarIds.map((id) => ({ id })),
  });
  const failed: number[] = [];
  const busy: Busy[] = [];
  calendarIds.forEach((id, index) => {
    const calendar = data?.calendars?.[id];
    if (!calendar || (calendar.errors && calendar.errors.length > 0)) {
      failed.push(index + 1);
      return;
    }
    for (const b of calendar.busy ?? []) {
      const start = Date.parse(b.start ?? "");
      const end = Date.parse(b.end ?? "");
      if (!Number.isNaN(start) && !Number.isNaN(end)) busy.push({ start, end });
    }
  });
  if (failed.length > 0) {
    throw new GoogleError(`free/busy was not available for calendar position ${failed.join(", ")} of ${calendarIds.length} (position 1 is the events calendar)`, null);
  }
  return busy;
}

const eventsUrl = (calendarId: string): string => `${CALENDAR}/calendars/${encodeURIComponent(calendarId)}/events`;

function wallTime(ms: number, timeZone: string): { dateTime: string; timeZone: string } {
  return { dateTime: new Date(ms).toISOString(), timeZone };
}

export interface HoldDetails {
  bookingId: string;
  guestName: string;
  kindLabel: string;
  reason: string;
  startMs: number;
  endMs: number;
}

/**
 * A tentative event with no guests and no notifications: the owner's calendar shows the time as taken.
 * It is written to rules.calendarId; the caller stores that id on the booking for every later change.
 */
export async function createHoldEvent(google: GoogleClient, rules: MeetingRules, hold: HoldDetails): Promise<string> {
  const event = await google.json<{ id?: string }>("POST", `${eventsUrl(rules.calendarId)}?sendUpdates=none`, {
    summary: `HOLD: ${hold.guestName} (${hold.kindLabel})`,
    description: `Pending your confirmation. Confirm or decline from the summary email.\nReason: ${hold.reason}`,
    status: "tentative",
    transparency: "opaque",
    start: wallTime(hold.startMs, rules.timeZone),
    end: wallTime(hold.endMs, rules.timeZone),
    reminders: { useDefault: false },
    extendedProperties: { private: { commsHubBooking: hold.bookingId } },
  });
  if (!event?.id) throw new GoogleError("the hold was not created", null);
  return event.id;
}

export interface ConfirmDetails extends HoldDetails {
  eventId: string;
  guestEmail: string;
  kind: MeetingKind;
}

/**
 * Turns the hold into a real event: confirmed, the guest invited by Google (sendUpdates=all), and for a
 * call a Google Meet link created with it (conferenceData.createRequest + conferenceDataVersion=1).
 */
export async function confirmEvent(google: GoogleClient, rules: MeetingRules, calendarId: string, c: ConfirmDetails): Promise<void> {
  const body: Record<string, unknown> = {
    summary: `${c.kind === "call" ? "Call" : "Meeting"} with ${c.guestName}`,
    description: `Reason: ${c.reason}`,
    status: "confirmed",
    attendees: [{ email: c.guestEmail, displayName: c.guestName }],
    reminders: { useDefault: true },
  };
  if (c.kind === "call") {
    body.conferenceData = { createRequest: { requestId: `hub-${c.bookingId}`, conferenceSolutionKey: { type: "hangoutsMeet" } } };
  }
  await google.json("PATCH", `${eventsUrl(calendarId)}/${encodeURIComponent(c.eventId)}?conferenceDataVersion=1&sendUpdates=all`, body);
}

/**
 * Moves an event to a new time without telling anyone (sendUpdates=none): the owner tells the guest himself.
 * Returns false when the event no longer exists (404 or 410), so the caller can say so.
 */
export async function moveEvent(google: GoogleClient, rules: MeetingRules, calendarId: string, eventId: string, startMs: number, endMs: number): Promise<boolean> {
  try {
    await google.json("PATCH", `${eventsUrl(calendarId)}/${encodeURIComponent(eventId)}?sendUpdates=none`, {
      start: wallTime(startMs, rules.timeZone),
      end: wallTime(endMs, rules.timeZone),
    });
    return true;
  } catch (error) {
    if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) return false;
    throw error;
  }
}

/** Deletes an event without telling anyone. A missing event counts as deleted. */
export async function deleteEvent(google: GoogleClient, rules: MeetingRules, calendarId: string, eventId: string): Promise<void> {
  try {
    await google.json("DELETE", `${eventsUrl(calendarId)}/${encodeURIComponent(eventId)}?sendUpdates=none`);
  } catch (error) {
    if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) return;
    throw error;
  }
}

