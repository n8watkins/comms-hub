// Settings for the Google integration, read from plain vars (wrangler.jsonc) with safe defaults, and
// the three Google secrets, which are optional so the Worker still runs before Google is connected
// (declared in ../optional-secrets.d.ts).

import { parseClock, validTimeZone, weekdayFromName } from "./time";

export interface GoogleSecrets {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/** The three secrets when all are set, else null (the integration then degrades, it never throws). */
export function readGoogleSecrets(env: Pick<Env, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "GOOGLE_REFRESH_TOKEN">): GoogleSecrets | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const refreshToken = env.GOOGLE_REFRESH_TOKEN?.trim() ?? "";
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

export interface MeetingRules {
  timeZone: string;
  callStart: number;
  callEnd: number;
  inPersonStart: number;
  inPersonEnd: number;
  /** 1 = Monday ... 7 = Sunday. */
  days: number[];
  slotMinutes: number;
  bufferMinutes: number;
  /** The first day offered is this many days after today. */
  earliestDaysAhead: number;
  /** How many days ahead from today may be offered or held. */
  horizonDays: number;
  /** Limits enforced by the Worker, not by the assistant's instructions. */
  findTimesPerCall: number;
  holdsPerCall: number;
  holdsPerNumber: number;
  holdsPending: number;
  holdExpiryHours: number;
  /** Where holds, confirmed meetings, moves and deletes go (GOOGLE_CALENDAR_ID, "primary" when unset). */
  calendarId: string;
  /**
   * Every calendar whose busy times count: the events calendar first, then GOOGLE_BUSY_CALENDAR_IDS in
   * order, without repeats. Position 1 is always the events calendar.
   */
  busyCalendarIds: string[];
  ownerFirstName: string;
}

type RulesEnv = Partial<
  Pick<
    Env,
    | "MEETING_TIME_ZONE"
    | "CALL_WINDOW_START"
    | "CALL_WINDOW_END"
    | "IN_PERSON_WINDOW_START"
    | "IN_PERSON_WINDOW_END"
    | "MEETING_DAYS"
    | "MEETING_MINUTES"
    | "MEETING_BUFFER_MINUTES"
    | "MEETING_EARLIEST_DAYS_AHEAD"
    | "MEETING_HORIZON_DAYS"
    | "FIND_TIMES_MAX_PER_CALL"
    | "HOLD_MAX_PER_CALL"
    | "HOLD_MAX_PER_NUMBER"
    | "HOLD_MAX_PENDING"
    | "HOLD_EXPIRY_HOURS"
    | "GOOGLE_CALENDAR_ID"
    | "GOOGLE_BUSY_CALENDAR_IDS"
    | "OWNER_FIRST_NAME"
  >
>;

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number((value ?? "").trim());
  return value !== undefined && value.trim() !== "" && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** "1,2,3,4,5" or "mon,tue,wed" as weekday numbers. */
function parseDays(value: string | undefined): number[] {
  const out = new Set<number>();
  for (const part of (value ?? "").split(",")) {
    const t = part.trim();
    const n = /^[1-7]$/.test(t) ? Number(t) : weekdayFromName(t);
    if (n) out.add(n);
  }
  return out.size > 0 ? [...out].sort((a, b) => a - b) : [1, 2, 3, 4, 5];
}

/** The calendar every booking made before bookings stored their own was written to: the old var's value. */
export const LEGACY_CALENDAR_ID = "primary";

/** A comma-separated list of calendar ids: trimmed, empty parts dropped, repeats dropped. */
export function parseCalendarIds(value: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (value ?? "").split(",")) {
    const id = part.trim();
    if (id !== "" && !out.includes(id)) out.push(id);
  }
  return out;
}

export function readMeetingRules(env: RulesEnv): MeetingRules {
  const calendarId = env.GOOGLE_CALENDAR_ID?.trim() || LEGACY_CALENDAR_ID;
  const zone = env.MEETING_TIME_ZONE?.trim() ?? "";
  return {
    timeZone: zone !== "" && validTimeZone(zone) ? zone : "America/Los_Angeles",
    callStart: parseClock(env.CALL_WINDOW_START, 8 * 60),
    callEnd: parseClock(env.CALL_WINDOW_END, 12 * 60),
    inPersonStart: parseClock(env.IN_PERSON_WINDOW_START, 17 * 60),
    inPersonEnd: parseClock(env.IN_PERSON_WINDOW_END, 20 * 60),
    days: parseDays(env.MEETING_DAYS),
    slotMinutes: int(env.MEETING_MINUTES, 30, 5, 240),
    bufferMinutes: int(env.MEETING_BUFFER_MINUTES, 15, 0, 120),
    earliestDaysAhead: int(env.MEETING_EARLIEST_DAYS_AHEAD, 1, 0, 30),
    horizonDays: int(env.MEETING_HORIZON_DAYS, 14, 1, 60),
    findTimesPerCall: int(env.FIND_TIMES_MAX_PER_CALL, 2, 1, 20),
    holdsPerCall: int(env.HOLD_MAX_PER_CALL, 1, 1, 10),
    holdsPerNumber: int(env.HOLD_MAX_PER_NUMBER, 2, 1, 20),
    holdsPending: int(env.HOLD_MAX_PENDING, 5, 1, 100),
    holdExpiryHours: int(env.HOLD_EXPIRY_HOURS, 24, 1, 24 * 14),
    calendarId,
    busyCalendarIds: [calendarId, ...parseCalendarIds(env.GOOGLE_BUSY_CALENDAR_IDS).filter((id) => id !== calendarId)],
    ownerFirstName: (env.OWNER_FIRST_NAME ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || "the owner",
  };
}

export interface ContactSettings {
  labelPersonal: string;
  labelN8Builds: string;
  labelTechForPros: string;
  /** The cache is refreshed when it is older than this. */
  staleMs: number;
  /** The cron job refreshes the cache when it is older than this. */
  refreshMs: number;
  /** How long a call may wait for a refresh before it goes on as an unknown caller. */
  lookupBudgetMs: number;
}

export function readContactSettings(
  env: Partial<Pick<Env, "LABEL_PERSONAL" | "LABEL_N8BUILDS" | "LABEL_TECHFORPROS" | "CONTACTS_STALE_HOURS" | "CONTACTS_REFRESH_HOURS" | "CONTACTS_LOOKUP_BUDGET_MS">>,
): ContactSettings {
  return {
    labelPersonal: env.LABEL_PERSONAL?.trim() || "Personal",
    labelN8Builds: env.LABEL_N8BUILDS?.trim() || "N8 Builds",
    labelTechForPros: env.LABEL_TECHFORPROS?.trim() || "TechForPros",
    staleMs: int(env.CONTACTS_STALE_HOURS, 24, 1, 24 * 30) * 3_600_000,
    refreshMs: int(env.CONTACTS_REFRESH_HOURS, 6, 1, 24 * 30) * 3_600_000,
    lookupBudgetMs: int(env.CONTACTS_LOOKUP_BUDGET_MS, 800, 100, 5000),
  };
}
