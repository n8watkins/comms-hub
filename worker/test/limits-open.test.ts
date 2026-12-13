// The spending limit against calls still in progress: a call given to the assistant counts at the
// assistant's maximum length until its real length is stored, at most MAX_OPEN_ASSISTANT_CALLS (pinned to 3
// in vitest.config.ts and test/helpers.ts) are open at once, and both are decided in one statement, so a
// burst of webhooks arriving together cannot all pass.

import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outcomeFor } from "../src/emailkit";
import { decodeState } from "../src/events";
import { voicemailReason } from "../src/voicemail";
import { ASSISTANT_MAX_SECS, checkLimits, claimAssistant, OPEN_CALL_MARGIN_SECS, periodsAt, readLimitConfig } from "../src/limits";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type SentEmail, type TestKeys } from "./helpers";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let sent: SentEmail[];
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

// A fixed afternoon in Los Angeles (14:00 PST on 15 December 2026), as in guardrails.test.ts.
const NOW = Date.UTC(2026, 11, 15, 22, 0);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await resetDb();
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  sent = [];
  testEnv = makeEnv(keys, sent);
  worker = makeWorker(telnyx);
});

afterEach(() => {
  vi.useRealTimers();
});

async function send(event: unknown, e: Env = testEnv): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), e);
}

async function row(sessionId: string) {
  return env.DB.prepare("SELECT * FROM calls WHERE call_session_id = ?1").bind(sessionId).first<Record<string, unknown>>();
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** A call the assistant took `minutesAgo` minutes ago; `secs` null means it has not ended. */
async function seedClaimed(sessionId: string, minutesAgo: number, secs: number | null): Promise<void> {
  const at = iso(Date.now() - minutesAgo * 60_000);
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, received_at, route, assistant_started_at, answered_at, ended_at, duration_secs, updated_at)
     VALUES (?1, ?2, 'assistant', ?2, ?2, ?3, ?4, ?2)`,
  )
    .bind(sessionId, at, secs === null ? null : iso(Date.parse(at) + secs * 1000), secs)
    .run();
}

/** A finished assistant call of today with this many billed minutes (spend only, nothing open). */
async function seedSpend(sessionId: string, minutes: number): Promise<void> {
  await seedClaimed(sessionId, 1, minutes * 60);
}

const initiated = (n: number) => callEvent("call.initiated", { ...INITIATED, call_session_id: `burst-${n}`, call_control_id: `v3:cc-burst-${n}` }, `evt-burst-${n}`);

/** Which call control ids were answered with the assistant, and which with the voicemail greeting. */
function answers(): { assistant: string[]; voicemail: string[] } {
  const all = telnyx.commands.filter((c) => c.action === "answer");
  return {
    assistant: all.filter((c) => c.body.assistant !== undefined).map((c) => c.callControlId).sort(),
    voicemail: all.filter((c) => c.body.assistant === undefined && decodeState(c.body.client_state)?.s === "greeting").map((c) => c.callControlId).sort(),
  };
}

describe("a burst of calls at the same moment", () => {
  it("gives the assistant to at most MAX_OPEN_ASSISTANT_CALLS of them; the rest get voicemail", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, n) => send(initiated(n))));
    expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    const { assistant, voicemail } = answers();
    expect(assistant).toHaveLength(3);
    expect(voicemail).toHaveLength(9);
    // Every caller is answered exactly once: nobody is left in silence.
    expect(telnyx.commands.filter((c) => c.action === "answer")).toHaveLength(12);
    const rows = await env.DB.prepare("SELECT route, fallback_reason, assistant_started_at FROM calls WHERE call_session_id LIKE 'burst-%'").all<{
      route: string;
      fallback_reason: string | null;
      assistant_started_at: string | null;
    }>();
    expect(rows.results.filter((r) => r.route === "assistant" && r.assistant_started_at !== null)).toHaveLength(3);
    expect(rows.results.filter((r) => r.route === "voicemail")).toHaveLength(9);
    expect(new Set(rows.results.filter((r) => r.route === "voicemail").map((r) => r.fallback_reason))).toEqual(new Set(["open_calls_limit"]));
    // Not a spending limit: no limit email.
    expect(sent).toHaveLength(0);
  });

  it("stops at the spending limit too, counting each new call at its maximum length", async () => {
    // 41 minutes so far = 233.7 cents, under 300: one call gets in. Counted at 6 minutes, that is 47 minutes
    // = 267.9 cents, still under: a second gets in. 53 minutes = 302.1 cents: everyone else gets voicemail,
    // whatever the open-call cap. Before this change every one of the ten would have reached the assistant.
    await seedSpend("old", 41);
    const many = makeEnv(keys, sent, {}, { MAX_OPEN_ASSISTANT_CALLS: "50" });
    const results = await Promise.all(Array.from({ length: 10 }, (_, n) => send(initiated(n), many)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(answers().assistant).toHaveLength(2);
    expect(answers().voicemail).toHaveLength(8);
    const reasons = await env.DB.prepare("SELECT DISTINCT fallback_reason AS r FROM calls WHERE route = 'voicemail'").all<{ r: string }>();
    expect(reasons.results.map((r) => r.r)).toEqual(["daily_limit"]);
    // One email for the day, however many calls hit the limit together.
    expect(sent.map((m) => m.subject)).toEqual(["Comms Hub: daily spending limit reached"]);
    const status = await checkLimits(env.DB, readLimitConfig(many));
    expect(status.daily.minutes).toBe(41 + 2 * 6);
    expect(status.daily.cents).toBeLessThan(300 + 6 * 5.7);
  });

  it("with MAX_OPEN_ASSISTANT_CALLS 0, sends every call to voicemail", async () => {
    await send(initiated(1), makeEnv(keys, sent, {}, { MAX_OPEN_ASSISTANT_CALLS: "0" }));
    expect(answers()).toEqual({ assistant: [], voicemail: ["v3:cc-burst-1"] });
    expect(await row("burst-1")).toMatchObject({ route: "voicemail", fallback_reason: "open_calls_limit" });
  });
});

describe("calls in progress", () => {
  it("count at the maximum length while open, and at their real length once ended", async () => {
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect((await row("sess-1"))?.assistant_started_at).toBe(iso(NOW));
    let status = await checkLimits(env.DB, readLimitConfig(testEnv));
    expect(status).toMatchObject({ openCalls: 1, daily: { calls: 1, minutes: ASSISTANT_MAX_SECS / 60 } });

    // Answered, then hung up 61 seconds later: 2 billed minutes, and the place is free again.
    await send(callEvent("call.answered", { call_control_id: "v3:cc-1" }, "evt-ans", iso(NOW)));
    await send(callEvent("call.hangup", { call_control_id: "v3:cc-1", hangup_cause: "normal_clearing" }, "evt-hup", iso(NOW + 61_000)));
    status = await checkLimits(env.DB, readLimitConfig(testEnv));
    expect(status).toMatchObject({ openCalls: 0, daily: { calls: 1, minutes: 2 } });
  });

  it("hold a place until they end: with the cap full, the next call gets voicemail, and after a hangup it gets the assistant", async () => {
    await seedClaimed("a", 1, null);
    await seedClaimed("b", 2, null);
    await seedClaimed("c", 3, null);
    await send(initiated(1));
    expect(await row("burst-1")).toMatchObject({ route: "voicemail", fallback_reason: "open_calls_limit" });
    await env.DB.prepare("UPDATE calls SET ended_at = ?1, duration_secs = 30 WHERE call_session_id = 'a'").bind(iso(NOW)).run();
    await send(initiated(2));
    expect(await row("burst-2")).toMatchObject({ route: "assistant" });
    expect(answers().assistant).toEqual(["v3:cc-burst-2"]);
  });

  it("stop holding a place once their end is overdue (a lost hangup event), but still count at the maximum", async () => {
    const overdue = (ASSISTANT_MAX_SECS + OPEN_CALL_MARGIN_SECS) / 60 + 1;
    await seedClaimed("lost-1", overdue, null);
    await seedClaimed("lost-2", overdue, null);
    await seedClaimed("lost-3", overdue + 30, null);
    const status = await checkLimits(env.DB, readLimitConfig(testEnv));
    expect(status.openCalls).toBe(0);
    // Each still counts at the 6 minute maximum it could have cost: no more, and never growing.
    expect(status.daily).toMatchObject({ calls: 3, minutes: 18 });
    await send(initiated(1));
    expect(answers().assistant).toEqual(["v3:cc-burst-1"]);

    // Just inside the margin, a call without an end still holds its place.
    await seedClaimed("recent", overdue - 2, null);
    expect((await checkLimits(env.DB, readLimitConfig(testEnv))).openCalls).toBe(2);
  });

  it("let a redelivered call.initiated keep its own place, even when it was the last one", async () => {
    await seedClaimed("a", 1, null);
    await seedClaimed("b", 2, null);
    // Both answers fail with a retryable error: the event answers 5xx and Telnyx sends it again.
    telnyx.fail = () => 500;
    expect((await send(callEvent("call.initiated", INITIATED, "evt-first"))).status).toBeGreaterThanOrEqual(500);
    expect((await row("sess-1"))?.assistant_started_at).toBe(iso(NOW));
    telnyx.fail = () => null;
    expect((await send(callEvent("call.initiated", INITIATED, "evt-first"))).status).toBe(200);
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(await row("sess-1")).toMatchObject({ route: "assistant", fallback_reason: null });
  });
});

describe("the next day and the next month", () => {
  it("release the daily limit at midnight Pacific, with yesterday's open calls overdue by then", async () => {
    await seedSpend("old", 53);
    await seedClaimed("late", 1, null);
    await send(initiated(1));
    expect(await row("burst-1")).toMatchObject({ route: "voicemail", fallback_reason: "daily_limit" });
    // 00:30 the next day in Los Angeles.
    vi.setSystemTime(Date.parse(periodsAt(new Date(NOW)).dayStartIso) + 24.5 * 3600_000);
    await send(initiated(2));
    expect(await row("burst-2")).toMatchObject({ route: "assistant" });
  });

  it("release the monthly limit when the month changes", async () => {
    await seedSpend("old", 10);
    const monthly = makeEnv(keys, sent, {}, { MONTHLY_LIMIT_CENTS: "50" });
    await send(initiated(1), monthly);
    expect(await row("burst-1")).toMatchObject({ route: "voicemail", fallback_reason: "monthly_limit" });
    vi.setSystemTime(Date.UTC(2027, 0, 1, 9, 0)); // 1 January 2027, 01:00 in Los Angeles.
    await send(initiated(2), monthly);
    expect(await row("burst-2")).toMatchObject({ route: "assistant" });
  });
});

describe("when the limits cannot be read", () => {
  /** D1 works, except for the statements named. */
  function failing(match: (sql: string) => boolean): D1Database {
    return new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (match(sql)) throw new Error("D1_ERROR: simulated");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  it("answers with the voicemail greeting, never the assistant, when the first check fails", async () => {
    const db = failing((sql) => sql.includes("AS open_calls"));
    const res = await send(callEvent("call.initiated", INITIATED), { ...testEnv, DB: db });
    expect(res.status).toBe(200);
    expect(answers()).toEqual({ assistant: [], voicemail: ["v3:cc-1"] });
    expect(await row("sess-1")).toMatchObject({ route: "voicemail", fallback_reason: "limit_unavailable" });
    expect(sent).toHaveLength(0);
  });

  it("answers with the voicemail greeting when the claim itself fails", async () => {
    const db = failing((sql) => sql.includes("SET assistant_started_at"));
    const res = await send(callEvent("call.initiated", INITIATED), { ...testEnv, DB: db });
    expect(res.status).toBe(200);
    expect(answers()).toEqual({ assistant: [], voicemail: ["v3:cc-1"] });
    expect(await row("sess-1")).toMatchObject({ route: "voicemail", fallback_reason: "limit_unavailable", assistant_started_at: null });
  });

  it("answers with the voicemail greeting when the call's row could not be stored, since it could not be counted", async () => {
    const db = failing((sql) => sql.includes("INSERT INTO calls (\n  call_session_id, call_control_id"));
    const res = await send(callEvent("call.initiated", INITIATED), { ...testEnv, DB: db });
    expect(res.status).toBe(200);
    expect(answers()).toEqual({ assistant: [], voicemail: ["v3:cc-1"] });
  });
});

describe("the owner's words for the two new reasons", () => {
  it("say why the call went to voicemail, not that the assistant could not start", () => {
    const outcome = (reason: string) =>
      outcomeFor({ route: "voicemail", endedBy: "", silent: false, durationSecs: 30, fallbackReason: reason, screening: "clear", assistantName: "Hazel" });
    expect(outcome("open_calls_limit")).toEqual({ text: "Voicemail: Hazel was on too many calls", tone: "warn" });
    expect(outcome("limit_unavailable")).toEqual({ text: "Voicemail: spending could not be checked", tone: "warn" });
    expect(voicemailReason({ screening: "clear", fallback_reason: "open_calls_limit" }, "Hazel")).toBe(
      "Hazel was already on as many calls as allowed at once, so this one went to voicemail.",
    );
    expect(voicemailReason({ screening: "clear", fallback_reason: "limit_unavailable" }, "Hazel")).toBe("The spending limit could not be checked, so Hazel did not pick up.");
  });
});

describe("claimAssistant", () => {
  it("refuses a call that has no stored row, and one already moved to voicemail", async () => {
    const config = readLimitConfig(testEnv);
    expect(await claimAssistant(env.DB, "nobody", config)).toBe(false);
    await env.DB.prepare("INSERT INTO calls (call_session_id, received_at, route, fallback_reason, updated_at) VALUES ('vm', ?1, 'voicemail', 'x', ?1)").bind(iso(NOW)).run();
    expect(await claimAssistant(env.DB, "vm", config)).toBe(false);
    expect((await row("vm"))?.route).toBe("voicemail");
  });
});

describe("after ringing the owner", () => {
  const APP_SIP_URI = "sip:gencredtestuser@sip.telnyx.com";
  const ringing = (): Env => ({ ...makeEnv(keys, sent, {}, { RING_MODE: "app", QUIET_START: "00:00", QUIET_END: "00:00" }), APP_SIP_URI });
  const CALL = { ...INITIATED, connection_id: "conn-test-1" };

  it("does not ring at all when the cap is already full: straight to voicemail", async () => {
    await seedClaimed("a", 1, null);
    await seedClaimed("b", 1, null);
    await seedClaimed("c", 1, null);
    await send(callEvent("call.initiated", CALL), ringing());
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(await row("sess-1")).toMatchObject({ route: "voicemail", fallback_reason: "open_calls_limit" });
  });

  it("checks again when the ringing falls through: a place taken meanwhile means voicemail", async () => {
    const e = ringing();
    await send(callEvent("call.initiated", CALL), e);
    expect(telnyx.actions()).toContain("dial");
    expect(telnyx.actions()).not.toContain("answer");
    const dial = telnyx.last("dial");
    // While the app rang, three other calls reached the assistant.
    await seedClaimed("a", 0, null);
    await seedClaimed("b", 0, null);
    await seedClaimed("c", 0, null);
    await send(
      callEvent("call.hangup", { call_control_id: "v3:leg-app", call_session_id: "v3:leg-app-session", direction: "outgoing", hangup_cause: "timeout", client_state: dial?.body.client_state }, "evt-app-timeout"),
      e,
    );
    const answer = telnyx.last("answer");
    expect(answer?.body.assistant).toBeUndefined();
    expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "greeting" });
    expect(await row("sess-1")).toMatchObject({ route: "voicemail", fallback_reason: "open_calls_limit" });
  });

  it("gives the assistant after the ringing when a place is free, and counts the call from then", async () => {
    const e = ringing();
    await send(callEvent("call.initiated", CALL), e);
    const dial = telnyx.last("dial");
    vi.setSystemTime(NOW + 15_000);
    await send(
      callEvent("call.hangup", { call_control_id: "v3:leg-app", call_session_id: "v3:leg-app-session", direction: "outgoing", hangup_cause: "timeout", client_state: dial?.body.client_state }, "evt-app-timeout"),
      e,
    );
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(await row("sess-1")).toMatchObject({ route: "assistant", assistant_started_at: iso(NOW + 15_000) });
  });
});
