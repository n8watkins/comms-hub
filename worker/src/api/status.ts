// GET /api/status: the state of the line, read-only. Which Worker version runs, when Telnyx last sent an
// event, the estimated assistant spending against the limits, the ringing settings as configured, and
// whether Google contacts and calendar are connected.

import { readGoogleSecrets, readMeetingRules } from "../google/config";
import { lastRefreshMs } from "../google/contacts";
import { readRingHours } from "../ringhours";
import { checkLimits, readLimitConfig, spendByLine, TIME_ZONE, type PeriodSpend } from "../limits";
import { defaultLine, loadLines } from "../lines";
import { textingOn } from "../texting/config";

/** Telnyx counts as "seen recently" when an event arrived within this window. */
export const RECENT_EVENTS_MS = 24 * 60 * 60 * 1000;

export interface LineStatus {
  worker: { versionId: string | null; versionTag: string | null; deployedAt: string | null };
  telnyx: { lastEventAt: string | null; seenRecently: boolean };
  spend: {
    timeZone: string;
    centsPerMinute: number;
    today: SpendView;
    month: SpendView;
    /** Why callers currently get voicemail instead of the assistant, or null. */
    limitReached: "daily_limit" | "monthly_limit" | null;
    /**
     * Each line's share of today and the month, every line listed (default first). The limits above are one total
     * for all lines; these only show where it went.
     */
    byLine: Array<{ line: { id: string; name: string }; today: { calls: number; minutes: number; cents: number }; month: { calls: number; minutes: number; cents: number } }>;
  } | null;
  ringing: {
    /** null when this Worker version has no ringing settings (human-first routing not deployed). */
    mode: string | null;
    quietStart: string | null;
    quietEnd: string | null;
    doNotDisturb: boolean | null;
    /** The owner saved his own ringing hours in the app; they replace the quiet hours above. */
    ownHours: boolean;
  };
  calling: { configured: boolean };
  google: GoogleStatus;
  /** TEXTING is "on". While false, clients hide every texting screen and button. */
  texting: boolean;
  /**
   * Always true on a Worker with retention, the storage view and "delete this person's data" (retention.ts). A
   * client that finds it missing is talking to an older Worker and hides those screens.
   */
  dataControls: true;
}

export interface GoogleStatus {
  /** The Worker holds the Google secrets (client and refresh token). */
  connected: boolean;
  /** The contacts cache: how many contacts have a number, and when it was last refreshed in full. */
  contacts: { count: number; refreshedAt: string | null } | null;
  /** Where holds go (GOOGLE_CALENDAR_ID). */
  calendar: { name: string } | null;
  /** The meeting rules the assistant offers times by. */
  meetings: {
    timeZone: string;
    /** 1 = Monday ... 7 = Sunday. */
    days: number[];
    callWindow: [string, string];
    inPersonWindow: [string, string];
    holdExpiryHours: number;
  } | null;
}

export interface SpendView {
  period: string;
  calls: number;
  minutes: number;
  cents: number;
  limitCents: number;
  over: boolean;
}

const view = (s: PeriodSpend): SpendView => ({ period: s.key, calls: s.calls, minutes: s.minutes, cents: s.cents, limitCents: s.limitCents, over: s.over });

export type StatusEnv = Pick<Env, "DB" | "ASSISTANT_CENTS_PER_MINUTE" | "DAILY_LIMIT_CENTS" | "MONTHLY_LIMIT_CENTS"> & {
  CF_VERSION_METADATA?: { id?: string; tag?: string; timestamp?: string };
  WEBRTC_CREDENTIAL_ID?: string;
  TELNYX_API_KEY?: string;
  RING_MODE?: string;
  QUIET_START?: string;
  QUIET_END?: string;
  DND?: string;
  TEXTING?: string;
} & Pick<Env, "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "GOOGLE_REFRESH_TOKEN"> &
  Parameters<typeof readMeetingRules>[0];

const setting = (value: string | undefined): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

export function callingConfigured(env: Pick<StatusEnv, "WEBRTC_CREDENTIAL_ID" | "TELNYX_API_KEY">): boolean {
  return setting(env.WEBRTC_CREDENTIAL_ID) !== null && setting(env.TELNYX_API_KEY) !== null;
}

export async function readStatus(env: StatusEnv, now: Date = new Date()): Promise<LineStatus> {
  const lines = await loadLines(env.DB);
  const [lastEvent, limits, ownHours, perLine] = await Promise.all([
    env.DB.prepare("SELECT MAX(received_at) AS at FROM events")
      .first<{ at: string | null }>()
      .catch(() => null),
    checkLimits(env.DB, readLimitConfig(env), now).catch(() => null),
    readRingHours(env.DB).then((stored) => stored !== null).catch(() => false),
    spendByLine(env.DB, readLimitConfig(env), defaultLine(lines).id, now).catch(() => []),
  ]);
  const none = { calls: 0, minutes: 0, cents: 0 };
  const byLine = lines.map((l) => {
    const s = perLine.find((p) => p.lineId === l.id);
    return { line: { id: l.id, name: l.name }, today: s?.day ?? none, month: s?.month ?? none };
  });
  const lastEventAt = lastEvent?.at ?? null;
  const meta = env.CF_VERSION_METADATA;
  const dnd = setting(env.DND);
  return {
    worker: { versionId: meta?.id || null, versionTag: meta?.tag || null, deployedAt: meta?.timestamp || null },
    telnyx: { lastEventAt, seenRecently: lastEventAt !== null && now.getTime() - Date.parse(lastEventAt) <= RECENT_EVENTS_MS },
    spend: limits
      ? {
          timeZone: TIME_ZONE,
          centsPerMinute: readLimitConfig(env).centsPerMinute,
          today: view(limits.daily),
          month: view(limits.monthly),
          limitReached: limits.reason,
          byLine,
        }
      : null,
    ringing: {
      mode: setting(env.RING_MODE),
      quietStart: setting(env.QUIET_START),
      quietEnd: setting(env.QUIET_END),
      doNotDisturb: dnd === null ? null : dnd.toLowerCase() === "on",
      ownHours,
    },
    calling: { configured: callingConfigured(env) },
    google: await readGoogleStatus(env),
    texting: textingOn(env),
    dataControls: true,
  };
}

const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/**
 * Google contacts and calendar: connected when the three Google secrets are set (google/config.ts).
 * Nothing here asks Google; the contacts figures come from the cache the cron job keeps.
 */
export async function readGoogleStatus(env: StatusEnv): Promise<GoogleStatus> {
  const connected = readGoogleSecrets(env) !== null;
  const rules = readMeetingRules(env);
  const meetings = {
    timeZone: rules.timeZone,
    days: rules.days,
    callWindow: [clockText(rules.callStart), clockText(rules.callEnd)] as [string, string],
    inPersonWindow: [clockText(rules.inPersonStart), clockText(rules.inPersonEnd)] as [string, string],
    holdExpiryHours: rules.holdExpiryHours,
  };
  if (!connected) return { connected, contacts: null, calendar: null, meetings };
  const [count, refreshed] = await Promise.all([
    env.DB.prepare("SELECT COUNT(DISTINCT resource_name) AS n FROM contacts_cache")
      .first<number>("n")
      .catch(() => null),
    lastRefreshMs(env.DB).catch(() => null),
  ]);
  return {
    connected,
    contacts: refreshed === null && !count ? null : { count: count ?? 0, refreshedAt: refreshed === null ? null : new Date(refreshed).toISOString() },
    // "primary" is how Google names the account's own calendar; any other id is an account identifier and is never shown.
    calendar: { name: rules.calendarId === "primary" ? "Your main calendar" : "Your business calendar" },
    meetings,
  };
}
