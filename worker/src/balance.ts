// The daily Telnyx balance check (cron job "balance_check"; README, "Low-balance alert").
//
// Telnyx is prepaid: when the balance runs out the line goes quiet. Once a day, on the first cron run at or
// after BALANCE_CHECK_TIME (Los Angeles), the job reads the balance (GET /v2/balance) and emails the owner
// when it is below LOW_BALANCE_DOLLARS. One email per low period: the period opens when the balance is found
// low and closes only when a later check finds it back at or above the threshold, so a balance that stays low
// does not email again every day.
//
// The day is claimed in D1 first (balance_checks, migration 0015), like the daily list of calls, so a doubled
// run asks Telnyx once. A failed read never touches calls and never emails by itself: it is logged as a fixed
// word, retried by the next cron runs (four a day), and only after CHECK_FAILURE_ALERT_DAYS failed days in a
// row does the owner get one "the balance check is failing" email, because a check that stopped working would
// otherwise stop protecting anything without a sign.

import { dollars, escapeHtml, footnote, paragraph, panel, shell } from "./emailkit";
import { localClock } from "./limits";
import { clock } from "./ring";

type Log = (event: string, data?: Record<string, unknown>) => void;

export interface AlertEmail {
  subject: string;
  text: string;
  html?: string;
}

const BALANCE_URL = "https://api.telnyx.com/v2/balance";
const FETCH_TIMEOUT_MS = 5000;

export const DEFAULT_CHECK_TIME = "09:00";
/**
 * Dollars. Telnyx's automatic top-up is set (README) to add money when the balance falls below $5, so a
 * balance below this means the top-up did not happen. It is also more than a day of the assistant's daily
 * spending limit ($3), which is how long the line has left at the worst.
 */
export const DEFAULT_LOW_BALANCE_DOLLARS = 4;
/** A day is read this many times (one per cron run) before it counts as a failed day. */
export const MAX_ATTEMPTS = 4;
export const CLAIM_TTL_MS = 10 * 60 * 1000;
export const ALERT_CLAIM_TTL_MS = 2 * 60 * 1000;
/** Failed days in a row before the owner hears that the check itself is failing. */
export const CHECK_FAILURE_ALERT_DAYS = 3;

/** What went wrong, as a fixed word. Never Telnyx's own text. */
export type BalanceError = "no_key" | "network" | "auth" | "http" | "format" | "currency" | "email" | "unknown";

class BalanceStepError extends Error {
  constructor(readonly code: BalanceError) {
    super(code);
    this.name = "BalanceStepError";
  }
}

// -- Reading the balance ----------------------------------------------------------------------------

/** "13.43" as 1343 US cents. Telnyx sends money as decimal strings; null for anything else. */
export function centsFrom(value: unknown): number | null {
  if (typeof value !== "string" || !/^-?\d{1,9}(\.\d{1,6})?$/.test(value.trim())) return null;
  return Math.round(Number(value.trim()) * 100);
}

/**
 * GET /v2/balance. Answers `{ "data": { "balance": "13.43", "currency": "USD", ... } }` with money as decimal
 * strings (developers.telnyx.com, "Make the first API request"). Uses `balance`, the money on the account, not
 * `available_credit`, which also counts a credit limit that does not belong to a prepaid account.
 */
export async function fetchBalanceCents(apiKey: string, doFetch: typeof fetch = (input, init) => fetch(input, init)): Promise<number> {
  if (apiKey === "") throw new BalanceStepError("no_key");
  let response: Response;
  try {
    response = await doFetch(BALANCE_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new BalanceStepError("network");
  }
  if (response.status === 401 || response.status === 403) throw new BalanceStepError("auth");
  if (!response.ok) throw new BalanceStepError("http");
  let data: { balance?: unknown; currency?: unknown } | undefined;
  try {
    data = (await response.json<{ data?: { balance?: unknown; currency?: unknown } }>()).data;
  } catch {
    throw new BalanceStepError("format");
  }
  if (data?.currency !== "USD") throw new BalanceStepError(data?.currency === undefined ? "format" : "currency");
  const cents = centsFrom(data.balance);
  if (cents === null) throw new BalanceStepError("format");
  return cents;
}

// -- Settings ---------------------------------------------------------------------------------------

/** LOW_BALANCE_DOLLARS in US cents: "4" or "4.50"; "0" switches the alert off; anything else is the default, logged. */
export function readThresholdCents(value: string | undefined, log: Log): number {
  const raw = (value ?? "").trim();
  if (raw === "") return DEFAULT_LOW_BALANCE_DOLLARS * 100;
  if (/^\d{1,5}(\.\d{1,2})?$/.test(raw)) return Math.round(Number(raw) * 100);
  log("config_error", { invalid: "LOW_BALANCE_DOLLARS" });
  return DEFAULT_LOW_BALANCE_DOLLARS * 100;
}

// -- The emails -------------------------------------------------------------------------------------

export function composeLowBalanceEmail(balanceCents: number, thresholdCents: number, dailyLimitCents: number, now: Date): AlertEmail {
  const subject = `Comms Hub: Telnyx balance is low (${dollars(balanceCents)})`;
  const days = dailyLimitCents > 0 ? Math.floor(balanceCents / dailyLimitCents) : null;
  const runway =
    days === null || balanceCents <= 0
      ? ""
      : days < 1
        ? `That is less than one day at the ${dollars(dailyLimitCents)} daily spending limit.`
        : `That is about ${days} ${days === 1 ? "day" : "days"} at the ${dollars(dailyLimitCents)} daily spending limit.`;
  const lead = `The Telnyx balance is ${dollars(balanceCents)}, below the ${dollars(thresholdCents)} alert level. When it runs out, the phone line goes quiet.`;
  const rows = [
    paragraph(lead),
    runway ? paragraph(runway) : "",
    panel(
      "What to do",
      escapeHtml("Add money in the Telnyx portal (Billing, Payments). If automatic top-up is on, it should already have added money, so check that the saved card still works."),
      "warn",
    ),
    footnote([`You get one email for each low period, not one a day. The next one comes after the balance has gone back above ${dollars(thresholdCents)} and fallen below it again.`, `Checked ${now.toISOString().slice(0, 16).replace("T", " ")} UTC.`]),
  ]
    .filter((r) => r !== "")
    .join("\n");
  return {
    subject,
    text: [
      lead,
      runway,
      "Add money in the Telnyx portal (Billing, Payments). If automatic top-up is on, it should already have added money, so check that the saved card still works.",
      `You get one email for each low period, not one a day. The next one comes after the balance has gone back above ${dollars(thresholdCents)} and fallen below it again.`,
      "",
    ]
      .filter((l, i) => i === 0 || l !== "")
      .join("\n"),
    html: shell(subject, `${dollars(balanceCents)} left. The line goes quiet when it runs out.`, rows),
  };
}

export function composeCheckFailingEmail(days: number, code: string, now: Date): AlertEmail {
  const subject = "Comms Hub: the Telnyx balance check is failing";
  const lead = `The daily check of the Telnyx balance has failed for ${days} days in a row, so a low balance would not be noticed. Calls are not affected.`;
  const detail = `The last failure was "${code}". Look for balance_check_failed in the Worker logs, then see "Low-balance alert" in worker/README.md. You get no more of these emails until a check succeeds and then fails again.`;
  const rows = [paragraph(lead), panel("What to check", escapeHtml(detail), "neutral"), footnote([`Sent ${now.toISOString().slice(0, 16).replace("T", " ")} UTC.`])].join("\n");
  return { subject, text: [lead, detail, ""].join("\n"), html: shell(subject, `Failed ${days} days in a row. Calls are not affected.`, rows) };
}

// -- The claims -------------------------------------------------------------------------------------

interface DayRow {
  day_key: string;
  status: "running" | "ok" | "failed";
  attempts: number;
  alerted_at: string | null;
  error_code: string | null;
}

/** Claims the day. Exactly one run gets true; a failed day (under the attempt limit) or an abandoned claim may be retaken. */
export async function claimCheck(db: D1Database, dayKey: string, now: Date): Promise<boolean> {
  const inserted = await db
    .prepare("INSERT OR IGNORE INTO balance_checks (day_key, status, attempts, claimed_at) VALUES (?1, 'running', 1, ?2)")
    .bind(dayKey, now.toISOString())
    .run();
  if (inserted.meta.changes === 1) return true;
  const stale = new Date(now.getTime() - CLAIM_TTL_MS).toISOString();
  const retaken = await db
    .prepare(
      `UPDATE balance_checks SET status = 'running', attempts = attempts + 1, claimed_at = ?2
       WHERE day_key = ?1 AND attempts < ?4 AND (status = 'failed' OR (status = 'running' AND claimed_at < ?3))`,
    )
    .bind(dayKey, now.toISOString(), stale, MAX_ATTEMPTS)
    .run();
  return retaken.meta.changes === 1;
}

/** Opens the low period and claims its email. True for exactly one caller; false while a period is open and emailed. */
export async function claimLowPeriod(db: D1Database, dayKey: string, balanceCents: number, now: Date): Promise<boolean> {
  const inserted = await db
    .prepare("INSERT OR IGNORE INTO balance_alerts (opened_day, claimed_at, balance_cents) VALUES (?1, ?2, ?3)")
    .bind(dayKey, now.toISOString(), balanceCents)
    .run();
  if (inserted.meta.changes === 1) return true;
  const stale = new Date(now.getTime() - ALERT_CLAIM_TTL_MS).toISOString();
  const retaken = await db
    .prepare("UPDATE balance_alerts SET claimed_at = ?1 WHERE closed_day IS NULL AND emailed_at IS NULL AND claimed_at < ?2")
    .bind(now.toISOString(), stale)
    .run();
  return retaken.meta.changes === 1;
}

// -- The job ----------------------------------------------------------------------------------------

export interface BalanceDeps {
  db: D1Database;
  /** The Telnyx API key; empty means the job does nothing. */
  apiKey: string;
  fetch?: typeof fetch;
  send: (email: AlertEmail) => Promise<void>;
  /** LOW_BALANCE_DOLLARS and BALANCE_CHECK_TIME as set. */
  lowBalanceDollars?: string;
  checkTime?: string;
  /** The assistant's daily spending limit, US cents, for the "about N days" line; 0 leaves it out. */
  dailyLimitCents: number;
  log: Log;
}

export type BalanceOutcome = "off" | "not_due" | "done" | "taken" | "ok" | "low" | "failed";

/** Sends the "check is failing" email once per failing streak. Never throws. */
async function alertIfCheckFailing(deps: BalanceDeps, today: string, now: Date): Promise<void> {
  try {
    const rows = (await deps.db.prepare("SELECT day_key, status, attempts, alerted_at, error_code FROM balance_checks ORDER BY day_key DESC LIMIT 30").all<DayRow>()).results;
    const streak: DayRow[] = [];
    for (const r of rows) {
      if (r.status === "ok") break;
      // Today's row still has attempts left, or is running: neither a failed day nor a good one yet.
      if (r.day_key >= today && r.attempts < MAX_ATTEMPTS) continue;
      streak.push(r);
    }
    const newest = streak[0];
    if (!newest || streak.length < CHECK_FAILURE_ALERT_DAYS || streak.some((r) => r.alerted_at !== null)) return;
    const claimed = await deps.db.prepare("UPDATE balance_checks SET alerted_at = ?2 WHERE day_key = ?1 AND alerted_at IS NULL").bind(newest.day_key, now.toISOString()).run();
    if (claimed.meta.changes !== 1) return;
    try {
      await deps.send(composeCheckFailingEmail(streak.length, newest.error_code ?? "unknown", now));
      deps.log("balance_check_alert_sent", { days: streak.length });
    } catch {
      await deps.db.prepare("UPDATE balance_checks SET alerted_at = NULL WHERE day_key = ?1").bind(newest.day_key).run();
      deps.log("balance_check_alert_failed", { days: streak.length });
    }
  } catch {
    deps.log("balance_check_alert_failed", {});
  }
}

/**
 * Reads the balance once a day and emails once per low period. A failure is recorded and logged as a fixed
 * word and never throws (only D1 itself being unreadable does, and the cron then logs the job as failed).
 */
export async function runBalanceCheck(deps: BalanceDeps, now: Date = new Date()): Promise<BalanceOutcome> {
  const thresholdCents = readThresholdCents(deps.lowBalanceDollars, deps.log);
  if (thresholdCents === 0 || deps.apiKey === "") return "off";
  const due = clock(deps.checkTime, DEFAULT_CHECK_TIME, "BALANCE_CHECK_TIME", deps.log);
  const { dayKey, minutes } = localClock(now);
  if (minutes < due) return "not_due";
  const db = deps.db;

  const existing = await db.prepare("SELECT day_key, status, attempts, alerted_at, error_code FROM balance_checks WHERE day_key = ?1").bind(dayKey).first<DayRow>();
  if (existing?.status === "ok") return "done";
  if (!(await claimCheck(db, dayKey, now))) {
    if (existing?.status === "failed") await alertIfCheckFailing(deps, dayKey, now);
    return "taken";
  }

  try {
    const cents = await fetchBalanceCents(deps.apiKey, deps.fetch);
    if (cents < thresholdCents) {
      if (await claimLowPeriod(db, dayKey, cents, now)) {
        try {
          await deps.send(composeLowBalanceEmail(cents, thresholdCents, deps.dailyLimitCents, now));
        } catch {
          // Release the period so the next cron run of the day sends it.
          await db.prepare("DELETE FROM balance_alerts WHERE opened_day = ?1 AND emailed_at IS NULL").bind(dayKey).run();
          throw new BalanceStepError("email");
        }
        await db.prepare("UPDATE balance_alerts SET emailed_at = ?2 WHERE opened_day = ?1").bind(dayKey, new Date().toISOString()).run();
        deps.log("balance_alert_sent", { day: dayKey });
      }
    } else {
      // Back at or above the threshold: the next low balance may email again.
      await db.prepare("UPDATE balance_alerts SET closed_day = ?1 WHERE closed_day IS NULL").bind(dayKey).run();
    }
    await db
      .prepare("UPDATE balance_checks SET status = 'ok', checked_at = ?2, balance_cents = ?3, error_code = NULL WHERE day_key = ?1")
      .bind(dayKey, new Date().toISOString(), cents)
      .run();
    deps.log("balance_check", { day: dayKey, outcome: cents < thresholdCents ? "low" : "ok" });
    return cents < thresholdCents ? "low" : "ok";
  } catch (error) {
    const code: BalanceError = error instanceof BalanceStepError ? error.code : "unknown";
    deps.log("balance_check_failed", { day: dayKey, reason: code, attempt: (existing?.attempts ?? 0) + 1 });
    await db.prepare("UPDATE balance_checks SET status = 'failed', checked_at = ?2, error_code = ?3 WHERE day_key = ?1").bind(dayKey, new Date().toISOString(), code).run();
    await alertIfCheckFailing(deps, dayKey, now);
    return "failed";
  }
}
