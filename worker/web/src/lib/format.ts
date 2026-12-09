// How numbers, times and lengths read to the owner. Stored values stay raw (E.164, UTC); only what is
// shown goes through here. Dates use Intl in the browser's own zone, with Pacific time on request.

export const PACIFIC = "America/Los_Angeles";

/** A US or Canadian +1 number as "(213) 555-0142"; anything else unchanged (wrong grouping is worse than none). */
export function formatPhone(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  const m = /^\+1([2-9]\d{2})([2-9]\d{2})(\d{4})$/.exec(raw.trim());
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : raw;
}

/** What a person types on a keypad, as E.164 when it is clearly a number; null otherwise. */
export function dialable(input: string): string | null {
  const compact = input.replace(/[\s().-]/g, "");
  if (/^\d{10}$/.test(compact)) return `+1${compact}`;
  if (/^1\d{10}$/.test(compact)) return `+${compact}`;
  if (/^\+[1-9]\d{6,14}$/.test(compact)) return compact;
  return null;
}

/** Formats keypad input as it is typed: US numbers group as (555) 555-0142. */
export function formatTyping(input: string): string {
  if (input.startsWith("+") && !input.startsWith("+1")) return input;
  const local = input.replace(/^\+?1(?=\d)/, "").replace(/\D/g, "");
  if (input.startsWith("+1") || /^1\d/.test(input)) {
    return `+1 ${groupUs(local)}`.trim();
  }
  if (/[^\d]/.test(input.replace(/[\s()-]/g, ""))) return input;
  return groupUs(local);
}

function groupUs(d: string): string {
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 10)}${d.length > 10 ? ` ${d.slice(10)}` : ""}`;
}

/** 0:42, 3:07, 1:02:10. */
export function formatDuration(secs: number | null | undefined): string {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs < 0) return "";
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/** "3 min", "1 h 5 min", "45 s": a length in words for screen readers and summaries. */
export function durationWords(secs: number | null | undefined): string {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs < 0) return "";
  const total = Math.round(secs);
  if (total < 60) return `${total} s`;
  const h = Math.floor(total / 3600);
  const m = Math.round((total % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

function sameDay(a: Date, b: Date, timeZone?: string): boolean {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  return f.format(a) === f.format(b);
}

/** A list time: "2:41 PM" today, "Yesterday", the weekday within a week, else "Nov 18". */
export function listTime(iso: string, now: Date = new Date(), timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (sameDay(d, now, timeZone)) return new Intl.DateTimeFormat(undefined, { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (sameDay(d, yesterday, timeZone)) return "Yesterday";
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return new Intl.DateTimeFormat(undefined, { timeZone, weekday: "short" }).format(d);
  return new Intl.DateTimeFormat(undefined, { timeZone, month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" }).format(d);
}

/** The time of day, "2:41 PM", for rows under a day heading. */
export function clockTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat(undefined, { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
}

/** A day heading for the list: "Today", "Yesterday", "Monday, November 24". */
export function dayHeading(iso: string, now: Date = new Date(), timeZone?: string): string {
  const d = new Date(iso);
  if (sameDay(d, now, timeZone)) return "Today";
  if (sameDay(d, new Date(now.getTime() - 86_400_000), timeZone)) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, { timeZone, weekday: "long", month: "long", day: "numeric" }).format(d);
}

/** The key that groups calls by day, in the given zone. */
export function dayKey(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** A full time: "Tue, Nov 30, 2:41 PM". */
export function fullTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}

/** The same instant in Pacific time with its zone name, "2:41 PM PST", or "" when the browser is in Pacific time already. */
export function pacificNote(iso: string): string {
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (browserZone === PACIFIC) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: PACIFIC, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(d);
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const ms = now.getTime() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const min = Math.round(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 36) return `${h} h ago`;
  const days = Math.round(h / 24);
  return `${days} days ago`;
}

/** "in 5 min", "in 20 h", "in 2 days"; "now" once the time has passed. */
export function untilWords(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - now.getTime();
  if (Number.isNaN(ms)) return "";
  const min = Math.round(ms / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `in ${min} min`;
  const h = Math.round(min / 60);
  if (h < 36) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

// Intl writes a range as "2:00 - 2:30 PM" with an en or em dash between thin spaces; the app writes "to".
const RANGE_DASH = new RegExp(`\\s*[${String.fromCharCode(0x2013, 0x2014)}-]\\s*`, "g");
const THIN_SPACE = new RegExp(`[${String.fromCharCode(0x2009, 0x202f)}]`, "g");

/** A meeting's time: "Thu, Dec 3, 2:00 to 2:30 PM" (or one time when there is no end). */
export function meetingTime(start: string, end?: string | null, timeZone?: string): string {
  const a = new Date(start);
  if (Number.isNaN(a.getTime())) return "";
  const f = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const b = end ? new Date(end) : null;
  if (!b || Number.isNaN(b.getTime()) || b <= a) return f.format(a);
  return f.formatRange(a, b).replace(RANGE_DASH, " to ").replace(THIN_SPACE, " ");
}

/** Money is always dollars and cents: "$0.17", "$3.00". */
/** A file size as people read it: "93.8 MB" (megabytes of 1,000,000 bytes, as Android shows them). */
export function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function dollars(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** A per-minute rate in dollars, keeping a fraction of a cent: "$0.057". */
export function dollarsPerMinute(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(cents / 100);
}
