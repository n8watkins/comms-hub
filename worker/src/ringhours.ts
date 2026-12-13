// The owner's ringing hours, set from the Android app instead of by a deploy.
//
// One row in D1 (owner_settings, migration 0016) holds the switch "the receptionist takes everything"
// (takeAll) and a weekly schedule: for each weekday, zero or more ring windows. A call rings the owner only
// inside a window; anywhere else it goes to the receptionist, exactly as it does during quiet hours.
// Times are minutes after midnight in America/Los_Angeles, the wall clock, so a 9:00 to 17:00 window stays
// 9:00 to 17:00 on the days the clocks change. With no row, the environment variables (QUIET_START,
// QUIET_END) decide as before. The environment RING_MODE `off` and DND `on` always win over this.

import { TIME_ZONE } from "./limits";
import { clock, DEFAULT_QUIET_END, DEFAULT_QUIET_START, type RingConfig } from "./ring";

export const MAX_WINDOWS_PER_DAY = 4;
export const DAY_MINUTES = 24 * 60;
/** Index 0 is Monday, 6 is Sunday. */
export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** A ring window: minutes after midnight, `start` inclusive, `end` exclusive (1440 means midnight at the end of the day). */
export interface RingWindow {
  start: number;
  end: number;
}

export interface RingHours {
  takeAll: boolean;
  /** Seven days, Monday first; each sorted by start. */
  days: RingWindow[][];
}

export type RingReason = "off" | "dnd" | "take_all" | "in_hours" | "outside_hours" | "quiet_hours" | "open_hours";

export interface RingDecision {
  rings: boolean;
  reason: RingReason;
}

type Log = (event: string, data?: Record<string, unknown>) => void;

// -- Validation -----------------------------------------------------------------------------------

export type ParseResult = { ok: true; hours: RingHours } | { ok: false; message: string };

const isMinute = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

/** Checks a request body strictly and returns the hours with every day sorted. The message is one plain sentence. */
export function parseRingHours(body: Record<string, unknown> | null): ParseResult {
  if (!body) return { ok: false, message: "Send the settings as a small JSON object." };
  if (typeof body.takeAll !== "boolean") return { ok: false, message: "takeAll must be true or false." };
  const days = body.days;
  if (!Array.isArray(days) || days.length !== 7) return { ok: false, message: "days must list all seven days, Monday first." };
  const out: RingWindow[][] = [];
  for (let d = 0; d < 7; d += 1) {
    const day = (days as unknown[])[d];
    const name = DAY_NAMES[d];
    if (!Array.isArray(day)) return { ok: false, message: `${name} must be a list of ring windows.` };
    if (day.length > MAX_WINDOWS_PER_DAY) return { ok: false, message: `${name} has more than ${MAX_WINDOWS_PER_DAY} ring windows.` };
    const windows: RingWindow[] = [];
    for (const raw of day as unknown[]) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: `${name} has a ring window that is not valid.` };
      const { start, end, ...extra } = raw as Record<string, unknown>;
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
  return { ok: true, hours: { takeAll: body.takeAll, days: out } };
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
  const inside = (hours.days[day] ?? []).some((w) => minute >= w.start && minute < w.end);
  return inside ? { rings: true, reason: "in_hours" } : { rings: false, reason: "outside_hours" };
}

// -- The environment's quiet hours as a schedule -----------------------------------------------------

/** The ring windows that the environment quiet hours leave open each day (the starting point when nothing is saved). */
export function windowsFromQuiet(quietStart: number, quietEnd: number): RingWindow[] {
  if (quietStart === quietEnd) return [{ start: 0, end: DAY_MINUTES }];
  // A quiet window that wraps past midnight leaves one open stretch in the middle of the day.
  if (quietStart > quietEnd) return [{ start: quietEnd, end: quietStart }];
  // A quiet window inside one day: ringing is open before and after it.
  const out: RingWindow[] = [];
  if (quietStart > 0) out.push({ start: 0, end: quietStart });
  if (quietEnd < DAY_MINUTES) out.push({ start: quietEnd, end: DAY_MINUTES });
  return out;
}

export function defaultHours(config: Pick<RingConfig, "quietStart" | "quietEnd">): RingHours {
  const windows = windowsFromQuiet(config.quietStart, config.quietEnd);
  return { takeAll: false, days: Array.from({ length: 7 }, () => windows.map((w) => ({ ...w }))) };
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

/** The saved hours, or null when nothing was ever saved. Throws when D1 cannot be read or the row is damaged. */
export async function readRingHours(db: D1Database): Promise<StoredHours | null> {
  const row = await db.prepare("SELECT take_all, schedule, updated_at FROM owner_settings WHERE id = 1").first<Row>();
  if (!row) return null;
  const parsed = parseRingHours({ takeAll: row.take_all === 1, days: JSON.parse(row.schedule) });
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
    .bind(hours.takeAll ? 1 : 0, JSON.stringify(hours.days), updatedAt)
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
  else if (stored) decision = decideWithHours(stored.hours, now);
  else decision = decideWithHours(hours, now);
  const reason: RingReason = !stored && decision.reason === "outside_hours" ? "quiet_hours" : !stored && decision.reason === "in_hours" ? "open_hours" : decision.reason;
  return {
    takeAll: hours.takeAll,
    days: hours.days,
    saved: stored !== null,
    updatedAt: stored?.updatedAt ?? null,
    ringsNow: decision.rings,
    reason,
    message: MESSAGES[reason],
  };
}
