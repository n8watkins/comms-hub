import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeState, encodeState } from "../src/events";
import { addBlock, addVoicemail, listState, removeBlock, removeVoicemail } from "../src/blocklist";
import { periodsAt } from "../src/limits";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type SentEmail, type TestKeys } from "./helpers";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let sent: SentEmail[];
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  // A fixed afternoon in Los Angeles: "today" and "this month" never change between seeding a call and
  // checking the limits, whatever time the suite runs.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 11, 15, 22, 0));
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

async function row(sessionId = "sess-1") {
  return env.DB.prepare("SELECT * FROM calls WHERE call_session_id = ?1").bind(sessionId).first<Record<string, unknown>>();
}

/**
 * An answered assistant call that lasted `secs`, received `minutesAgo` minutes ago, but never before the
 * start of today in Los Angeles: these calls belong to "today", also when the tests run just after midnight.
 */
async function seedAssistantCall(sessionId: string, secs: number | null, minutesAgo = 1, route = "assistant", answered = true) {
  const now = Date.now();
  const at = new Date(Math.max(now - minutesAgo * 60_000, Date.parse(periodsAt(new Date(now)).dayStartIso))).toISOString();
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, received_at, route, answered_at, duration_secs, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?2)`,
  )
    .bind(sessionId, at, route, answered ? at : null, secs)
    .run();
}

describe("block list", () => {
  it("rejects a blocked caller without answering, stores route blocked, and issues no other command", async () => {
    await addBlock(env.DB, "+15555550100", "test");
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["reject"]);
    const reject = telnyx.last("reject");
    expect(reject?.callControlId).toBe("v3:cc-1");
    expect(reject?.body).toEqual({ cause: "CALL_REJECTED", command_id: "reject-sess-1" });
    expect(await row()).toMatchObject({ route: "blocked", from_number: "+15555550100", status: "initiated" });
  });

  it("blocks before the spam flag and before the spending limit", async () => {
    await addBlock(env.DB, "+15555550100", null);
    await seedAssistantCall("old", 36_000);
    await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }));
    expect(telnyx.actions()).toEqual(["reject"]);
    expect(sent).toHaveLength(0);
  });

  it("does not touch calls from other numbers", async () => {
    await addBlock(env.DB, "+15555550123", null);
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.actions()).toEqual(["answer"]);
    expect((await row())?.route).toBe("assistant");
  });

  it("keeps a blocked call counted as blocked through its hangup", async () => {
    await addBlock(env.DB, "+15555550100", null);
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.hangup", { start_time: INITIATED.start_time, hangup_cause: "call_rejected", hangup_source: "callee" }));
    expect(await row()).toMatchObject({ route: "blocked", status: "completed", hangup_cause: "call_rejected" });
    expect(telnyx.actions()).toEqual(["reject"]);
  });

  it("answers 200 and never answers the call when the reject command fails", async () => {
    await addBlock(env.DB, "+15555550100", null);
    telnyx.fail = () => 500;
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["reject"]);
  });

  it("fails open when D1 cannot be read: the call is answered, not rejected (with voicemail, as the spending limit cannot be read either)", async () => {
    const broken = { ...testEnv, DB: { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database };
    const res = await send(callEvent("call.initiated", INITIATED), broken);
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(decodeState(telnyx.last("answer")?.body.client_state)).toEqual({ c: "v3:cc-1", s: "greeting" });
  });
});

describe("voicemail list", () => {
  // Ringing the owner first is on, so a listed number that skipped it shows the list also skips ringing.
  const ringing = () => ({ ...makeEnv(keys, sent, {}, { RING_MODE: "cell", QUIET_START: "00:00", QUIET_END: "00:00" }), OWNER_CELL: "+15555550123" }) as Env;

  it("answers a listed number with the voicemail greeting: no assistant, no ringing, reason voicemail_list", async () => {
    await addVoicemail(env.DB, "+15555550100", "test");
    const res = await send(callEvent("call.initiated", { ...INITIATED, call_control_id: "v3:cc-1", call_session_id: "sess-1", connection_id: "conn-1" }), ringing());
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["answer"]);
    const answer = telnyx.last("answer");
    expect(answer?.body.assistant).toBeUndefined();
    expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "greeting" });
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "voicemail_list" });
  });

  it("goes to voicemail whatever the spending, and sends no limit email", async () => {
    await addVoicemail(env.DB, "+15555550100", null);
    await seedAssistantCall("old", 53 * 60);
    await send(callEvent("call.initiated", INITIATED));
    expect((await row())?.fallback_reason).toBe("voicemail_list");
    expect(sent).toHaveLength(0);
  });

  it("loses to the block list: a number on both lists is rejected", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO blocked_numbers (number, created_at) VALUES ('+15555550100', 'x')"),
      env.DB.prepare("INSERT INTO voicemail_numbers (number, created_at) VALUES ('+15555550100', 'x')"),
    ]);
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.actions()).toEqual(["reject"]);
    expect((await row())?.route).toBe("blocked");
  });

  it("does not touch calls from other numbers", async () => {
    await addVoicemail(env.DB, "+15555550123", null);
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect((await row())?.route).toBe("assistant");
  });

  it("never stops a call when its table cannot be read: the call goes on as if the number were not listed", async () => {
    // Every query works except the voicemail list's (as before migration 0008 is applied).
    const real = env.DB;
    const db = new Proxy(real, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("voicemail_numbers")) throw new Error("no such table: voicemail_numbers");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const res = await send(callEvent("call.initiated", INITIATED), { ...testEnv, DB: db });
    expect(res.status).toBe(200);
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect((await row())?.route).toBe("assistant");
  });

  it("moves a number between the lists: each one takes it off the other", async () => {
    await addBlock(env.DB, "+15555550100", null);
    await addVoicemail(env.DB, "+15555550100", null);
    expect(await listState(env.DB, "+15555550100")).toEqual({ blocked: false, voicemail: true });
    await addBlock(env.DB, "+15555550100", null);
    expect(await listState(env.DB, "+15555550100")).toEqual({ blocked: true, voicemail: false });
    await removeBlock(env.DB, "+15555550100");
    await addVoicemail(env.DB, "+15555550100", null);
    await removeVoicemail(env.DB, "+15555550100");
    expect(await listState(env.DB, "+15555550100")).toEqual({ blocked: false, voicemail: false });
    expect(await listState(env.DB, null)).toEqual({ blocked: false, voicemail: false });
  });
});

describe("spending limit", () => {
  it("counts whole minutes rounded up, at least one, and ignores unanswered, voicemail and blocked calls", async () => {
    // 61 s -> 2 min, 1 s -> 1 min, still in progress (no duration) -> the 6 minute maximum = 9 min = 51.3 cents.
    await seedAssistantCall("a", 61);
    await seedAssistantCall("b", 1);
    await seedAssistantCall("c", null);
    await seedAssistantCall("d", 600, 1, "voicemail");
    await seedAssistantCall("e", 600, 1, "blocked");
    await seedAssistantCall("f", 600, 1, "assistant", false);
    const { checkLimits, readLimitConfig } = await import("../src/limits");
    const status = await checkLimits(env.DB, readLimitConfig(testEnv));
    expect(status.daily).toMatchObject({ calls: 3, minutes: 9 });
    expect(status.daily.cents).toBeCloseTo(51.3);
    expect(status.monthly).toMatchObject({ calls: 3, minutes: 9 });
    expect(status.reason).toBeNull();
  });

  it("sends the call to voicemail with daily_limit once the daily estimate reaches the limit", async () => {
    // 53 minutes at 5.7 cents = 302.1 cents, over the 300 cent daily limit.
    await seedAssistantCall("old", 53 * 60);
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.actions()).toEqual(["answer"]);
    const answer = telnyx.last("answer");
    expect(answer?.body.assistant).toBeUndefined();
    expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "greeting" });
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "daily_limit" });
  });

  it("is at the limit, not only over it", async () => {
    await seedAssistantCall("old", 60);
    await send(callEvent("call.initiated", INITIATED), makeEnv(keys, sent, {}, { DAILY_LIMIT_CENTS: "5.7" }));
    expect((await row())?.fallback_reason).toBe("daily_limit");
  });

  it("uses monthly_limit when the month is over its limit", async () => {
    await seedAssistantCall("old", 60);
    await send(callEvent("call.initiated", INITIATED), makeEnv(keys, sent, {}, { MONTHLY_LIMIT_CENTS: "5" }));
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "monthly_limit" });
  });

  it("still reaches the assistant just under the limit, and does not email", async () => {
    await seedAssistantCall("old", 52 * 60); // 296.4 cents
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(sent).toHaveLength(0);
  });

  it("falls back to the defaults when the variables are not usable", async () => {
    await seedAssistantCall("old", 53 * 60);
    await send(callEvent("call.initiated", INITIATED), makeEnv(keys, sent, {}, { DAILY_LIMIT_CENTS: "lots", ASSISTANT_CENTS_PER_MINUTE: "" }));
    expect((await row())?.fallback_reason).toBe("daily_limit");
  });

  it("emails the owner once when the limit is first hit, with the amount, the count and the consequence", async () => {
    await seedAssistantCall("old", 53 * 60);
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.initiated", { ...INITIATED }, "evt-second"));
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toBe("owner@example.test");
    expect(mail.subject).toBe("Comms Hub: daily spending limit reached");
    expect(mail.text).toContain("$3.02");
    expect(mail.text).toContain("limit $3.00");
    expect(mail.text).toContain("across 1 assistant call");
    expect(mail.text).toContain("voicemail");
    expect(mail.text).toContain("midnight Pacific");
    expect(mail.text).not.toMatch(/https?:\/\//);
  });

  it("emails exactly once even when calls arrive at the same moment", async () => {
    await seedAssistantCall("old", 53 * 60);
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        send(callEvent("call.initiated", { ...INITIATED, call_session_id: `s${n}`, call_control_id: `cc${n}` }, `evt-c-${n}`)),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(sent).toHaveLength(1);
    const alerts = await env.DB.prepare("SELECT period_kind, emailed_at FROM limit_alerts").all<{ period_kind: string; emailed_at: string | null }>();
    expect(alerts.results).toHaveLength(1);
    expect(alerts.results[0]?.emailed_at).not.toBeNull();
  });

  it("sends a separate monthly email, and none again for the same month", async () => {
    await seedAssistantCall("old", 60);
    const monthly = makeEnv(keys, sent, {}, { MONTHLY_LIMIT_CENTS: "5" });
    await send(callEvent("call.initiated", INITIATED), monthly);
    await send(callEvent("call.initiated", INITIATED, "evt-again"), monthly);
    expect(sent.map((m) => m.subject)).toEqual(["Comms Hub: monthly spending limit reached"]);
    expect(sent[0]?.text).toContain("end of the month");
  });

  it("releases the claim when the email fails, so the next call sends it", async () => {
    await seedAssistantCall("old", 53 * 60);
    let fail = true;
    const flaky = makeEnv(keys, sent, { failSend: () => fail });
    const res = await send(callEvent("call.initiated", INITIATED), flaky);
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(sent).toHaveLength(0);
    fail = false;
    await send(callEvent("call.initiated", INITIATED, "evt-retry"), flaky);
    expect(sent).toHaveLength(1);
  });

  it("does not check the limit for a spam-flagged call, which goes to voicemail anyway", async () => {
    await seedAssistantCall("old", 53 * 60);
    await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }));
    expect(await row()).toMatchObject({ route: "voicemail", screening: "flagged" });
    expect(sent).toHaveLength(0);
  });

  it("sends the call to voicemail, not the assistant, and does not email when D1 cannot be read", async () => {
    const broken = { ...testEnv, DB: { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database };
    const res = await send(callEvent("call.initiated", INITIATED), broken);
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
    expect(decodeState(telnyx.last("answer")?.body.client_state)).toEqual({ c: "v3:cc-1", s: "greeting" });
    expect(sent).toHaveLength(0);
  });

  it("does not interrupt a call in progress", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await seedAssistantCall("later", 99 * 60);
    await send(callEvent("call.answered", { client_state: encodeState({ c: "v3:cc-1", s: "ai" }) }));
    expect(telnyx.actions()).toEqual(["answer"]);
  });
});

describe("apology from the failover Worker", () => {
  it("hangs up when the apology has been spoken", async () => {
    await send(callEvent("call.speak.ended", { client_state: encodeState({ c: "v3:cc-1", s: "apology" }), status: "completed" }));
    expect(telnyx.actions()).toEqual(["hangup"]);
  });
});
