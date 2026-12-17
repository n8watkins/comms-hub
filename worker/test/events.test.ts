import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { decodeState, voicemailGreeting, VOICEMAIL_VOICE } from "../src/events";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  await resetDb();
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  testEnv = makeEnv(keys, []);
  worker = makeWorker(telnyx);
});

async function send(event: unknown, e: Env = testEnv): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), e);
}

async function row(sessionId = "sess-1") {
  return env.DB.prepare("SELECT * FROM calls WHERE call_session_id = ?1").bind(sessionId).first<Record<string, unknown>>();
}

async function count(table: string): Promise<number> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n ?? 0;
}

/** The client_state Telnyx would echo back on the next event, taken from the command we sent. */
function stateOf(action: string): string {
  const state = telnyx.last(action)?.body.client_state;
  if (typeof state !== "string") throw new Error(`no client_state on ${action}`);
  return state;
}

describe("clear call", () => {
  it("answers with the assistant attached, carries the route in client_state, and records the call", async () => {
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(telnyx.actions()).toEqual(["answer"]);
    const answer = telnyx.last("answer");
    expect(answer?.callControlId).toBe("v3:cc-1");
    expect(answer?.authorization).toBe("Bearer test-api-key");
    expect(answer?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(answer?.body.command_id).toBe("answer-sess-1");
    expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "ai" });
    expect(await row()).toMatchObject({
      call_control_id: "v3:cc-1",
      call_leg_id: "leg-1",
      from_number: "+15555550100",
      to_number: "+15555550199",
      direction: "incoming",
      started_at: "2026-12-01T10:00:00.000Z",
      screening: "clear",
      route: "assistant",
      status: "initiated",
    });
    expect(String((await row())?.received_at)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it("treats a missing screening field as not flagged", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, caller_id_name: undefined }));
    expect((await row())?.route).toBe("assistant");
  });

  it("does not speak or record when the assistant call is answered", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.answered", { client_state: stateOf("answer") }));
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(await row()).toMatchObject({ status: "answered" });
  });

  it("stores the conversation and why it ended, then the hangup with duration", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.created", { conversation_id: "conv-1" }));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "hangup" }));
    await send(callEvent("call.hangup", { start_time: INITIATED.start_time, hangup_cause: "normal_clearing", hangup_source: "caller" }, "h1", "2026-12-01T10:02:05.000Z"));
    expect(await row()).toMatchObject({
      conversation_id: "conv-1",
      end_reason: "hangup",
      status: "completed",
      duration_secs: 125,
      hangup_cause: "normal_clearing",
      hangup_source: "caller",
      ended_at: "2026-12-01T10:02:05.000Z",
    });
  });

  it("hangs up when the assistant stops, so a silent caller is not left on an open line", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.created", { conversation_id: "conv-1" }));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "timeout" }));
    expect(telnyx.actions()).toEqual(["answer", "hangup"]);
    expect(telnyx.last("hangup")?.body.command_id).toBe("hangup-sess-1");
    expect(await row()).toMatchObject({ end_reason: "timeout" });
  });

  it("does not hang up when the assistant handed the call to someone else", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "transfer" }, "t1"));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "handoff" }, "t2"));
    expect(telnyx.actions()).toEqual(["answer"]);
  });
});

describe("flagged call", () => {
  it("runs answer, greeting, beep and recording, then hangs up", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }));
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
    expect(await row()).toMatchObject({ screening: "flagged", screening_signal: "call_screening_result", route: "voicemail" });

    await send(callEvent("call.answered", { client_state: stateOf("answer") }));
    const speak = telnyx.last("speak");
    const VOICEMAIL_GREETING = voicemailGreeting("Alex Example");
    expect(VOICEMAIL_GREETING).toBe("You've reached Alex Example. Please leave a message after the tone.");
    expect(voicemailGreeting(undefined)).toBe("Please leave a message after the tone.");
    expect(speak?.body).toMatchObject({ payload: VOICEMAIL_GREETING, payload_type: "text", voice: VOICEMAIL_VOICE });
    expect(speak?.body.command_id).toBe("speak-sess-1");

    // Recording must wait for the greeting to finish: nothing yet.
    expect(telnyx.actions()).toEqual(["answer", "speak"]);
    await send(callEvent("call.speak.ended", { status: "completed", client_state: stateOf("speak") }));
    expect(telnyx.last("record_start")?.body).toMatchObject({ format: "mp3", channels: "single", play_beep: true, max_length: 120, command_id: "record-sess-1" });

    await send(
      callEvent("call.recording.saved", {
        call_control_id: undefined,
        client_state: stateOf("record_start"),
        recording_started_at: "2026-12-01T10:00:08.000Z",
        recording_ended_at: "2026-12-01T10:00:38.000Z",
        recording_urls: { mp3: "https://rec.example.test/1.mp3" },
      }),
    );
    expect(telnyx.last("hangup")).toMatchObject({ callControlId: "v3:cc-1", body: { command_id: "hangup-sess-1" } });
    expect(await row()).toMatchObject({ recording_url: "https://rec.example.test/1.mp3", recording_secs: 30 });
  });

  it("flags on the caller name when there is no screening result", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, caller_id_name: "SPAM LIKELY" }));
    expect(await row()).toMatchObject({ route: "voicemail", screening_signal: "caller_id_name" });
  });

  it("does not record when the caller hung up during the greeting", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }));
    await send(callEvent("call.answered", { client_state: stateOf("answer") }));
    await send(callEvent("call.speak.ended", { status: "call_hangup", client_state: stateOf("speak") }));
    expect(telnyx.actions()).toEqual(["answer", "speak"]);
  });

  it("hangs up after a recording saved without client_state, using the stored route", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }));
    await send(callEvent("call.recording.saved", { call_control_id: undefined, recording_urls: { wav: "https://rec.example.test/1.wav" } }));
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:cc-1");
  });

  it("ignores a hangup command that fails because the caller already left, but retries a server error", async () => {
    const saved = callEvent("call.recording.saved", { client_state: btoa(JSON.stringify({ c: "v3:cc-1", s: "record" })) });
    telnyx.fail = () => 422;
    expect((await send(saved)).status).toBe(200);
    telnyx.fail = () => 503;
    expect((await send(callEvent("call.recording.saved", { client_state: btoa(JSON.stringify({ c: "v3:cc-1", s: "record" })) }))).status).toBe(500);
  });
});

describe("assistant failures fall back to voicemail", () => {
  it("speaks the greeting when the assistant conversation fails to start", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.start_failed", { reason: "service_error", client_state: stateOf("answer") }));
    expect(telnyx.last("speak")?.body.payload).toBe(voicemailGreeting("Alex Example"));
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "assistant_start_failed:service_error" });
    // The rest of the voicemail chain continues from the new state.
    await send(callEvent("call.speak.ended", { status: "completed", client_state: stateOf("speak") }));
    expect(telnyx.actions()).toContain("record_start");
  });

  it("falls back to a plain answer when the assistant answer command fails", async () => {
    telnyx.fail = (c) => (c.action === "answer" && c.body.assistant ? 422 : null);
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(telnyx.commands.map((c) => [c.action, Boolean(c.body.assistant)])).toEqual([
      ["answer", true],
      ["answer", false],
    ]);
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "assistant_answer_failed" });
    await send(callEvent("call.answered", { client_state: stateOf("answer") }));
    expect(telnyx.actions()).toContain("speak");
  });

  it("falls back on a network failure too", async () => {
    telnyx.fail = (c) => (c.body.assistant ? "network" : null);
    expect((await send(callEvent("call.initiated", INITIATED))).status).toBe(200);
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
  });

  it("answers voicemail when no assistant id is configured", async () => {
    await send(callEvent("call.initiated", INITIATED), { ...testEnv, ASSISTANT_ID: "" });
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "no_assistant_configured" });
  });
});

describe("command failure", () => {
  it("returns 5xx when even the plain answer fails, and the redelivery is processed from scratch", async () => {
    telnyx.fail = () => 503;
    const event = callEvent("call.initiated", INITIATED, "init-1");
    expect((await send(event)).status).toBe(500);
    expect(await count("events")).toBe(0);
    telnyx.fail = () => null;
    expect(await (await send(event)).text()).toBe("handled");
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(await row()).toMatchObject({ route: "assistant" });
    expect(await count("events")).toBe(1);
  });

  it("returns 5xx when the greeting cannot be spoken", async () => {
    telnyx.fail = (c) => (c.action === "speak" ? 500 : null);
    const res = await send(callEvent("call.answered", { client_state: btoa(JSON.stringify({ c: "v3:cc-1", s: "greeting" })) }));
    expect(res.status).toBe(500);
  });
});

describe("database failure", () => {
  const brokenEnv = (): Env => ({
    ...testEnv,
    DB: {
      prepare: () => {
        throw new Error("db down");
      },
    } as unknown as D1Database,
  });

  it("answers a clear call with the voicemail greeting, since the spending limit cannot be read, and takes the message", async () => {
    const e = brokenEnv();
    const res = await send(callEvent("call.initiated", INITIATED), e);
    expect(res.status).toBe(200);
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
    await send(callEvent("call.answered", { client_state: stateOf("answer") }), e);
    await send(callEvent("call.speak.ended", { status: "completed", client_state: stateOf("speak") }), e);
    await send(callEvent("call.recording.saved", { call_control_id: undefined, client_state: stateOf("record_start") }), e);
    expect(telnyx.actions()).toEqual(["answer", "speak", "record_start", "hangup"]);
  });

  it("still runs the whole voicemail flow from client_state alone", async () => {
    const e = brokenEnv();
    await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }), e);
    await send(callEvent("call.answered", { client_state: stateOf("answer") }), e);
    await send(callEvent("call.speak.ended", { status: "completed", client_state: stateOf("speak") }), e);
    await send(callEvent("call.recording.saved", { call_control_id: undefined, client_state: stateOf("record_start") }), e);
    expect(telnyx.actions()).toEqual(["answer", "speak", "record_start", "hangup"]);
  });
});

describe("idempotency and ordering", () => {
  it("handles a duplicate delivery of the same event once", async () => {
    const event = callEvent("call.initiated", INITIATED, "dup-1");
    expect(await (await send(event)).text()).toBe("handled");
    expect(await (await send(event)).text()).toBe("duplicate");
    expect(telnyx.commands).toHaveLength(1);
    expect(await count("calls")).toBe(1);
    expect(await count("events")).toBe(1);
  });

  it("keeps the same command ids when a different event id repeats the work", async () => {
    await send(callEvent("call.initiated", INITIATED, "a"));
    await send(callEvent("call.initiated", INITIATED, "b"));
    expect(telnyx.commands.map((c) => c.body.command_id)).toEqual(["answer-sess-1", "answer-sess-1"]);
    expect(await count("calls")).toBe(1);
  });

  it("builds the same history when events arrive out of order", async () => {
    // hangup, recording, answered and conversation first; call.initiated last.
    await send(callEvent("call.hangup", { start_time: INITIATED.start_time, hangup_cause: "normal_clearing" }, "h", "2026-12-01T10:01:00.000Z"));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-9", reason: "hangup" }));
    await send(callEvent("call.answered", { client_state: stateOf_ai() }, "a", "2026-12-01T10:00:02.000Z"));
    await send(callEvent("call.initiated", INITIATED));
    expect(await row()).toMatchObject({
      status: "completed",
      duration_secs: 60,
      conversation_id: "conv-9",
      end_reason: "hangup",
      from_number: "+15555550100",
      route: "assistant",
      answered_at: "2026-12-01T10:00:02.000Z",
    });
    expect(await count("calls")).toBe(1);
  });

  it("never moves the status backwards", async () => {
    await send(callEvent("call.hangup", { start_time: INITIATED.start_time }));
    await send(callEvent("call.answered", {}));
    expect((await row())?.status).toBe("completed");
  });

  it("keeps a voicemail fallback even if call.initiated is processed later", async () => {
    await send(callEvent("call.conversation.start_failed", { reason: "invalid_request" }));
    await send(callEvent("call.initiated", INITIATED));
    expect(await row()).toMatchObject({ route: "voicemail", from_number: "+15555550100" });
  });

  it("stores the event types and payload field names, never values", async () => {
    await send(callEvent("call.initiated", INITIATED, "i1"));
    await send(callEvent("call.something.new", { surprise: "SECRET-VALUE" }, "n1"));
    const rows = (await env.DB.prepare("SELECT event_id, event_type, payload_keys FROM events ORDER BY event_id").all<{
      event_id: string;
      event_type: string;
      payload_keys: string;
    }>()).results;
    expect(rows.map((r) => r.event_type)).toEqual(["call.initiated", "call.something.new"]);
    expect(rows[0]?.payload_keys).toContain("caller_id_name");
    expect(rows[0]?.payload_keys).toContain("shaken_stir_attestation");
    expect(rows[1]?.payload_keys).toContain("surprise");
    expect(JSON.stringify(rows)).not.toContain("SECRET-VALUE");
    expect(JSON.stringify(rows)).not.toContain("+1555");
  });

  it("stores the carrier's STIR/SHAKEN verdict from call.initiated, first value wins, and nothing when it is missing", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, shaken_stir_attestation: "A", shaken_stir_validated: true }, "v1"));
    expect(await row()).toMatchObject({ caller_attestation: "A", caller_attestation_validated: 1 });
    // A later event never changes it.
    await send(callEvent("call.initiated", { ...INITIATED, shaken_stir_attestation: "C", shaken_stir_validated: false }, "v2"));
    expect(await row()).toMatchObject({ caller_attestation: "A", caller_attestation_validated: 1 });

    await resetDb();
    await send(callEvent("call.initiated", { ...INITIATED, shaken_stir_attestation: "b", shaken_stir_validated: false }, "v3"));
    expect(await row()).toMatchObject({ caller_attestation: "B", caller_attestation_validated: 0 });

    await resetDb();
    const without: Record<string, unknown> = { ...INITIATED, shaken_stir_validated: "maybe" };
    delete without.shaken_stir_attestation;
    await send(callEvent("call.initiated", without, "v4"));
    expect(await row()).toMatchObject({ caller_attestation: null, caller_attestation_validated: null });

    await resetDb();
    await send(callEvent("call.initiated", { ...INITIATED, shaken_stir_attestation: "<b>Z</b>" }, "v5"));
    expect((await row())?.caller_attestation).toBeNull();
  });

  it("stores the verdict for a blocked call too", async () => {
    await env.DB.prepare("INSERT INTO blocked_numbers (number, created_at) VALUES ('+15555550100', 'x')").run();
    await send(callEvent("call.initiated", { ...INITIATED, shaken_stir_attestation: "C", shaken_stir_validated: true }, "b1"));
    expect(await row()).toMatchObject({ route: "blocked", caller_attestation: "C", caller_attestation_validated: 1 });
  });

  it("ignores outgoing calls without commands", async () => {
    await send(callEvent("call.initiated", { ...INITIATED, direction: "outgoing" }));
    expect(telnyx.commands).toHaveLength(0);
    expect(await count("calls")).toBe(0);
  });
});

function stateOf_ai(): string {
  return btoa(JSON.stringify({ c: "v3:cc-1", s: "ai" }));
}

describe("authentication on /telnyx/events", () => {
  it("rejects unsigned, mis-signed, tampered and stale requests and does nothing", async () => {
    const event = callEvent("call.initiated", INITIATED);
    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events", event, { sign: false }), testEnv)).status).toBe(401);

    const other = await makeKeys();
    expect((await worker.fetch(await signedRequest(other, "/telnyx/events", event), testEnv)).status).toBe(401);

    const signed = await signedRequest(keys, "/telnyx/events", event);
    const tampered = new Request(signed.url, { method: "POST", headers: signed.headers, body: JSON.stringify(event).replace("+15555550100", "+15555550111") });
    expect((await worker.fetch(tampered, testEnv)).status).toBe(401);

    const stale = String(Math.floor(Date.now() / 1000) - 400);
    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events", event, { ts: stale }), testEnv)).status).toBe(401);

    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events?k=token", event, { sign: false }), testEnv)).status).toBe(401);
    expect(telnyx.commands).toHaveLength(0);
    expect(await count("calls")).toBe(0);
  });

  it("rejects malformed bodies after a valid signature, and wrong methods or paths", async () => {
    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events", "not json"), testEnv)).status).toBe(400);
    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events", { data: {} }), testEnv)).status).toBe(400);
    expect((await worker.fetch(new Request("https://hub.example.test/telnyx/events"), testEnv)).status).toBe(405);
    expect((await worker.fetch(new Request("https://hub.example.test/telnyx/voice", { method: "POST" }), testEnv)).status).toBe(404);
  });

  it("health needs no authentication and returns no data", async () => {
    const res = await worker.fetch(new Request("https://hub.example.test/health"), testEnv);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
});
