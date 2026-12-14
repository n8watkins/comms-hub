// The settings one line has of its own (line_settings, migration 0024), over the shared ones.
//
// Every per-line setting starts as "Same as all lines": a null column, read through to the shared value. The
// shared ringing hours are owner_settings (ringhours.ts, PUT /api/settings/ringing), the shared meeting rules the
// MEETING_* and window vars (google/config.ts). A line sets its own value for one setting without touching the
// others, and setting it back to null makes it follow the shared value again.
//
// Per line: the receptionist-takes-every-call switch, the ringing schedules and the meeting settings. The number,
// the assistant, the booking calendar and the summary address are columns of `lines` itself (lines.ts), set with
// scripts/line-set.mjs. Everything else (block list, spending limit, retention, contacts, devices) is shared by
// the whole account and has no per-line value.

import type { MeetingRules } from "./google/config";
import { lineById, loadLines } from "./lines";
import { parseRingHours, readRingHours, type RingHours, type RingSchedule, type StoredHours } from "./ringhours";

type Log = (event: string, data?: Record<string, unknown>) => void;

/** The meeting settings a line may set itself. Each missing one is the shared value. */
export interface MeetingOverrides {
  /** Length of a meeting, minutes. */
  minutes?: number;
  /** Free time kept before and after, minutes. */
  bufferMinutes?: number;
  /** Phone or video calls may be offered from start to end, minutes after midnight. */
  callWindow?: [number, number];
  /** In-person meetings, likewise. */
  inPersonWindow?: [number, number];
  /** 1 = Monday ... 7 = Sunday, sorted. */
  days?: number[];
}

export interface LineSettings {
  /** null: same as all lines. */
  takeAll: boolean | null;
  /** null: same as all lines. */
  schedules: RingSchedule[] | null;
  /** null: every meeting setting is the shared one. */
  meetings: MeetingOverrides | null;
  updatedAt: string | null;
}

export const EMPTY_LINE_SETTINGS: LineSettings = Object.freeze({ takeAll: null, schedules: null, meetings: null, updatedAt: null });

interface Row {
  take_all: number | null;
  schedule: string | null;
  meetings: string | null;
  updated_at: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** One line's own settings; all null when it has none. Throws when D1 cannot be read or the row is damaged. */
export async function readLineSettings(db: D1Database, lineId: string): Promise<LineSettings> {
  const row = await db.prepare("SELECT take_all, schedule, meetings, updated_at FROM line_settings WHERE line_id = ?1").bind(lineId).first<Row>();
  if (!row) return EMPTY_LINE_SETTINGS;
  let schedules: RingSchedule[] | null = null;
  if (row.schedule !== null) {
    const value: unknown = JSON.parse(row.schedule);
    const parsed = parseRingHours({ takeAll: false, schedules: isRecord(value) ? value.schedules : value });
    if (!parsed.ok) throw new Error(`line_settings row is not valid: ${parsed.message}`);
    schedules = parsed.hours.schedules;
  }
  let meetings: MeetingOverrides | null = null;
  if (row.meetings !== null) {
    const parsed = parseMeetingOverrides(JSON.parse(row.meetings));
    if (!parsed.ok) throw new Error(`line_settings row is not valid: ${parsed.message}`);
    meetings = parsed.value;
  }
  return { takeAll: row.take_all === null ? null : row.take_all === 1, schedules, meetings, updatedAt: row.updated_at };
}

/** Saves one line's own ringing settings; null for either means "same as all lines". The meetings are kept. */
export async function writeLineRinging(db: D1Database, lineId: string, takeAll: boolean | null, schedules: RingSchedule[] | null, now: Date = new Date()): Promise<void> {
  await db
    .prepare(
      `INSERT INTO line_settings (line_id, take_all, schedule, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(line_id) DO UPDATE SET take_all = excluded.take_all, schedule = excluded.schedule, updated_at = excluded.updated_at`,
    )
    .bind(lineId, takeAll === null ? null : takeAll ? 1 : 0, schedules === null ? null : JSON.stringify({ schedules }), now.toISOString())
    .run();
}

/** Saves one line's own meeting settings; null means "same as all lines". The ringing settings are kept. */
export async function writeLineMeetings(db: D1Database, lineId: string, meetings: MeetingOverrides | null, now: Date = new Date()): Promise<void> {
  const value = meetings && Object.keys(meetings).length > 0 ? JSON.stringify(meetings) : null;
  await db
    .prepare(
      `INSERT INTO line_settings (line_id, meetings, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(line_id) DO UPDATE SET meetings = excluded.meetings, updated_at = excluded.updated_at`,
    )
    .bind(lineId, value, now.toISOString())
    .run();
}

// -- Ringing --------------------------------------------------------------------------------------

/**
 * The hours that decide a call on this line: the shared ones with this line's own values on top. Null when neither
 * the owner nor the line saved anything (the environment variables then decide, as before lines existed).
 * `fallback` is what the shared hours are when nothing shared was saved (the server's quiet hours as a schedule).
 */
export function effectiveHours(shared: StoredHours | null, own: LineSettings, fallback: RingHours): RingHours | null {
  if (own.takeAll === null && own.schedules === null) return shared?.hours ?? null;
  const base = shared?.hours ?? fallback;
  return { takeAll: own.takeAll ?? base.takeAll, schedules: own.schedules ?? base.schedules };
}

/** The hours for a call on this line, or null (the environment decides); a failed read is logged and gives null. */
export async function readHoursForLine(db: D1Database, lineId: string, fallback: RingHours, log: Log): Promise<RingHours | null> {
  try {
    const [shared, own] = await Promise.all([readRingHours(db), readLineSettings(db, lineId)]);
    return effectiveHours(shared, own, fallback);
  } catch (error) {
    log("ring_hours_read_failed", { message: String(error) });
    return null;
  }
}

// -- Meetings -------------------------------------------------------------------------------------

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const DAY = 24 * 60;
const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function parseWindow(value: unknown, label: string): Parsed<[number, number]> {
  if (!Array.isArray(value) || value.length !== 2 || !isInt(value[0]) || !isInt(value[1])) {
    return { ok: false, message: `${label} must be two whole-minute times, start and end.` };
  }
  const [start, end] = value as [number, number];
  if (start < 0 || end > DAY || start >= end) return { ok: false, message: `${label} must start before it ends, within one day.` };
  return { ok: true, value: [start, end] };
}

/**
 * Checks a line's meeting settings strictly: an object with any of minutes (5 to 240), bufferMinutes (0 to 120),
 * callWindow and inPersonWindow ([start, end] in minutes after midnight) and days (1 Monday to 7 Sunday).
 */
export function parseMeetingOverrides(value: unknown): Parsed<MeetingOverrides> {
  if (!isRecord(value)) return { ok: false, message: "The meeting settings must be an object." };
  const { minutes, bufferMinutes, callWindow, inPersonWindow, days, ...extra } = value;
  if (Object.keys(extra).length > 0) return { ok: false, message: "The meeting settings have unknown fields." };
  const out: MeetingOverrides = {};
  if (minutes !== undefined) {
    if (!isInt(minutes) || minutes < 5 || minutes > 240) return { ok: false, message: "The meeting length must be 5 to 240 minutes." };
    out.minutes = minutes;
  }
  if (bufferMinutes !== undefined) {
    if (!isInt(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 120) return { ok: false, message: "The time kept free must be 0 to 120 minutes." };
    out.bufferMinutes = bufferMinutes;
  }
  if (callWindow !== undefined) {
    const w = parseWindow(callWindow, "The call window");
    if (!w.ok) return w;
    out.callWindow = w.value;
  }
  if (inPersonWindow !== undefined) {
    const w = parseWindow(inPersonWindow, "The in-person window");
    if (!w.ok) return w;
    out.inPersonWindow = w.value;
  }
  if (days !== undefined) {
    if (!Array.isArray(days) || days.length === 0 || !days.every((d) => isInt(d) && d >= 1 && d <= 7)) {
      return { ok: false, message: "The meeting days must list at least one day, 1 (Monday) to 7 (Sunday)." };
    }
    const sorted = [...new Set(days as number[])].sort((a, b) => a - b);
    if (sorted.length !== days.length) return { ok: false, message: "The meeting days list a day twice." };
    out.days = sorted;
  }
  return { ok: true, value: out };
}

/** The meeting rules for a call on this line (null: the default line), read from the database. Throws on a read error. */
export async function meetingRulesForLine(db: D1Database, shared: MeetingRules, lineId: string | null, log?: Log): Promise<MeetingRules> {
  const lines = await loadLines(db, log);
  const line = lineById(lines, lineId);
  const own = await readLineSettings(db, line.id);
  return rulesForLine(
    shared,
    own.meetings,
    line.bookingCalendarId,
    lines.map((l) => l.bookingCalendarId),
  );
}

/**
 * The meeting rules on one line: the shared rules with the line's own settings on top, holds written to the line's
 * booking calendar, and the busy times of every line's calendar counted (the owner is one person, so a meeting on
 * either business blocks the other). `bookingCalendarIds` are the booking calendars of all lines (null entries
 * mean the shared calendar).
 */
export function rulesForLine(
  shared: MeetingRules,
  own: MeetingOverrides | null,
  bookingCalendarId: string | null,
  bookingCalendarIds: ReadonlyArray<string | null>,
): MeetingRules {
  const calendarId = bookingCalendarId ?? shared.calendarId;
  const busy: string[] = [calendarId];
  for (const id of [...bookingCalendarIds.map((c) => c ?? shared.calendarId), ...shared.busyCalendarIds]) {
    if (!busy.includes(id)) busy.push(id);
  }
  return {
    ...shared,
    slotMinutes: own?.minutes ?? shared.slotMinutes,
    bufferMinutes: own?.bufferMinutes ?? shared.bufferMinutes,
    callStart: own?.callWindow?.[0] ?? shared.callStart,
    callEnd: own?.callWindow?.[1] ?? shared.callEnd,
    inPersonStart: own?.inPersonWindow?.[0] ?? shared.inPersonStart,
    inPersonEnd: own?.inPersonWindow?.[1] ?? shared.inPersonEnd,
    days: own?.days ?? shared.days,
    calendarId,
    busyCalendarIds: busy,
  };
}
