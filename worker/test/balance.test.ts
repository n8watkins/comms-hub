// The daily Telnyx balance check (src/balance.ts): reading GET /v2/balance, one email per low period, the
// once-a-day claim, and what a failed read does (logged with a fixed word, retried, never an email a run).

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ALERT_CLAIM_TTL_MS,
  CHECK_FAILURE_ALERT_DAYS,
  MAX_ATTEMPTS,
  centsFrom,
  claimLowPeriod,
  composeLowBalanceEmail,
  fetchBalanceCents,
  readThresholdCents,
  runBalanceCheck,
  type AlertEmail,
  type BalanceDeps,
} from "../src/balance";
import { runJobs } from "../src/scheduled";
import { scheduledJobs } from "../src/index";
import { makeEnv, makeKeys, resetDb, type SentEmail } from "./helpers";

// Wednesday, Dec 9 2026 in Los Angeles is PST (UTC-8): 09:05 there is 17:05 UTC.
const at = (day: number, hh: number, mm: number): Date => new Date(Date.UTC(2026, 11, day, hh, mm));
const NINE = (day: number, n = 0): Date => at(day, 17, 5 + n * 15);
const API_KEY = "test-telnyx-key-xyz";

let logged: Array<Record<string, unknown>>;
let emails: AlertEmail[];
let failEmail = false;
/** What the fake Telnyx answers next: a balance string, or a failure. */
let answer: { balance?: string; status?: number; network?: boolean; body?: string; currency?: string };
let requests: Array<{ url: string; method: string; authorization: string | null }>;

beforeEach(async () => {
  await resetDb();
  logged = [];
  emails = [];
  failEmail = false;
  answer = { balance: "13.43" };
  requests = [];
});

const fakeFetch: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  requests.push({ url, method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("authorization") });
  if (answer.network) return Promise.reject(new TypeError("network down"));
  if (answer.status && answer.status !== 200) return Promise.resolve(new Response("{}", { status: answer.status }));
  if (answer.body !== undefined) return Promise.resolve(new Response(answer.body, { status: 200 }));
  const data = { record_type: "balance", pending: "0.00", credit_limit: "0.00", balance: answer.balance, available_credit: answer.balance, currency: answer.currency ?? "USD" };
  return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
};

function deps(over: Partial<BalanceDeps> = {}): BalanceDeps {
  return {
    db: env.DB,
    apiKey: API_KEY,
    fetch: fakeFetch,
    send: (email) => {
      if (failEmail) return Promise.reject(new Error("email down"));
      emails.push(email);
      return Promise.resolve();
    },
    lowBalanceDollars: "4",
    checkTime: "09:00",
    dailyLimitCents: 300,
    log: (event, data) => logged.push({ event, ...data }),
    ...over,
  };
}

describe("reading the balance", () => {
  it("asks GET /v2/balance with the key and reads the decimal string as cents", async () => {
    expect(await fetchBalanceCents(API_KEY, fakeFetch)).toBe(1343);
    expect(requests).toEqual([{ url: "https://api.telnyx.com/v2/balance", method: "GET", authorization: `Bearer ${API_KEY}` }]);
    answer = { balance: "0.07" };
    expect(await fetchBalanceCents(API_KEY, fakeFetch)).toBe(7);
    answer = { balance: "-2.50" };
    expect(await fetchBalanceCents(API_KEY, fakeFetch)).toBe(-250);
    answer = { balance: "4" };
    expect(await fetchBalanceCents(API_KEY, fakeFetch)).toBe(400);
  });

  it.each([
    ["a key that is refused", { status: 401 }, "auth"],
    ["a forbidden key", { status: 403 }, "auth"],
    ["a server error", { status: 500 }, "http"],
    ["no network", { network: true }, "network"],
    ["an answer that is not JSON", { body: "<html>" }, "format"],
    ["an answer without a balance", { body: JSON.stringify({ data: { currency: "USD" } }) }, "format"],
    ["a balance that is not a number", { balance: "lots" }, "format"],
    ["an answer without a currency", { body: JSON.stringify({ data: { balance: "5.00" } }) }, "format"],
    ["another currency", { balance: "5.00", currency: "EUR" }, "currency"],
  ] as const)("fails with a fixed word for %s", async (_name, next, code) => {
    answer = next;
    await expect(fetchBalanceCents(API_KEY, fakeFetch)).rejects.toMatchObject({ code });
  });

  it("refuses to ask without a key", async () => {
    await expect(fetchBalanceCents("", fakeFetch)).rejects.toMatchObject({ code: "no_key" });
    expect(requests).toEqual([]);
  });

  it("reads money only from decimal strings", () => {
    expect(centsFrom("13.43")).toBe(1343);
    expect(centsFrom(13.43)).toBeNull();
    expect(centsFrom("1e3")).toBeNull();
    expect(centsFrom("")).toBeNull();
    expect(centsFrom(null)).toBeNull();
  });
});

describe("the threshold setting", () => {
  it("is dollars; empty is $4; 0 is off; a bad value is $4 and logged", () => {
    const log = (event: string, data?: Record<string, unknown>): number => logged.push({ event, ...data });
    expect(readThresholdCents("4", log)).toBe(400);
    expect(readThresholdCents("7.50", log)).toBe(750);
    expect(readThresholdCents("", log)).toBe(400);
    expect(readThresholdCents(undefined, log)).toBe(400);
    expect(readThresholdCents("0", log)).toBe(0);
    expect(logged).toEqual([]);
    expect(readThresholdCents("four", log)).toBe(400);
    expect(readThresholdCents("-3", log)).toBe(400);
    expect(logged).toEqual([
      { event: "config_error", invalid: "LOW_BALANCE_DOLLARS" },
      { event: "config_error", invalid: "LOW_BALANCE_DOLLARS" },
    ]);
  });
});

describe("the daily check", () => {
  it("does nothing before the check time, with the alert switched off, or without a key", async () => {
    expect(await runBalanceCheck(deps(), at(9, 16, 45))).toBe("not_due");
    expect(await runBalanceCheck(deps({ lowBalanceDollars: "0" }), NINE(9))).toBe("off");
    expect(await runBalanceCheck(deps({ apiKey: "" }), NINE(9))).toBe("off");
    expect(requests).toEqual([]);
  });

  it("reads a healthy balance once a day and sends nothing", async () => {
    answer = { balance: "13.43" };
    expect(await runBalanceCheck(deps(), NINE(9))).toBe("ok");
    expect(await runBalanceCheck(deps(), NINE(9, 1))).toBe("done");
    expect(await runBalanceCheck(deps(), at(9, 23, 0))).toBe("done");
    expect(requests).toHaveLength(1);
    expect(emails).toEqual([]);
    expect(await env.DB.prepare("SELECT status, balance_cents, error_code FROM balance_checks").first()).toMatchObject({ status: "ok", balance_cents: 1343, error_code: null });
    // The next Los Angeles day is read again.
    expect(await runBalanceCheck(deps(), NINE(10))).toBe("ok");
    expect(requests).toHaveLength(2);
  });

  it("emails when the balance is below the threshold, with dollars and the days left", async () => {
    answer = { balance: "3.42" };
    expect(await runBalanceCheck(deps(), NINE(9))).toBe("low");
    expect(emails).toHaveLength(1);
    const email = emails[0];
    expect(email?.subject).toBe("Comms Hub: Telnyx balance is low ($3.42)");
    expect(email?.text).toContain("The Telnyx balance is $3.42, below the $4.00 alert level.");
    expect(email?.text).toContain("about 1 day at the $3.00 daily spending limit");
    expect(email?.html).toContain("$3.42");
    expect(JSON.stringify(email)).not.toMatch(/cents|342/);
    expect(JSON.stringify([email, logged])).not.toContain(API_KEY);
    expect(await env.DB.prepare("SELECT opened_day, balance_cents, closed_day FROM balance_alerts").first()).toMatchObject({ opened_day: "2026-12-09", balance_cents: 342, closed_day: null });
  });

  it("treats exactly the threshold as fine", async () => {
    answer = { balance: "4.00" };
    expect(await runBalanceCheck(deps(), NINE(9))).toBe("ok");
    expect(emails).toEqual([]);
  });

  it("emails once per low period, not once a day, and again only after the balance went back above", async () => {
    answer = { balance: "3.00" };
    expect(await runBalanceCheck(deps(), NINE(9))).toBe("low");
    answer = { balance: "2.00" };
    expect(await runBalanceCheck(deps(), NINE(10))).toBe("low");
    answer = { balance: "0.50" };
    expect(await runBalanceCheck(deps(), NINE(11))).toBe("low");
    expect(emails).toHaveLength(1);

    // A top-up: back above the threshold closes the period.
    answer = { balance: "14.00" };
    expect(await runBalanceCheck(deps(), NINE(12))).toBe("ok");
    expect(await env.DB.prepare("SELECT closed_day FROM balance_alerts").first()).toMatchObject({ closed_day: "2026-12-12" });
    answer = { balance: "9.00" };
    expect(await runBalanceCheck(deps(), NINE(13))).toBe("ok");
    expect(emails).toHaveLength(1);

    // Low again: a new period, a second email.
    answer = { balance: "3.99" };
    expect(await runBalanceCheck(deps(), NINE(14))).toBe("low");
    expect(emails).toHaveLength(2);
    expect(emails[1]?.subject).toBe("Comms Hub: Telnyx balance is low ($3.99)");
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM balance_alerts").first<{ n: number }>())?.n).toBe(2);
  });

  it("asks Telnyx and emails once when two runs overlap", async () => {
    answer = { balance: "1.00" };
    const results = await Promise.all([runBalanceCheck(deps(), NINE(9)), runBalanceCheck(deps(), NINE(9))]);
    expect(results.filter((r) => r === "low")).toHaveLength(1);
    expect(emails).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });

  it("takes the low period's claim back only when its run died", async () => {
    expect(await claimLowPeriod(env.DB, "2026-12-09", 100, NINE(9))).toBe(true);
    expect(await claimLowPeriod(env.DB, "2026-12-10", 100, NINE(9))).toBe(false);
    expect(await claimLowPeriod(env.DB, "2026-12-10", 100, new Date(NINE(9).getTime() + ALERT_CLAIM_TTL_MS + 1000))).toBe(true);
    await env.DB.prepare("UPDATE balance_alerts SET emailed_at = 't'").run();
    expect(await claimLowPeriod(env.DB, "2026-12-11", 100, new Date(NINE(9).getTime() + 10 * ALERT_CLAIM_TTL_MS))).toBe(false);
  });

  it("uses an email-friendly runway line for a balance under a day, and none for an empty balance", () => {
    expect(composeLowBalanceEmail(250, 400, 300, NINE(9)).text).toContain("less than one day at the $3.00 daily spending limit");
    expect(composeLowBalanceEmail(0, 400, 300, NINE(9)).text).not.toContain("daily spending limit");
    expect(composeLowBalanceEmail(1000, 400, 0, NINE(9)).text).not.toContain("daily spending limit");
    expect(composeLowBalanceEmail(-150, 400, 300, NINE(9)).subject).toContain("1.50");
  });
});

describe("a failed read", () => {
  it("is logged with a fixed word, records the day, and sends no email", async () => {
    answer = { status: 500 };
    expect(await runBalanceCheck(deps(), NINE(9))).toBe("failed");
    expect(logged.find((l) => l.event === "balance_check_failed")).toEqual({ event: "balance_check_failed", day: "2026-12-09", reason: "http", attempt: 1 });
    expect(await env.DB.prepare("SELECT status, attempts, error_code FROM balance_checks").first()).toMatchObject({ status: "failed", attempts: 1, error_code: "http" });
    expect(emails).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain(API_KEY);
  });

  it("is retried by the next cron run and, once it works, handled normally", async () => {
    answer = { network: true };
    expect(await runBalanceCheck(deps(), NINE(9, 0))).toBe("failed");
    answer = { balance: "2.00" };
    expect(await runBalanceCheck(deps(), NINE(9, 1))).toBe("low");
    expect(emails).toHaveLength(1);
    expect(await env.DB.prepare("SELECT status, attempts FROM balance_checks").first()).toMatchObject({ status: "ok", attempts: 2 });
  });

  it("stops trying after MAX_ATTEMPTS a day, so a down Telnyx is not asked every 15 minutes", async () => {
    answer = { network: true };
    const outcomes: string[] = [];
    for (let n = 0; n < MAX_ATTEMPTS + 3; n++) outcomes.push(await runBalanceCheck(deps(), NINE(9, n)));
    expect(outcomes).toEqual(["failed", "failed", "failed", "failed", "taken", "taken", "taken"]);
    expect(requests).toHaveLength(MAX_ATTEMPTS);
    expect(emails).toEqual([]);
  });

  /** One whole day of failing runs. */
  async function failDay(day: number): Promise<void> {
    for (let n = 0; n < MAX_ATTEMPTS; n++) await runBalanceCheck(deps(), NINE(day, n));
  }

  it("emails once, after several failed days in a row, that the check itself is failing", async () => {
    answer = { status: 401 };
    for (let day = 9; day < 9 + CHECK_FAILURE_ALERT_DAYS - 1; day++) await failDay(day);
    expect(emails).toEqual([]);
    await failDay(9 + CHECK_FAILURE_ALERT_DAYS - 1);
    expect(emails).toHaveLength(1);
    expect(emails[0]?.subject).toBe("Comms Hub: the Telnyx balance check is failing");
    expect(emails[0]?.text).toContain('"auth"');
    expect(emails[0]?.text).toContain("Calls are not affected");
    await failDay(20);
    await failDay(21);
    expect(emails).toHaveLength(1);
    // A good day ends the streak: the next streak may email again.
    answer = { balance: "9.00" };
    expect(await runBalanceCheck(deps(), NINE(22))).toBe("ok");
    answer = { status: 401 };
    for (let day = 23; day < 23 + CHECK_FAILURE_ALERT_DAYS; day++) await failDay(day);
    expect(emails).toHaveLength(2);
  });

  it("does not email about a failing check when a good day came in between", async () => {
    answer = { status: 500 };
    await failDay(9);
    await failDay(10);
    answer = { balance: "9.00" };
    expect(await runBalanceCheck(deps(), NINE(11))).toBe("ok");
    answer = { status: 500 };
    await failDay(12);
    await failDay(13);
    expect(emails).toEqual([]);
  });

  it("releases the low period when the email fails, so the next run sends it once", async () => {
    answer = { balance: "1.00" };
    failEmail = true;
    expect(await runBalanceCheck(deps(), NINE(9, 0))).toBe("failed");
    expect(await env.DB.prepare("SELECT error_code FROM balance_checks").first()).toMatchObject({ error_code: "email" });
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM balance_alerts").first<{ n: number }>())?.n).toBe(0);
    failEmail = false;
    expect(await runBalanceCheck(deps(), NINE(9, 1))).toBe("low");
    expect(emails).toHaveLength(1);
    expect(await runBalanceCheck(deps(), NINE(9, 2))).toBe("done");
    expect(emails).toHaveLength(1);
  });
});

describe("in the cron trigger", () => {
  it("runs as its own job, sends through the Worker's email path, and a failing Telnyx stops nothing else", async () => {
    const keys = await makeKeys();
    const sent: SentEmail[] = [];
    const testEnv = makeEnv(keys, sent, {}, { LOW_BALANCE_DOLLARS: "4", CALL_EMAILS: "each" });
    answer = { balance: "1.25" };
    const results = await runJobs(scheduledJobs(testEnv, () => null, () => NINE(9), fakeFetch), (event, data) => logged.push({ event, ...data }));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.map((r) => r.name)).toContain("balance_check");
    expect(sent.filter((m) => m.subject.includes("Telnyx balance is low"))).toHaveLength(1);
    expect(sent[0]?.to).toBe("owner@example.test");

    await env.DB.prepare("DELETE FROM balance_checks").run();
    sent.length = 0;
    answer = { network: true };
    const again = await runJobs(scheduledJobs(testEnv, () => null, () => NINE(10), fakeFetch), () => undefined);
    expect(again.every((r) => r.ok)).toBe(true);
    expect(sent).toEqual([]);
    expect(await env.DB.prepare("SELECT status, error_code FROM balance_checks WHERE day_key = '2026-12-10'").first()).toMatchObject({ status: "failed", error_code: "network" });
  });
});
