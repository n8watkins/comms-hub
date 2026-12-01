// Wall-clock helpers for the owner's meeting rules. Every function takes the time zone, so the rules
// (a plain var) decide it, not the code. Only Intl is used; there is no date library.

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 1 = Monday ... 7 = Sunday. */
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True when the zone name is one the runtime knows. */
export function validTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function localParts(ms: number, timeZone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday ?? ""] ?? 1,
  };
}

/** The UTC instant (ms) at which the wall clock in `timeZone` reads the given date and time. */
export function zonedTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  let guess = asUtc;
  // Two passes settle the offset, including across a daylight saving change.
  for (let i = 0; i < 2; i++) {
    const p = localParts(guess, timeZone);
    guess += asUtc - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return guess;
}

export interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

export function dayOf(ms: number, timeZone: string): CalendarDay {
  const p = localParts(ms, timeZone);
  return { year: p.year, month: p.month, day: p.day };
}

/** The date `days` after `from` (a pure calendar step, safe across daylight saving). */
export function addDays(from: CalendarDay, days: number): CalendarDay {
  const d = new Date(Date.UTC(from.year, from.month - 1, from.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function weekdayOfDay(day: CalendarDay): number {
  const w = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
  return w === 0 ? 7 : w;
}

export function sameDay(a: CalendarDay, b: CalendarDay): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

export function dayBefore(a: CalendarDay, b: CalendarDay): boolean {
  return Date.UTC(a.year, a.month - 1, a.day) < Date.UTC(b.year, b.month - 1, b.day);
}

/** "08:00" to minutes after midnight, or null. */
export function parseClock(value: string | undefined, fallback: number): number {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value ?? "");
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 24 && min < 60 && h * 60 + min <= 24 * 60 ? h * 60 + min : fallback;
}

const DAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTH_NAMES = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function dayName(weekday: number): string {
  return DAY_NAMES[weekday] ?? "";
}

/** Reads a weekday name ("thursday", "thu") as 1-7, or null. */
export function weekdayFromName(value: string): number | null {
  const v = value.trim().toLowerCase();
  const index = DAY_NAMES.findIndex((n, i) => i > 0 && (n.toLowerCase() === v || n.toLowerCase().slice(0, 3) === v));
  return index > 0 ? index : null;
}

/** "9:30 AM", with an ordinary space. */
export function clockWords(hour: number, minute: number): string {
  const suffix = hour >= 12 ? "PM" : "AM";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, "0")} ${suffix}`;
}

/**
 * How a slot reads aloud: "Thursday at 9:30 AM", or "Thursday, December 10 at 9:30 AM" when it is more
 * than six days away (a bare weekday would then be ambiguous).
 */
export function spokenSlot(startMs: number, nowMs: number, timeZone: string): string {
  const p = localParts(startMs, timeZone);
  const today = dayOf(nowMs, timeZone);
  const startDay = { year: p.year, month: p.month, day: p.day };
  const gap = Math.round((Date.UTC(startDay.year, startDay.month - 1, startDay.day) - Date.UTC(today.year, today.month - 1, today.day)) / 86_400_000);
  const time = clockWords(p.hour, p.minute);
  if (gap > 6) return `${dayName(p.weekday)}, ${MONTH_NAMES[p.month]} ${p.day} at ${time}`;
  return `${dayName(p.weekday)} at ${time}`;
}
