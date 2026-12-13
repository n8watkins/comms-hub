// Spending guardrail: an estimate of what assistant calls cost, from the call history in D1.
//
// For every call the assistant took, billed minutes = duration rounded UP to a whole minute, at least 1,
// times a per-minute rate (vars ASSISTANT_CENTS_PER_MINUTE). A call without a known length (still in
// progress, or its end never arrived) counts at the assistant's maximum length, ASSISTANT_MAX_SECS, so a
// burst of calls cannot all slip under the limit while each still counts as almost nothing.
// The estimate is for "today" and "this month" in America/Los_Angeles.
// When the estimate for either period is at or over its limit, or MAX_OPEN_ASSISTANT_CALLS assistant calls
// are already open, new calls go to voicemail instead.
// The decision to give a call to the assistant is one conditional statement (claimAssistant), so webhooks
// arriving in the same instant cannot all pass the check before any of them is counted.
// This is an estimate from our own log, not Telnyx's invoice. When it cannot be read, calls go to voicemail.

import { escapeHtml, footnote, formatLocalTime, panel, paragraph, shell, strip } from "./emailkit";

export const TIME_ZONE = "America/Los_Angeles";
export const DEFAULT_CENTS_PER_MINUTE = 5.7;
export const DEFAULT_DAILY_LIMIT_CENTS = 300;
export const DEFAULT_MONTHLY_LIMIT_CENTS = 2500;
export const DEFAULT_MAX_OPEN_ASSISTANT_CALLS = 3;
/**
 * The longest an assistant call can run: `telephony_settings.time_limit_secs` in assistant/receptionist.json,
 * the setting Telnyx enforces. The Worker cannot read that file at run time, so it is repeated here, and
 * test/limits.test.ts fails when the two differ.
 */
export const ASSISTANT_MAX_SECS = 360;
/**
 * An assistant call with no end after ASSISTANT_MAX_SECS plus this margin is taken as over (its hangup event
 * was lost): it no longer takes one of the open-call places. It still counts at the maximum length.
 */
export const OPEN_CALL_MARGIN_SECS = 5 * 60;
/** The fallback reason when MAX_OPEN_ASSISTANT_CALLS assistant calls are already open. */
export const OPEN_CALLS_REASON = "open_calls_limit";
/** The fallback reason when the limits could not be read (D1 trouble): the caller gets voicemail. */
export const LIMIT_UNAVAILABLE_REASON = "limit_unavailable";
/** A claim older than this is assumed abandoned (the Worker died mid-send) and may be retaken. */
export const ALERT_CLAIM_TTL_MS = 2 * 60 * 1000;

export type LimitKind = "daily" | "monthly";
export type LimitReason = "daily_limit" | "monthly_limit";

export interface LimitConfig {
  centsPerMinute: number;
  dailyCents: number;
  monthlyCents: number;
  /** How many assistant calls may be open at once (MAX_OPEN_ASSISTANT_CALLS); 0 sends every call to voicemail. */
  maxOpenCalls: number;
}

type LimitEnv = Pick<Env, "ASSISTANT_CENTS_PER_MINUTE" | "DAILY_LIMIT_CENTS" | "MONTHLY_LIMIT_CENTS"> &
  Partial<Pick<Env, "MAX_OPEN_ASSISTANT_CALLS">>;

function number(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** A whole number of calls, 0 or more; anything else is the fallback. */
function count(value: string | undefined, fallback: number): number {
  const parsed = number(value, fallback);
  return Number.isInteger(parsed) ? parsed : fallback;
}

export function readLimitConfig(env: LimitEnv): LimitConfig {
  return {
    centsPerMinute: number(env.ASSISTANT_CENTS_PER_MINUTE, DEFAULT_CENTS_PER_MINUTE),
    dailyCents: number(env.DAILY_LIMIT_CENTS, DEFAULT_DAILY_LIMIT_CENTS),
    monthlyCents: number(env.MONTHLY_LIMIT_CENTS, DEFAULT_MONTHLY_LIMIT_CENTS),
    maxOpenCalls: count(env.MAX_OPEN_ASSISTANT_CALLS, DEFAULT_MAX_OPEN_ASSISTANT_CALLS),
  };
}

/** True when every limit variable is present and a usable number. */
export function limitConfigValid(env: LimitEnv): boolean {
  const usable = (v: string | undefined): boolean => typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0;
  return (
    [env.ASSISTANT_CENTS_PER_MINUTE, env.DAILY_LIMIT_CENTS, env.MONTHLY_LIMIT_CENTS].every(usable) &&
    usable(env.MAX_OPEN_ASSISTANT_CALLS) &&
    Number.isInteger(Number(env.MAX_OPEN_ASSISTANT_CALLS))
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
  /** Why new calls go to voicemail for spending, or null when the spending allows the assistant. */
  reason: LimitReason | null;
  daily: PeriodSpend;
  monthly: PeriodSpend;
  /** Assistant calls open right now (started, not ended, not stale), against `maxOpenCalls`. */
  openCalls: number;
}

interface SpendRow {
  day_calls: number;
  day_minutes: number;
  month_calls: number;
  month_minutes: number;
  open_calls: number;
}

const MAX_MINUTES = Math.ceil(ASSISTANT_MAX_SECS / 60);

// The two statements below share their first four parameters: ?1 the start of the month, ?2 the start of
// the day, ?3 the stale cutoff (staleBefore) and ?4 a call to leave out (or null for none).

/**
 * The assistant calls of the month (from ?1), with their billed minutes. A call counts once the Worker gave
 * it to the assistant (`assistant_started_at`), or, for calls stored before migration 0022, once answered.
 * A call without a known length counts at the maximum: in progress, or its end never arrived.
 */
const SPEND_ROWS = `
  SELECT received_at,
         CASE WHEN duration_secs IS NOT NULL THEN MAX(1, (duration_secs + 59) / 60) ELSE ${MAX_MINUTES} END AS minutes
  FROM calls
  WHERE route = 'assistant' AND (assistant_started_at IS NOT NULL OR answered_at IS NOT NULL) AND received_at >= ?1
    AND call_session_id IS NOT ?4`;

/**
 * How many assistant calls are open: given to the assistant at or after ?3 (now minus the maximum length and
 * the margin), with no end yet. Older ones lost their hangup event and no longer hold a place.
 */
const OPEN_CALLS = `
  SELECT COUNT(*) FROM calls
  WHERE route = 'assistant' AND assistant_started_at >= ?3 AND ended_at IS NULL AND call_session_id IS NOT ?4`;

/** The instant before which an open assistant call is taken as over (see OPEN_CALL_MARGIN_SECS). */
function staleBefore(now: Date): string {
  return new Date(now.getTime() - (ASSISTANT_MAX_SECS + OPEN_CALL_MARGIN_SECS) * 1000).toISOString();
}

/**
 * Reads the call history and compares it with the limits. Throws if D1 fails. `leaveOut` is a call not to
 * count (the one being decided, when its event is delivered again after it was already given the assistant).
 */
export async function checkLimits(db: D1Database, config: LimitConfig, now: Date = new Date(), leaveOut: string | null = null): Promise<LimitStatus> {
  const periods = periodsAt(now);
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN received_at >= ?2 THEN 1 END), 0) AS day_calls,
         COALESCE(SUM(CASE WHEN received_at >= ?2 THEN minutes END), 0) AS day_minutes,
         COUNT(*) AS month_calls,
         COALESCE(SUM(minutes), 0) AS month_minutes,
         (${OPEN_CALLS}) AS open_calls
       FROM (${SPEND_ROWS})`,
    )
    .bind(periods.monthStartIso, periods.dayStartIso, staleBefore(now), leaveOut)
    .first<SpendRow>();
  const spend = (key: string, calls: number, minutes: number, limitCents: number): PeriodSpend => {
    const cents = minutes * config.centsPerMinute;
    return { key, calls, minutes, cents, limitCents, over: cents >= limitCents };
  };
  const daily = spend(periods.dayKey, row?.day_calls ?? 0, row?.day_minutes ?? 0, config.dailyCents);
  const monthly = spend(periods.monthKey, row?.month_calls ?? 0, row?.month_minutes ?? 0, config.monthlyCents);
  const reason: LimitReason | null = monthly.over ? "monthly_limit" : daily.over ? "daily_limit" : null;
  return { reason, daily, monthly, openCalls: row?.open_calls ?? 0 };
}

/** One line's share of the spending: the limits stay one total for the account (checkLimits). */
export interface LineSpend {
  lineId: string;
  day: { calls: number; minutes: number; cents: number };
  month: { calls: number; minutes: number; cents: number };
}

/**
 * The estimated assistant spending of the day and the month per line, counted exactly as checkLimits counts the
 * total. A call without a line (written before migration 0024 filled it) counts for `defaultLineId`. Throws if D1 fails.
 */
export async function spendByLine(db: D1Database, config: LimitConfig, defaultLineId: string, now: Date = new Date()): Promise<LineSpend[]> {
  const periods = periodsAt(now);
  const rows = await db
    .prepare(
      `SELECT COALESCE(line_id, ?5) AS line_id,
         COALESCE(SUM(CASE WHEN received_at >= ?2 THEN 1 END), 0) AS day_calls,
         COALESCE(SUM(CASE WHEN received_at >= ?2 THEN minutes END), 0) AS day_minutes,
         COUNT(*) AS month_calls,
         COALESCE(SUM(minutes), 0) AS month_minutes
       FROM (${SPEND_ROWS.replace("SELECT received_at,", "SELECT received_at, line_id,")})
       GROUP BY COALESCE(line_id, ?5) ORDER BY 1`,
    )
    .bind(periods.monthStartIso, periods.dayStartIso, staleBefore(now), null, defaultLineId)
    .all<{ line_id: string; day_calls: number; day_minutes: number; month_calls: number; month_minutes: number }>();
  return rows.results.map((r) => ({
    lineId: r.line_id,
    day: { calls: r.day_calls, minutes: r.day_minutes, cents: r.day_minutes * config.centsPerMinute },
    month: { calls: r.month_calls, minutes: r.month_minutes, cents: r.month_minutes * config.centsPerMinute },
  }));
}

/** True when the status lets one more call reach the assistant. */
export function assistantAllowed(status: LimitStatus, config: LimitConfig): boolean {
  return status.reason === null && status.openCalls < config.maxOpenCalls;
}

/**
 * Gives the call to the assistant if, at this instant, the spending is under both limits and fewer than
 * `maxOpenCalls` assistant calls are open: one conditional UPDATE, so of several webhooks arriving together
 * only as many as fit pass (D1 runs one statement at a time). The claim sets `route` to `assistant` and
 * `assistant_started_at`, from which moment the call counts at the maximum length until its end is stored.
 * A call already claimed (a redelivered event) keeps its claim. Returns false when the call does not fit,
 * or has no stored row. Throws if D1 fails.
 */
export async function claimAssistant(db: D1Database, sessionId: string, config: LimitConfig, now: Date = new Date()): Promise<boolean> {
  const periods = periodsAt(now);
  const result = await db
    .prepare(
      `UPDATE calls
       SET assistant_started_at = COALESCE(assistant_started_at, ?5), route = 'assistant', updated_at = ?5
       WHERE call_session_id = ?4 AND (route IS NULL OR route = 'assistant') AND (
         (route = 'assistant' AND assistant_started_at IS NOT NULL) OR (
           (${OPEN_CALLS}) < ?6
           AND (SELECT COALESCE(SUM(minutes), 0) FROM (${SPEND_ROWS}) WHERE received_at >= ?2) * ?7 < ?8
           AND (SELECT COALESCE(SUM(minutes), 0) FROM (${SPEND_ROWS})) * ?7 < ?9
         )
       )`,
    )
    .bind(
      periods.monthStartIso,
      periods.dayStartIso,
      staleBefore(now),
      sessionId,
      now.toISOString(),
      config.maxOpenCalls,
      config.centsPerMinute,
      config.dailyCents,
      config.monthlyCents,
    )
    .run();
  return result.meta.changes === 1;
}

// -- The once-per-period email ----------------------------------------------------------------

export interface AlertEmail {
  subject: string;
  text: string;
  /** The same message as HTML, built with the email kit. */
  html?: string;
  /** Where it goes when not EMAIL_TO: a line's own summary address (lines.ts). */
  to?: string;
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
