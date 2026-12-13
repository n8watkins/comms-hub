// Where the three lanes meet: ringing the owner first (ring.ts), the call emails, page and recordings,
// and Google contacts and calendar (google/). Each test drives the real Worker with fake Telnyx and
// fake Google, from the first webhook to the email the owner reads.

import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorker, scheduledJobs } from "../src/index";
import { buildCallLink } from "../src/links";
import { runJobs } from "../src/scheduled";
import { createTelnyxClient } from "../src/telnyx";
import { zonedTimeToUtc } from "../src/google/time";
import { FakeGoogle } from "./googlefake";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, resetDb, signedRequest, TEST_LINK_SECRET, type SentEmail, type TestKeys } from "./helpers";

// Obviously fake values: a test-only SIP address and 555 numbers.
const APP_SIP_URI = "sip:gencredtestuser@sip.telnyx.com";
const OWNER_CELL = "+15555550123";
const CALLER = INITIATED.from;
const CALL = { ...INITIATED, connection_id: "conn-test-1" };
const APP = { call_control_id: "v3:leg-app", call_session_id: "v3:leg-app-session", call_leg_id: "leg-app" };
const CELL = { call_control_id: "v3:leg-cell", call_session_id: "v3:leg-cell-session", call_leg_id: "leg-cell" };
// Monday 2026-12-07, 10:00 in Los Angeles: inside the meeting rules, and quiet hours are off below.
const NOW = Date.UTC(2026, 11, 7, 18, 0);
const at = (secs: number): string => new Date(NOW + secs * 1000).toISOString();
const ORIGIN = "https://hub.example.test";
const AUDIO = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);

let keys: TestKeys;
let telnyx: FakeTelnyx;
let google: FakeGoogle;
let sent: SentEmail[];
let testEnv: Env;
let worker: ReturnType<typeof createWorker>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await resetDb();
  for (const o of (await env.RECORDINGS.list()).objects) await env.RECORDINGS.delete(o.key);
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  telnyx.files.set("https://rec.example.test/1.mp3", { bytes: AUDIO });
  google = new FakeGoogle();
  sent = [];
  worker = createWorker({
    makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: telnyx.fetch }),
    makeGoogle: () => google.client(),
  });
  testEnv = {
    ...makeEnv(keys, sent, {}, { RING_MODE: "app_then_cell", QUIET_START: "00:00", QUIET_END: "00:00" }),
    APP_SIP_URI,
    OWNER_CELL,
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "client-secret",
    GOOGLE_REFRESH_TOKEN: "refresh-token",
  };
  // A fresh contacts cache with the caller in it, so the caller card needs no Google request.
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES (?1, 'people/c1', 'Alex Example', 'Alex', 'Example Staffing', 'alex.private@example.test', 0, ?2)",
    ).bind(CALLER, new Date(NOW).toISOString()),
    env.DB.prepare("INSERT INTO google_state (key, value) VALUES ('contacts_refreshed_at', ?1)").bind(new Date(NOW).toISOString()),
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

async function post(path: string, body: unknown): Promise<Response> {
  return worker.fetch(await signedRequest(keys, path, body), testEnv);
}

const send = (event: unknown): Promise<Response> => post("/telnyx/events", event);

function lastState(action: string): string {
  const found = [...telnyx.commands].reverse().find((c) => c.action === action);
  if (typeof found?.body.client_state !== "string") throw new Error(`no client_state on ${action}`);
  return found.body.client_state;
}

function dialState(to: string): string {
  const found = [...telnyx.commands].reverse().find((c) => c.action === "dial" && c.body.to === to);
  if (typeof found?.body.client_state !== "string") throw new Error(`no dial to ${to}`);
  return found.body.client_state;
}

async function tool(name: "find-times" | "hold-time", args: Record<string, unknown>, callControlId = "v3:cc-1") {
  const res = await post(`/telnyx/tools/${name}`, { call_control_id: callControlId, ...args });
  return { status: res.status, body: await res.json<Record<string, unknown>>() };
}

async function callerCard(): Promise<Record<string, string>> {
  const res = await post("/telnyx/variables", {
    data: { record_type: "event", event_type: "assistant.initialization", id: "init-1", payload: { telnyx_end_user_target: CALLER, call_control_id: "v3:cc-1" } },
  });
  return (await res.json<{ dynamic_variables: Record<string, string> }>()).dynamic_variables;
}

async function insight(summary: Record<string, unknown>): Promise<Response> {
  return post("/telnyx/insight", {
    record_type: "event",
    event_type: "conversation_insight_result",
    payload: { conversation_id: "conv-1", status: "completed", insight_group_id: "g1", results: [{ insight_id: "i1", result: JSON.stringify(summary) }], metadata: {} },
  });
}

async function row(): Promise<Record<string, unknown> | null> {
  return env.DB.prepare("SELECT * FROM calls WHERE call_session_id = 'sess-1'").first<Record<string, unknown>>();
}

describe("a call the owner answers himself", () => {
  async function ownerAnswersOnTheCell(): Promise<void> {
    await send(callEvent("call.initiated", CALL));
    await send(callEvent("call.hangup", { ...APP, direction: "outgoing", start_time: at(1), hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }, undefined, at(16)));
    await send(callEvent("call.answered", { ...CELL, start_time: at(17), client_state: dialState(OWNER_CELL) }, undefined, at(25)));
    await send(callEvent("call.gather.ended", { ...CELL, status: "valid", digits: "1", client_state: lastState("gather_using_speak") }));
    await send(callEvent("call.bridged", { ...CELL, client_state: lastState("bridge") }));
    await send(callEvent("call.answered", { client_state: lastState("client_state_update") }, undefined, at(27)));
    await send(callEvent("call.hangup", { ...CELL, start_time: at(17), hangup_cause: "normal_clearing", client_state: lastState("bridge") }, undefined, at(240)));
    await send(callEvent("call.hangup", { start_time: at(0), hangup_cause: "normal_clearing", hangup_source: "callee", client_state: lastState("client_state_update") }, undefined, at(241)));
  }

  it("involves no assistant, no Google, no tools and no email", async () => {
    await ownerAnswersOnTheCell();
    expect(await row()).toMatchObject({ route: "human", answered_by: "cell", app_ring_secs: 15, cell_ring_secs: 8, status: "completed" });
    // The talk time counts from the caller's answer (the bridge), not from the first ring.
    expect((await row())?.duration_secs).toBe(214);
    expect(telnyx.commands.some((c) => c.action === "answer")).toBe(false);

    // The assistant's tools refuse this call even with its real call control id.
    const find = await tool("find-times", { kind: "call" });
    const hold = await tool("hold-time", { kind: "call", start: at(86_400), caller_name: "Alex Example", reason: "x", email: "a@example.test" });
    expect([find.status, find.body.status, hold.status, hold.body.status]).toEqual([403, "rejected", 403, "rejected"]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM call_tool_state").first<number>("n")).toBe(0);

    // Nothing asked Google and nothing was emailed: there is no summary for a call the owner took.
    expect(google.requests).toEqual([]);
    expect(sent).toEqual([]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM bookings").first<number>("n")).toBe(0);
  });

  it("shows on the call page as answered on the cell, with the ring times", async () => {
    await ownerAnswersOnTheCell();
    const view = await buildCallLink(ORIGIN, TEST_LINK_SECRET, "view", "sess-1", 3600);
    const html = await (await worker.fetch(new Request(view!), testEnv)).text();
    expect(html).toContain("<b>You answered on your cell</b>");
    expect(html).toContain('<span class="nw">3 min 34 s call</span> &middot; <span class="nw">App rang 15 s</span> &middot; <span class="nw">Cell rang 8 s</span>');
    expect(html).toContain("You took this call yourself, so there is no summary or transcript from Hazel.");
    expect(html).not.toContain("<h2>Transcript</h2>");
    // No cost for a call the owner took himself.
    expect(html).not.toContain('<span class="nw">about ');
    // Block and Send to voicemail still sit where they always do.
    expect(html).toContain("<h2>This number</h2>");
    expect(html).toContain(">Send to voicemail</a>");
  });
});

describe("a call that rings the owner, then goes to the assistant", () => {
  it("gets the caller card, the calendar tools, flags, the summary email and the recording", async () => {
    await send(callEvent("call.initiated", CALL));
    await send(callEvent("call.hangup", { ...APP, direction: "outgoing", start_time: at(1), hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }, undefined, at(16)));
    await send(callEvent("call.hangup", { ...CELL, start_time: at(17), hangup_cause: "timeout", client_state: dialState(OWNER_CELL) }, undefined, at(37)));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    await send(callEvent("call.answered", { client_state: lastState("answer") }, undefined, at(38)));
    expect(await row()).toMatchObject({ route: "assistant", status: "answered", app_ring_secs: 15, cell_ring_secs: 20 });

    // The caller card: the contact, never an email address or anything from earlier calls.
    const card = await callerCard();
    expect(card).toMatchObject({ caller_known: "true", first_name: "Alex", email_on_file: "true", has_called_before: "false" });
    expect(JSON.stringify(card)).not.toContain("example.test");

    // The calendar tools work for this call, and the hold is tied to it.
    const find = await tool("find-times", { kind: "call", preferred_day: "2026-12-08" });
    expect(find.body.status).toBe("ok");
    const start = new Date(zonedTimeToUtc(2026, 12, 8, 9, 0, "America/Los_Angeles")).toISOString();
    const hold = await tool("hold-time", { kind: "call", start, caller_name: "Alex Example", reason: "A platform role" });
    expect(hold.body.status).toBe("held");
    expect(await env.DB.prepare("SELECT call_control_id FROM bookings WHERE status = 'pending'").first<string>("call_control_id")).toBe("v3:cc-1");

    // The rest of the assistant flow: transcript, hang up, recording copy, end of call.
    await send(callEvent("call.conversation.created", { conversation_id: "conv-1" }));
    await send(
      callEvent("call.conversation.ended", {
        conversation_id: "conv-1",
        reason: "assistant_hangup",
        messages: [
          { role: "assistant", content: "Hi, this is Hazel.", sent_at: at(39) },
          { role: "user", content: "Hi, it's Alex about a platform role.", sent_at: at(42) },
        ],
      }),
    );
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:cc-1");
    await send(
      callEvent("call.recording.saved", {
        recording_id: "rec-1",
        recording_started_at: at(38),
        recording_ended_at: at(158),
        recording_urls: { mp3: "https://rec.example.test/1.mp3" },
      }),
    );
    expect(await env.RECORDINGS.head("recordings/sess-1.mp3")).not.toBeNull();
    await send(callEvent("call.hangup", { start_time: at(0), hangup_cause: "normal_clearing", hangup_source: "callee", client_state: lastState("answer") }, undefined, at(158)));
    // Only the assistant's two minutes count, not the 37 seconds of ringing.
    expect((await row())?.duration_secs).toBe(120);

    // The summary: flags stored, one email with the proposed time, both media buttons and the ring times.
    expect(await (await insight({ caller_name: "Alex Example", caller_type: "recruiter", gist: "A platform role.", flags: ["claimed_authority_or_urgency"], ended_by: "message_taken" })).text()).toBe("emailed");
    expect(await env.DB.prepare("SELECT flag FROM insight_flags WHERE conversation_id = 'conv-1'").first<string>("flag")).toBe("claimed_authority_or_urgency");
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.html).toContain("Proposed time");
    expect(mail.html).toContain(">Confirm</a>");
    expect(mail.html).toContain(">Listen</a>");
    expect(mail.html).toContain(">Read transcript</a>");
    expect(mail.text).toContain("2 min call. Estimated cost:");
    expect(mail.text).toContain("App rang 15 s. Cell rang 20 s");
    expect(mail.text).toContain("Claimed authority or urgency");
    // The insight arriving again sends nothing more.
    expect(await (await insight({ caller_name: "Alex Example" })).text()).toBe("duplicate");
    expect(sent).toHaveLength(1);
  });
});

describe("the calendar tools", () => {
  for (const route of ["human", "voicemail", "blocked"] as const) {
    it(`refuse a call on the ${route} route, without asking Google`, async () => {
      await env.DB.prepare(
        "INSERT INTO calls (call_session_id, call_control_id, from_number, received_at, route, status, updated_at) VALUES ('s-x', 'cc-x', ?1, ?2, ?3, 'answered', ?2)",
      )
        .bind(CALLER, new Date(NOW - 60_000).toISOString(), route)
        .run();
      const find = await tool("find-times", { kind: "call" }, "cc-x");
      const hold = await tool("hold-time", { kind: "call", start: at(86_400), caller_name: "Alex", reason: "x", email: "a@example.test" }, "cc-x");
      expect([find.status, find.body.status, hold.status, hold.body.status]).toEqual([403, "rejected", 403, "rejected"]);
      expect(google.requests).toEqual([]);
    });
  }

  it("refuse a call that is still ringing the owner (no route yet)", async () => {
    await send(callEvent("call.initiated", CALL));
    expect((await row())?.route).toBeNull();
    expect((await tool("find-times", { kind: "call" })).body.status).toBe("rejected");
    expect(google.requests).toEqual([]);
  });
});

describe("the cron trigger", () => {
  it("runs every scheduled job", () => {
    expect(scheduledJobs(testEnv, () => google.client()).map((j) => j.name)).toEqual(["contacts_refresh", "hold_expiry", "daily_digest", "weekly_summary", "db_backup", "retention", "balance_check"]);
  });

  it("keeps going when one job fails: every job runs and each failure is logged", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const ran: string[] = [];
    const results = await runJobs(
      [
        {
          name: "throws",
          run: () => {
            throw new Error("sync boom");
          },
        },
        { name: "rejects", run: () => Promise.reject(new Error("async boom")) },
        { name: "works", run: () => Promise.resolve(ran.push("works")) },
      ],
      (event, data) => logged.push({ event, ...data }),
    );
    expect(results).toEqual([
      { name: "throws", ok: false },
      { name: "rejects", ok: false },
      { name: "works", ok: true },
    ]);
    expect(ran).toEqual(["works"]);
    expect(logged).toEqual([
      { event: "scheduled_job_failed", job: "throws", message: "Error: sync boom" },
      { event: "scheduled_job_failed", job: "rejects", message: "Error: async boom" },
    ]);
  });

  it("still expires holds and emails the owner when the contacts refresh fails", async () => {
    await env.DB.prepare(
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, guest_name, reason, created_at, expires_at)
       VALUES ('b1', 'pending', 'call', ?1, ?1, ?2, 'Alex Example', 'A platform role', ?3, ?3)`,
    )
      .bind(at(86_400), CALLER, at(-3600))
      .run();
    await env.DB.prepare("UPDATE google_state SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'contacts_refreshed_at'").run();
    let calls = 0;
    const flaky = createWorker({
      makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: telnyx.fetch }),
      // The first job to ask for Google (the contacts refresh) gets an error; the hold expiry works.
      makeGoogle: () => {
        calls += 1;
        if (calls === 1) throw new Error("google down");
        return google.client();
      },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await flaky.scheduled(null, testEnv);
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(lines.some((l) => l.includes('"event":"scheduled_job_failed"') && l.includes('"job":"contacts_refresh"'))).toBe(true);
    expect(await env.DB.prepare("SELECT status FROM bookings WHERE id = 'b1'").first<string>("status")).toBe("expired");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Hold expired: Alex Example");
    expect(sent[0]?.html).toContain("Proposed time expired");
    expect(sent[0]?.html).toContain(`href="tel:${CALLER}"`);
  });
});
