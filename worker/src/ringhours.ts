// The owner's ringing hours, set from the Android app instead of by a deploy.
//
// One row in D1 (owner_settings, migration 0016) holds the switch "the receptionist takes everything" (takeAll)
// and a list of named schedules, such as "Weekdays, 9 AM to 5 PM". Each schedule has the days it starts on, a
// start and an end time, and its own on/off switch. A call rings the owner only inside an enabled schedule;
// anywhere else it goes to the receptionist, exactly as it does during quiet hours. Schedules may overlap (any
// one of them rings) and may cross midnight: 10 PM to 2 AM on Friday rings from Friday 22:00 to Saturday 02:00.
// Times are minutes after midnight in America/Los_Angeles, the wall clock, so 9:00 to 17:00 stays 9:00 to 17:00
// on the days the clocks change. With no row, the environment variables (QUIET_START, QUIET_END) decide as before.
// The environment RING_MODE `off` and DND `on` always win over this.
//
// The schedule column is JSON. It held seven lists of ring windows before schedules existed (the first app
// builds still send that shape); such a value is still read and accepted, and turned into schedules.

import { TIME_ZONE } from "./limits";
import { clock, DEFAULT_QUIET_END, DEFAULT_QUIET_START, type RingConfig } from "./ring";

export const MAX_WINDOWS_PER_DAY = 4;
/** Enough for any week of the older shape (seven days of four windows) to turn into schedules. */
export const MAX_SCHEDULES = 28;
export const MAX_NAME_LENGTH = 40;
export const DAY_MINUTES = 24 * 60;
/** Index 0 is Monday, 6 is Sunday. */
export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
/** The name of the one schedule offered before anything is saved, and of a converted older week with one window. */
export const DEFAULT_SCHEDULE_NAME = "Ring me";

/** A ring window within one day: minutes after midnight, `start` inclusive, `end` exclusive (1440 is midnight at its end). */
export interface RingWindow {
  start: number;
  end: number;
}

/**
 * One named schedule. `days` are the days it starts on (0 Monday to 6 Sunday, sorted, at least one). `start` is
 * 0 to 1439 and `end` 1 to 1440; an `end` at or before `start` means the schedule runs past midnight into the next day.
 */
export interface RingSchedule {
  id: string;
  name: string;
  days: number[];
  start: number;
  end: number;
  enabled: boolean;
}

export interface RingHours {
  takeAll: boolean;
  schedules: RingSchedule[];
}

export type RingReason = "off" | "dnd" | "take_all" | "in_hours" | "outside_hours" | "quiet_hours" | "open_hours";

export interface RingDecision {
  rings: boolean;
  reason: RingReason;
}

type Log = (event: string, data?: Record<string, unknown>) => void;

// -- Schedules as ring windows --------------------------------------------------------------------------

/** Whether a schedule runs past midnight into the next day. */
export function crossesMidnight(schedule: Pick<RingSchedule, "start" | "end">): boolean {
  return schedule.end <= schedule.start;
}

/** Sorts windows and joins the ones that overlap or touch. */
function merged(windows: RingWindow[]): RingWindow[] {
  const sorted = [...windows].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: RingWindow[] = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else out.push({ ...w });
  }
  return out;
}

/**
 * The ring windows of each weekday (Monday first) that the enabled schedules add up to. A schedule that crosses
 * midnight gives its day the time up to midnight and the following day the time after it (Sunday into Monday).
 */
export function windowsFor(schedules: RingSchedule[]): RingWindow[][] {
  const days: RingWindow[][] = Array.from({ length: 7 }, () => []);
  for (const s of schedules) {
    if (!s.enabled) continue;
    for (const d of s.days) {
      if (crossesMidnight(s)) {
        days[d]?.push({ start: s.start, end: DAY_MINUTES });
        if (s.end > 0) days[(d + 1) % 7]?.push({ start: 0, end: s.end });
      } else {
        days[d]?.push({ start: s.start, end: s.end });
      }
    }
  }
  return days.map(merged);
}

/**
 * The older week of ring windows as schedules: one schedule per distinct window, on the days that have it,
 * earliest first. A single window is called "Ring me"; several are "Hours 1", "Hours 2" and so on.
 */
export function schedulesFromDays(days: RingWindow[][]): RingSchedule[] {
  const groups = new Map<string, { start: number; end: number; days: number[] }>();
  days.forEach((windows, d) => {
    for (const w of windows) {
      const key = `${w.start}-${w.end}`;
      const group = groups.get(key) ?? { start: w.start, end: w.end, days: [] };
      group.days.push(d);
      groups.set(key, group);
    }
  });
  const sorted = [...groups.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  return sorted.map((g, i) => ({
    id: `s${i + 1}`,
    name: sorted.length === 1 ? DEFAULT_SCHEDULE_NAME : `Hours ${i + 1}`,
    days: g.days,
    start: g.start,
    end: g.end,
    enabled: true,
  }));
}

// -- Validation -----------------------------------------------------------------------------------

export type ParseResult = { ok: true; hours: RingHours } | { ok: false; message: string };
type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

const isMinute = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The older shape: seven days, Monday first, each up to four ring windows that do not overlap. */
function parseDays(days: unknown): Parsed<RingWindow[][]> {
  if (!Array.isArray(days) || days.length !== 7) return { ok: false, message: "days must list all seven days, Monday first." };
  const out: RingWindow[][] = [];
  for (let d = 0; d < 7; d += 1) {
    const day = (days as unknown[])[d];
    const name = DAY_NAMES[d];
    if (!Array.isArray(day)) return { ok: false, message: `${name} must be a list of ring windows.` };
    if (day.length > MAX_WINDOWS_PER_DAY) return { ok: false, message: `${name} has more than ${MAX_WINDOWS_PER_DAY} ring windows.` };
    const windows: RingWindow[] = [];
    for (const raw of day as unknown[]) {
      if (!isRecord(raw)) return { ok: false, message: `${name} has a ring window that is not valid.` };
      const { start, end, ...extra } = raw;
      if (Object.keys(extra).length > 0) return { ok: false, message: `${name} has a ring window with unknown fields.` };
      if (!isMinute(start) || !isMinute(end)) return { ok: false, message: `${name} has a ring window without whole-minute times.` };
      if (start < 0 || end > DAY_MINUTES || start > DAY_MINUTES) return { ok: false, message: `${name} has a ring window outside the day.` };
      if (start >= end) return { ok: false, message: `${name} has a ring window that does not start before it ends.` };
      windows.push({ start, end });
    }
    windows.sort((a, b) => a.start - b.start);
    for (let i = 1; i < windows.length; i += 1) {
      if ((windows[i]?.start ?? 0) < (windows[i - 1]?.end ?? 0)) return { ok: false, message: `${name} has ring windows that overlap.` };
    }
    out.push(windows);
  }
  return { ok: true, value: out };
}

function parseSchedule(raw: unknown, n: number): Parsed<RingSchedule> {
  const label = `Schedule ${n}`;
  if (!isRecord(raw)) return { ok: false, message: `${label} is not valid.` };
  const { id, name, days, start, end, enabled, ...extra } = raw;
  if (Object.keys(extra).length > 0) return { ok: false, message: `${label} has unknown fields.` };
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return { ok: false, message: `${label} needs an id of letters, digits, - or _.` };
  if (typeof name !== "string" || name.trim().length === 0) return { ok: false, message: `${label} needs a name.` };
  const trimmed = name.trim();
  if (trimmed.length > MAX_NAME_LENGTH) return { ok: false, message: `${label} has a name longer than ${MAX_NAME_LENGTH} characters.` };
  if (typeof enabled !== "boolean") return { ok: false, message: `${label}: enabled must be true or false.` };
  if (!Array.isArray(days) || days.length === 0) return { ok: false, message: `"${trimmed}" needs at least one day.` };
  if (!days.every((d) => isMinute(d) && d >= 0 && d <= 6)) return { ok: false, message: `"${trimmed}" has a day that is not 0 (Monday) to 6 (Sunday).` };
  const sortedDays = [...new Set(days as number[])].sort((a, b) => a - b);
  if (sortedDays.length !== days.length) return { ok: false, message: `"${trimmed}" lists a day twice.` };
  if (!isMinute(start) || !isMinute(end)) return { ok: false, message: `"${trimmed}" needs whole-minute times.` };
  if (start < 0 || start >= DAY_MINUTES) return { ok: false, message: `"${trimmed}" starts outside the day.` };
  if (end < 1 || end > DAY_MINUTES) return { ok: false, message: `"${trimmed}" ends outside the day.` };
  if (start === end) return { ok: false, message: `"${trimmed}" ends when it starts.` };
  return { ok: true, value: { id, name: trimmed, days: sortedDays, start, end, enabled } };
}

function parseSchedules(list: unknown): Parsed<RingSchedule[]> {
  if (!Array.isArray(list)) return { ok: false, message: "schedules must be a list." };
  if (list.length > MAX_SCHEDULES) return { ok: false, message: `There can be at most ${MAX_SCHEDULES} schedules.` };
  const out: RingSchedule[] = [];
  const ids = new Set<string>();
  for (let i = 0; i < list.length; i += 1) {
    const parsed = parseSchedule((list as unknown[])[i], i + 1);
    if (!parsed.ok) return parsed;
    if (ids.has(parsed.value.id)) return { ok: false, message: `Two schedules share the id ${parsed.value.id}.` };
    ids.add(parsed.value.id);
    out.push(parsed.value);
  }
  return { ok: true, value: out };
}

/**
 * Checks a request body strictly: `{takeAll, schedules}`, or the older `{takeAll, days}` that the first app builds
 * send, which is turned into schedules. Schedules keep their order; names are trimmed and days sorted. The message
 * is one plain sentence.
 */
export function parseRingHours(body: Record<string, unknown> | null): ParseResult {
  if (!body) return { ok: false, message: "Send the settings as a small JSON object." };
  if (typeof body.takeAll !== "boolean") return { ok: false, message: "takeAll must be true or false." };
  const hasSchedules = "schedules" in body;
  const hasDays = "days" in body;
  if (hasSchedules && hasDays) return { ok: false, message: "Send schedules or days, not both." };
  if (hasDays) {
    const days = parseDays(body.days);
    return days.ok ? { ok: true, hours: { takeAll: body.takeAll, schedules: schedulesFromDays(days.value) } } : days;
  }
  const schedules = parseSchedules(body.schedules);
  return schedules.ok ? { ok: true, hours: { takeAll: body.takeAll, schedules: schedules.value } } : schedules;
}

// -- The decision ---------------------------------------------------------------------------------

const WEEKDAYS: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const clockFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** The Los Angeles weekday (0 Monday to 6 Sunday) and minute of the day at an instant. */
export function localMoment(now: Date): { day: number; minute: number } {
  const parts = Object.fromEntries(clockFormatter.formatToParts(now).map((p) => [p.type, p.value]));
  return { day: WEEKDAYS[parts.weekday ?? ""] ?? 0, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Whether the owner's own hours let a call ring him now. Environment switches are not looked at here. */
export function decideWithHours(hours: RingHours, now: Date): RingDecision {
  if (hours.takeAll) return { rings: false, reason: "take_all" };
  const { day, minute } = localMoment(now);
  const inside = (windowsFor(hours.schedules)[day] ?? []).some((w) => minute >= w.start && minute < w.end);
  return inside ? { rings: true, reason: "in_hours" } : { rings: false, reason: "outside_hours" };
}

// -- The environment's quiet hours as a schedule -----------------------------------------------------

/** The quiet hours turned around: one schedule, every day, from the end of the quiet hours to their start. */
function quietSchedule(quietStart: number, quietEnd: number): RingSchedule {
  const allDay = quietStart === quietEnd;
  return {
    id: "default",
    name: DEFAULT_SCHEDULE_NAME,
    days: [0, 1, 2, 3, 4, 5, 6],
    start: allDay ? 0 : quietEnd,
    end: allDay || quietStart === 0 ? DAY_MINUTES : quietStart,
    enabled: true,
  };
}

/** The ring windows that the environment quiet hours leave open each day. */
export function windowsFromQuiet(quietStart: number, quietEnd: number): RingWindow[] {
  return windowsFor([quietSchedule(quietStart, quietEnd)])[0] ?? [];
}

/** What the app shows before anything is saved: the server's quiet hours as one "Ring me" schedule, every day. */
export function defaultHours(config: Pick<RingConfig, "quietStart" | "quietEnd">): RingHours {
  return { takeAll: false, schedules: [quietSchedule(config.quietStart, config.quietEnd)] };
}

/** The ring settings for the API when the environment variables are all that exist. */
export function envQuiet(env: { QUIET_START?: string; QUIET_END?: string }, log: Log): { quietStart: number; quietEnd: number } {
  return {
    quietStart: clock(env.QUIET_START, DEFAULT_QUIET_START, "QUIET_START", log),
    quietEnd: clock(env.QUIET_END, DEFAULT_QUIET_END, "QUIET_END", log),
  };
}

// -- Storage --------------------------------------------------------------------------------------

interface Row {
  take_all: number;
  schedule: string;
  updated_at: string;
}

export interface StoredHours {
  hours: RingHours;
  updatedAt: string;
}

/**
 * The saved hours, or null when nothing was ever saved. The schedule column holds `{"schedules": [...]}`, or the
 * older seven lists of windows, which are turned into schedules. Throws when D1 cannot be read or the row is damaged.
 */
export async function readRingHours(db: D1Database): Promise<StoredHours | null> {
  const row = await db.prepare("SELECT take_all, schedule, updated_at FROM owner_settings WHERE id = 1").first<Row>();
  if (!row) return null;
  const value: unknown = JSON.parse(row.schedule);
  const takeAll = row.take_all === 1;
  const parsed: ParseResult = Array.isArray(value)
    ? parseRingHours({ takeAll, days: value })
    : isRecord(value)
      ? parseRingHours({ takeAll, schedules: value.schedules })
      : { ok: false, message: "the schedule is not a list or an object" };
  if (!parsed.ok) throw new Error(`owner_settings row is not valid: ${parsed.message}`);
  return { hours: parsed.hours, updatedAt: row.updated_at };
}

export async function writeRingHours(db: D1Database, hours: RingHours, now: Date = new Date()): Promise<StoredHours> {
  const updatedAt = now.toISOString();
  await db
    .prepare(
      "INSERT INTO owner_settings (id, take_all, schedule, updated_at) VALUES (1, ?1, ?2, ?3) " +
        "ON CONFLICT(id) DO UPDATE SET take_all = excluded.take_all, schedule = excluded.schedule, updated_at = excluded.updated_at",
    )
    .bind(hours.takeAll ? 1 : 0, JSON.stringify({ schedules: hours.schedules }), updatedAt)
    .run();
  return { hours, updatedAt };
}

/** The saved hours for a call, or null (the environment decides) when none exist or D1 cannot be read; a failed read is logged. */
export async function readRingHoursForCall(db: D1Database, log: Log): Promise<RingHours | null> {
  try {
    return (await readRingHours(db))?.hours ?? null;
  } catch (error) {
    log("ring_hours_read_failed", { message: String(error) });
    return null;
  }
}

// -- What the API says ------------------------------------------------------------------------------

const MESSAGES: Record<RingReason, string> = {
  off: "Ringing is switched off on the server, so the receptionist takes every call.",
  dnd: "Do not disturb is on at the server, so the receptionist takes every call.",
  take_all: "The receptionist is taking calls: you turned this on.",
  in_hours: "Ringing you now.",
  outside_hours: "The receptionist is taking calls: outside your hours.",
  quiet_hours: "The receptionist is taking calls: it is inside the server's quiet hours.",
  open_hours: "Ringing you now.",
};

export interface RingHoursView {
  takeAll: boolean;
  schedules: RingSchedule[];
  /** The ring windows of each weekday that the enabled schedules add up to, Monday first (read by the first app builds). */
  days: RingWindow[][];
  /** True once the owner saved something; false while the server's own settings decide. */
  saved: boolean;
  updatedAt: string | null;
  ringsNow: boolean;
  reason: RingReason;
  message: string;
}

/** The answer of GET and PUT /api/settings/ringing. */
export function ringHoursView(config: RingConfig, stored: StoredHours | null, now: Date): RingHoursView {
  const hours = stored?.hours ?? defaultHours(config);
  let decision: RingDecision;
  if (config.mode === "off") decision = { rings: false, reason: "off" };
  else if (config.dnd) decision = { rings: false, reason: "dnd" };
  else decision = decideWithHours(hours, now);
  const reason: RingReason = !stored && decision.reason === "outside_hours" ? "quiet_hours" : !stored && decision.reason === "in_hours" ? "open_hours" : decision.reason;
  return {
    takeAll: hours.takeAll,
    schedules: hours.schedules,
    days: windowsFor(hours.schedules),
    saved: stored !== null,
    updatedAt: stored?.updatedAt ?? null,
    ringsNow: decision.rings,
    reason,
    message: MESSAGES[reason],
  };
}
