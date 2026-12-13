// Spending guardrail: an estimate of what assistant calls cost, from the call history in D1.
//
// For every call routed to the assistant and answered, billed minutes = duration rounded UP to a whole
// minute, at least 1, times a per-minute rate (vars ASSISTANT_CENTS_PER_MINUTE). A call still in
// progress counts as one minute. The estimate is for "today" and "this month" in America/Los_Angeles.
// When the estimate for either period is at or over its limit, new calls go to voicemail instead.
// This is an estimate from our own log, not Telnyx's invoice, and it fails open: see checkLimits.

import { escapeHtml, footnote, formatLocalTime, panel, paragraph, shell, strip } from "./emailkit";

export const TIME_ZONE = "America/Los_Angeles";
export const DEFAULT_CENTS_PER_MINUTE = 5.7;
export const DEFAULT_DAILY_LIMIT_CENTS = 300;
export const DEFAULT_MONTHLY_LIMIT_CENTS = 2500;
/** A claim older than this is assumed abandoned (the Worker died mid-send) and may be retaken. */
export const ALERT_CLAIM_TTL_MS = 2 * 60 * 1000;

export type LimitKind = "daily" | "monthly";
export type LimitReason = "daily_limit" | "monthly_limit";

export interface LimitConfig {
  centsPerMinute: number;
  dailyCents: number;
  monthlyCents: number;
}

function number(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function readLimitConfig(
  env: Pick<Env, "ASSISTANT_CENTS_PER_MINUTE" | "DAILY_LIMIT_CENTS" | "MONTHLY_LIMIT_CENTS">,
): LimitConfig {
  return {
    centsPerMinute: number(env.ASSISTANT_CENTS_PER_MINUTE, DEFAULT_CENTS_PER_MINUTE),
    dailyCents: number(env.DAILY_LIMIT_CENTS, DEFAULT_DAILY_LIMIT_CENTS),
    monthlyCents: number(env.MONTHLY_LIMIT_CENTS, DEFAULT_MONTHLY_LIMIT_CENTS),
  };
}

/** True when every limit variable is present and a usable number. */
export function limitConfigValid(env: Pick<Env, "ASSISTANT_CENTS_PER_MINUTE" | "DAILY_LIMIT_CENTS" | "MONTHLY_LIMIT_CENTS">): boolean {
  return [env.ASSISTANT_CENTS_PER_MINUTE, env.DAILY_LIMIT_CENTS, env.MONTHLY_LIMIT_CENTS].every(
    (v) => typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0,
  );
}

// -- Time zone --------------------------------------------------------------------------------

const two = (n: number): string => String(n).padStart(2, "0");

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function localParts(ms: number): { year: number; month: number; day: number; hour: number; minute: number; asUtcMs: number } {
  const get: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== "literal") get[part.type] = Number(part.value);
  }
  const year = get.year ?? 0;
  const month = get.month ?? 1;
  const day = get.day ?? 1;
  const hour = get.hour ?? 0;
  const minute = get.minute ?? 0;
  return { year, month, day, hour, minute, asUtcMs: Date.UTC(year, month - 1, day, hour, minute, get.second ?? 0) };
}

/** The Los Angeles calendar day ("2026-12-08") and the minutes since its midnight on the wall clock. */
export function localClock(now: Date): { dayKey: string; minutes: number } {
  const { year, month, day, hour, minute } = localParts(now.getTime());
  return { dayKey: `${year}-${two(month)}-${two(day)}`, minutes: hour * 60 + minute };
}

/** The UTC instant at which the given Los Angeles calendar day starts. */
export function localMidnightUtc(year: number, month: number, day: number): number {
  const naive = Date.UTC(year, month - 1, day);
  const offsetAt = (ms: number): number => localParts(ms).asUtcMs - Math.floor(ms / 1000) * 1000;
  let guess = naive - offsetAt(naive);
  // Across a daylight-saving change the first guess can be an hour off; one correction settles it.
  const corrected = naive - offsetAt(guess);
  if (corrected !== guess) guess = corrected;
  return guess;
}

export interface Periods {
  dayKey: string;
  monthKey: string;
  dayStartIso: string;
  monthStartIso: string;
}

export function periodsAt(now: Date): Periods {
  const { year, month, day } = localParts(now.getTime());
  return {
    dayKey: `${year}-${two(month)}-${two(day)}`,
    monthKey: `${year}-${two(month)}`,
    dayStartIso: new Date(localMidnightUtc(year, month, day)).toISOString(),
    monthStartIso: new Date(localMidnightUtc(year, month, 1)).toISOString(),
  };
}

// -- Estimate ---------------------------------------------------------------------------------

export interface PeriodSpend {
  key: string;
  calls: number;
  minutes: number;
  cents: number;
  limitCents: number;
  over: boolean;
}

export interface LimitStatus {
  /** Why new calls go to voicemail, or null when they may reach the assistant. */
  reason: LimitReason | null;
  daily: PeriodSpend;
  monthly: PeriodSpend;
}

interface SpendRow {
  day_calls: number;
  day_minutes: number;
  month_calls: number;
  month_minutes: number;
}

/** Reads the call history and compares it with the limits. Throws if D1 fails; callers fail open. */
export async function checkLimits(db: D1Database, config: LimitConfig, now: Date = new Date()): Promise<LimitStatus> {
  const periods = periodsAt(now);
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN received_at >= ?2 THEN 1 END), 0) AS day_calls,
         COALESCE(SUM(CASE WHEN received_at >= ?2 THEN minutes END), 0) AS day_minutes,
         COUNT(*) AS month_calls,
         COALESCE(SUM(minutes), 0) AS month_minutes
       FROM (
         SELECT received_at, MAX(1, (COALESCE(duration_secs, 0) + 59) / 60) AS minutes
         FROM calls
         WHERE route = 'assistant' AND answered_at IS NOT NULL AND received_at >= ?1
       )`,
    )
    .bind(periods.monthStartIso, periods.dayStartIso)
    .first<SpendRow>();
  const spend = (key: string, calls: number, minutes: number, limitCents: number): PeriodSpend => {
    const cents = minutes * config.centsPerMinute;
    return { key, calls, minutes, cents, limitCents, over: cents >= limitCents };
  };
  const daily = spend(periods.dayKey, row?.day_calls ?? 0, row?.day_minutes ?? 0, config.dailyCents);
  const monthly = spend(periods.monthKey, row?.month_calls ?? 0, row?.month_minutes ?? 0, config.monthlyCents);
  const reason: LimitReason | null = monthly.over ? "monthly_limit" : daily.over ? "daily_limit" : null;
  return { reason, daily, monthly };
}

// -- The once-per-period email ----------------------------------------------------------------

export interface AlertEmail {
  subject: string;
  text: string;
  /** The same message as HTML, built with the email kit. */
  html?: string;
}

const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

export function composeLimitEmail(kind: LimitKind, spend: PeriodSpend, now: Date = new Date()): AlertEmail {
  const label = kind === "daily" ? "daily" : "monthly";
  const until = kind === "daily" ? "midnight Pacific time tonight" : "the end of the month, Pacific time";
  const callWord = spend.calls === 1 ? "call" : "calls";
  const subject = `Comms Hub: ${label} spending limit reached`;
  const period = kind === "daily" ? "today" : "this month";
  const setting = kind === "daily" ? "DAILY_LIMIT_CENTS" : "MONTHLY_LIMIT_CENTS";
  const outcome = { text: `${label === "daily" ? "Daily" : "Monthly"} spending limit reached`, tone: "warn" as const };
  // Plain words and dollars first; the setting's name last, for whoever changes it (there is no screen
  // for it: it is a Worker setting, in cents).
  const changeWords = `The ${label} limit is ${dollars(spend.limitCents)}. To raise or lower it, set ${setting} on the Worker (in cents, so ${dollars(spend.limitCents)} is ${Math.round(spend.limitCents)}) and deploy again.`;
  const rows = [
    strip({ line: null, time: formatLocalTime(now.toISOString()), outcome, meta: [`${dollars(spend.cents)} of ${dollars(spend.limitCents)} ${period}`, `${spend.calls} ${callWord}`] }),
    paragraph(`Callers now get voicemail instead of the assistant until ${until}. Calls already in progress are not interrupted.`),
    panel("To change the limit", escapeHtml(changeWords), "neutral"),
    footnote(["The amount is an estimate from the call log, not Telnyx's invoice."]),
  ].join("\n");
  return {
    subject,
    text: [
      `The ${label} spending limit for the AI receptionist was reached.`,
      `Estimated spending ${period}: ${dollars(spend.cents)} (limit ${dollars(spend.limitCents)}), across ${spend.calls} assistant ${callWord}.`,
      `Callers now get voicemail instead of the assistant until ${until}.`,
      "Calls already in progress are not interrupted.",
      "The amount is an estimate from the call log, not Telnyx's invoice.",
      `To change the limit: ${changeWords}`,
      "",
    ].join("\n"),
    html: shell(subject, `Callers get voicemail until ${until}. ${dollars(spend.cents)} of ${dollars(spend.limitCents)} ${period}.`, rows),
  };
}

/** Claims the single email for a period. Exactly one caller gets true, even when calls overlap. */
export async function claimLimitAlert(db: D1Database, kind: LimitKind, key: string, now: Date = new Date()): Promise<boolean> {
  const inserted = await db
    .prepare("INSERT OR IGNORE INTO limit_alerts (period_kind, period_key, claimed_at) VALUES (?1, ?2, ?3)")
    .bind(kind, key, now.toISOString())
    .run();
  if (inserted.meta.changes === 1) return true;
  const stale = new Date(now.getTime() - ALERT_CLAIM_TTL_MS).toISOString();
  const retaken = await db
    .prepare(
      `UPDATE limit_alerts SET claimed_at = ?3
       WHERE period_kind = ?1 AND period_key = ?2 AND emailed_at IS NULL AND claimed_at < ?4`,
    )
    .bind(kind, key, now.toISOString(), stale)
    .run();
  return retaken.meta.changes === 1;
}

async function releaseLimitAlert(db: D1Database, kind: LimitKind, key: string): Promise<void> {
  await db.prepare("DELETE FROM limit_alerts WHERE period_kind = ?1 AND period_key = ?2 AND emailed_at IS NULL").bind(kind, key).run();
}

async function markLimitAlertSent(db: D1Database, kind: LimitKind, key: string): Promise<void> {
  await db
    .prepare("UPDATE limit_alerts SET emailed_at = ?3 WHERE period_kind = ?1 AND period_key = ?2")
    .bind(kind, key, new Date().toISOString())
    .run();
}

/**
 * Emails once for each exceeded period that has not been announced yet. Never throws: a failed email
 * releases its claim so the next call tries again, and the call itself is unaffected.
 */
export async function announceLimits(
  db: D1Database,
  status: LimitStatus,
  send: (email: AlertEmail) => Promise<void>,
  log: (event: string, data?: Record<string, unknown>) => void,
): Promise<void> {
  const due: Array<[LimitKind, PeriodSpend]> = [];
  if (status.monthly.over) due.push(["monthly", status.monthly]);
  if (status.daily.over) due.push(["daily", status.daily]);
  for (const [kind, spend] of due) {
    try {
      if (!(await claimLimitAlert(db, kind, spend.key))) continue;
      try {
        await send(composeLimitEmail(kind, spend));
      } catch (error) {
        await releaseLimitAlert(db, kind, spend.key);
        throw error;
      }
      await markLimitAlertSent(db, kind, spend.key);
      log("limit_email_sent", { kind, key: spend.key });
    } catch (error) {
      log("limit_email_failed", { kind, key: spend.key, message: String(error) });
    }
  }
}
