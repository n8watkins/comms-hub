// GET /api/status: the state of the line, read-only. Which Worker version runs, when Telnyx last sent an
// event, the estimated assistant spending against the limits, and the ringing settings as configured.

import { checkLimits, readLimitConfig, TIME_ZONE, type PeriodSpend } from "../limits";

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
  } | null;
  ringing: {
    /** null when this Worker version has no ringing settings (human-first routing not deployed). */
    mode: string | null;
    quietStart: string | null;
    quietEnd: string | null;
    doNotDisturb: boolean | null;
  };
  calling: { configured: boolean };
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
};

const setting = (value: string | undefined): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

export function callingConfigured(env: Pick<StatusEnv, "WEBRTC_CREDENTIAL_ID" | "TELNYX_API_KEY">): boolean {
  return setting(env.WEBRTC_CREDENTIAL_ID) !== null && setting(env.TELNYX_API_KEY) !== null;
}

export async function readStatus(env: StatusEnv, now: Date = new Date()): Promise<LineStatus> {
  const [lastEvent, limits] = await Promise.all([
    env.DB.prepare("SELECT MAX(received_at) AS at FROM events")
      .first<{ at: string | null }>()
      .catch(() => null),
    checkLimits(env.DB, readLimitConfig(env), now).catch(() => null),
  ]);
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
        }
      : null,
    ringing: {
      mode: setting(env.RING_MODE),
      quietStart: setting(env.QUIET_START),
      quietEnd: setting(env.QUIET_END),
      doNotDisturb: dnd === null ? null : dnd.toLowerCase() === "on",
    },
    calling: { configured: callingConfigured(env) },
  };
}
