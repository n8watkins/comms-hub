import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { decodeState, VOICEMAIL_VOICE } from "../src/events";
import {
  cellPrompt,
  decodeLegState,
  decodeWaitState,
  inQuietHours,
  MAX_RING_SECS,
  readRingConfig,
  ringPlan,
  type RingConfig,
} from "../src/ring";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

/** The prompt for the owner name the test environment sets (OWNER_NAME in vitest.config.ts). */
const CELL_PROMPT = cellPrompt("Alex Example");

// Obviously fake values: a test-only SIP address and a 555 number.
const APP_SIP_URI = "sip:gencredtestuser@sip.telnyx.com";
const OWNER_CELL = "+15555550123";
const CALL = { ...INITIATED, connection_id: "conn-test-1" };
const APP = { call_control_id: "v3:leg-app", call_session_id: "v3:leg-app-session", call_leg_id: "leg-app" };
const CELL = { call_control_id: "v3:leg-cell", call_session_id: "v3:leg-cell-session", call_leg_id: "leg-cell" };

let keys: TestKeys;
let telnyx: FakeTelnyx;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

function ringEnv(vars: Record<string, string> = {}): Env {
  // Quiet hours are switched off (equal start and end) so the tests do not depend on the time of day.
  return {
    ...makeEnv(keys, [], {}, { RING_MODE: "app_then_cell", QUIET_START: "00:00", QUIET_END: "00:00", ...vars }),
    APP_SIP_URI,
    OWNER_CELL,
  };
}

beforeEach(async () => {
  await resetDb();
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  testEnv = ringEnv();
  worker = makeWorker(telnyx);
});

async function send(event: unknown, e: Env = testEnv): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), e);
}

async function row(sessionId = "sess-1") {
  return env.DB.prepare("SELECT * FROM calls WHERE call_session_id = ?1").bind(sessionId).first<Record<string, unknown>>();
}

async function rowCount(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM calls").first<{ n: number }>())?.n ?? 0;
}

/** The client_state of the n-th last command with this action (what Telnyx echoes on the next events). */
function stateOf(action: string, nth = 0): string {
  const found = telnyx.commands.filter((c) => c.action === action).reverse()[nth];
  const state = found?.body.client_state;
  if (typeof state !== "string") throw new Error(`no client_state on ${action}`);
  return state;
}

/** The client_state of the Dial that rang this phone. */
function dialState(to: string): string {
  const found = [...telnyx.commands].reverse().find((c) => c.action === "dial" && c.body.to === to);
  if (typeof found?.body.client_state !== "string") throw new Error(`no dial to ${to}`);
  return found.body.client_state;
}

const t0 = "2026-12-01T10:00:00.000Z";
const at = (secs: number): string => new Date(Date.parse(t0) + secs * 1000).toISOString();

/** The caller rings; the app leg is placed. */
async function ringApp(e: Env = testEnv): Promise<void> {
  expect((await send(callEvent("call.initiated", CALL), e)).status).toBe(200);
}

/** The app leg ends without an answer (its ring time out), which moves on to the cell. */
async function appTimesOut(): Promise<void> {
  const res = await send(
    callEvent("call.hangup", { ...APP, direction: "outgoing", start_time: at(1), hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }, undefined, at(16)),
  );
  expect(res.status).toBe(200);
}

describe("configuration", () => {
  const noLog = () => {};

  it("defaults to off, and reads every value", () => {
    const off = readRingConfig({}, noLog);
    expect(off).toMatchObject({ mode: "off", appSipUri: null, ownerCell: null, appSecs: 15, cellSecs: 20, dnd: false, cellCallerId: "caller", promptVoice: "" });
    expect(off.quietStart).toBe(21 * 60);
    expect(off.quietEnd).toBe(8 * 60);
    expect(ringPlan(off, new Date(), noLog)).toEqual([]);
  });

  it("falls back to safe values for anything unusable, and says so", () => {
    const logged: string[] = [];
    const config = readRingConfig(
      {
        RING_MODE: "everything",
        RING_APP_SECS: "abc",
        RING_CELL_SECS: "999",
        QUIET_START: "25:00",
        CELL_CALLER_ID: "spoof",
        APP_SIP_URI: "not a uri",
        OWNER_CELL: "555-0123",
      },
      (event, data) => logged.push(`${event}:${typeof data?.invalid === "string" ? data.invalid : ""}`),
    );
    expect(config).toMatchObject({ mode: "off", appSipUri: null, ownerCell: null, appSecs: 15, cellSecs: MAX_RING_SECS, quietStart: 21 * 60, cellCallerId: "caller" });
    expect(logged).toEqual(expect.arrayContaining(["config_error:RING_MODE", "config_error:RING_APP_SECS", "config_error:QUIET_START", "config_error:CELL_CALLER_ID"]));
    expect(readRingConfig({ RING_APP_SECS: "1" }, noLog).appSecs).toBe(5);
  });

  it("drops a step whose secret is missing, and logs it", () => {
    const logged: Array<Record<string, unknown> | undefined> = [];
    const config = readRingConfig({ RING_MODE: "app_then_cell", QUIET_START: "00:00", QUIET_END: "00:00", OWNER_CELL }, noLog);
    expect(ringPlan(config, new Date(), (_e, d) => logged.push(d))).toEqual(["cell"]);
    expect(logged).toContainEqual({ step: "app", missing: "APP_SIP_URI" });
    const both = readRingConfig({ RING_MODE: "app_then_cell", QUIET_START: "00:00", QUIET_END: "00:00", OWNER_CELL, APP_SIP_URI }, noLog);
    expect(ringPlan(both, new Date(), noLog)).toEqual(["app", "cell"]);
    expect(ringPlan({ ...both, mode: "app" }, new Date(), noLog)).toEqual(["app"]);
    expect(ringPlan({ ...both, mode: "cell" }, new Date(), noLog)).toEqual(["cell"]);
  });

  it("skips ringing during quiet hours (Los Angeles time, across midnight) and with DND on", () => {
    // 21:30, 07:59, 08:00 and 12:00 Pacific standard time (UTC-8).
    const night = new Date("2026-12-02T05:30:00Z");
    const early = new Date("2026-12-01T15:59:00Z");
    const eight = new Date("2026-12-01T16:00:00Z");
    const noon = new Date("2026-12-01T20:00:00Z");
    expect(inQuietHours(night, 21 * 60, 8 * 60)).toBe(true);
    expect(inQuietHours(early, 21 * 60, 8 * 60)).toBe(true);
    expect(inQuietHours(eight, 21 * 60, 8 * 60)).toBe(false);
    expect(inQuietHours(noon, 21 * 60, 8 * 60)).toBe(false);
    // Daylight time (UTC-7): 21:00 Pacific is 04:00 UTC.
    expect(inQuietHours(new Date("2026-07-02T04:00:00Z"), 21 * 60, 8 * 60)).toBe(true);
    // A window inside one day, and no window at all.
    expect(inQuietHours(noon, 11 * 60, 13 * 60)).toBe(true);
    expect(inQuietHours(night, 0, 0)).toBe(false);

    const config: RingConfig = { ...readRingConfig({ RING_MODE: "cell", OWNER_CELL }, () => {}) };
    expect(ringPlan(config, night, () => {})).toEqual([]);
    expect(ringPlan(config, noon, () => {})).toEqual(["cell"]);
    expect(ringPlan({ ...config, dnd: true }, noon, () => {})).toEqual([]);
  });
});

describe("RING_MODE off", () => {
  it("answers with the assistant at once even when both secrets are set", async () => {
    await send(callEvent("call.initiated", CALL), ringEnv({ RING_MODE: "off" }));
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(await row()).toMatchObject({ route: "assistant" });
  });

  it("answers with the assistant when DND is on", async () => {
    await send(callEvent("call.initiated", CALL), ringEnv({ DND: "on" }));
    expect(telnyx.actions()).toEqual(["answer"]);
  });
});

describe("the app answers", () => {
  it("rings the app without answering the caller, then bridges them", async () => {
    await ringApp();
    expect(telnyx.actions()).toEqual(["dial", "client_state_update"]);
    const dial = telnyx.last("dial");
    expect(dial?.body).toMatchObject({
      connection_id: "conn-test-1",
      to: APP_SIP_URI,
      from: "+15555550100",
      diversion: "+15555550199",
      timeout_secs: 15,
      command_id: "ring-app-sess-1",
    });
    expect(decodeLegState(dial?.body.client_state)).toEqual({
      s: "h_ring",
      w: "app",
      c: "v3:cc-1",
      k: "sess-1",
      p: ["cell"],
      f: "+15555550100",
      t: "+15555550199",
      x: "conn-test-1",
    });
    const update = telnyx.last("client_state_update");
    expect(update?.callControlId).toBe("v3:cc-1");
    expect(decodeWaitState(update?.body.client_state)).toEqual({ s: "h_wait", c: "v3:cc-1", l: "v3:leg-app", w: "app" });
    expect(await row()).toMatchObject({ route: null, status: "initiated", human_leg_control_id: "v3:leg-app" });

    // The owner answers in the app 6 seconds after the leg started.
    await send(callEvent("call.initiated", { ...APP, direction: "outgoing", client_state: dialState(APP_SIP_URI) }));
    await send(callEvent("call.answered", { ...APP, start_time: at(1), client_state: dialState(APP_SIP_URI) }, undefined, at(7)));
    const bridge = telnyx.last("bridge");
    expect(bridge).toMatchObject({ callControlId: "v3:leg-app", body: { call_control_id: "v3:cc-1", command_id: "bridge-sess-1" } });
    expect(decodeLegState(bridge?.body.client_state)?.s).toBe("h_live");
    expect(await row()).toMatchObject({ route: "human", answered_by: "app", app_ring_secs: 6, cell_ring_secs: null });

    await send(callEvent("call.bridged", { ...APP, client_state: stateOf("bridge") }));
    // The caller's leg is answered by the bridge; its call.answered carries the wait state and does nothing.
    await send(callEvent("call.answered", { client_state: stateOf("client_state_update") }, undefined, at(8)));
    expect(telnyx.actions()).toEqual(["dial", "client_state_update", "bridge"]);
    // The AI is never involved: no answer command on the caller's leg, no assistant.
    expect(telnyx.commands.some((c) => c.action === "answer")).toBe(false);
    // The owner's legs never get a call row of their own.
    expect(await rowCount()).toBe(1);
  });

  it("records the end of the call, and the caller hanging up also ends the owner's leg", async () => {
    await ringApp();
    await send(callEvent("call.answered", { ...APP, start_time: at(1), client_state: dialState(APP_SIP_URI) }, undefined, at(4)));
    await send(
      callEvent("call.hangup", { start_time: t0, hangup_cause: "normal_clearing", hangup_source: "caller", client_state: stateOf("client_state_update") }, undefined, at(130)),
    );
    expect(telnyx.last("hangup")).toMatchObject({ callControlId: "v3:leg-app", body: { command_id: "ring-cancel-sess-1" } });
    expect(await row()).toMatchObject({ route: "human", answered_by: "app", status: "completed", duration_secs: 130, hangup_cause: "normal_clearing" });
  });

  it("hangs up the caller when the owner hangs up first, and nothing else happens", async () => {
    await ringApp();
    await send(callEvent("call.answered", { ...APP, start_time: at(1), client_state: dialState(APP_SIP_URI) }, undefined, at(4)));
    await send(callEvent("call.hangup", { ...APP, start_time: at(1), hangup_cause: "normal_clearing", client_state: stateOf("bridge") }, undefined, at(60)));
    expect(telnyx.last("hangup")).toMatchObject({ callControlId: "v3:cc-1", body: { command_id: "hangup-sess-1" } });
    expect(telnyx.actions()).toEqual(["dial", "client_state_update", "bridge", "hangup"]);
    expect(await row()).toMatchObject({ route: "human" });
  });

  it("does nothing more when the owner's side fails after the bridge and the caller is already gone", async () => {
    await ringApp();
    await send(callEvent("call.answered", { ...APP, start_time: at(1), client_state: dialState(APP_SIP_URI) }, undefined, at(4)));
    telnyx.fail = (c) => (c.action === "hangup" ? 422 : null);
    const res = await send(callEvent("call.hangup", { ...APP, hangup_cause: "unspecified", client_state: stateOf("bridge") }));
    expect(res.status).toBe(200);
    expect(telnyx.actions().filter((a) => a === "dial" || a === "answer")).toEqual(["dial"]);
  });
});

describe("the app does not answer, the cell does", () => {
  it("rings the cell next, plays the prompt, and bridges on a 1", async () => {
    await ringApp();
    await appTimesOut();
    expect(telnyx.actions()).toEqual(["dial", "client_state_update", "status", "dial", "client_state_update"]);
    expect(telnyx.last("status")?.callControlId).toBe("v3:cc-1");
    const dial = telnyx.last("dial");
    expect(dial?.body).toMatchObject({
      connection_id: "conn-test-1",
      to: OWNER_CELL,
      from: "+15555550100",
      diversion: "+15555550199",
      timeout_secs: 20,
      command_id: "ring-cell-sess-1",
    });
    expect(decodeLegState(dial?.body.client_state)).toMatchObject({ s: "h_ring", w: "cell", p: [] });
    expect(decodeWaitState(telnyx.last("client_state_update")?.body.client_state)).toMatchObject({ l: "v3:leg-cell", w: "cell" });
    expect(await row()).toMatchObject({ route: null, app_ring_secs: 15, human_leg_control_id: "v3:leg-cell" });

    await send(callEvent("call.answered", { ...CELL, start_time: at(17), client_state: dialState(OWNER_CELL) }, undefined, at(25)));
    const gather = telnyx.last("gather_using_speak");
    expect(gather?.callControlId).toBe("v3:leg-cell");
    expect(gather?.body).toMatchObject({
      payload: CELL_PROMPT,
      voice: VOICEMAIL_VOICE,
      minimum_digits: 1,
      maximum_digits: 1,
      maximum_tries: 2,
      timeout_millis: 5000,
      command_id: "ring-gate-sess-1",
    });
    expect(CELL_PROMPT).toBe("Call for Alex Example. Press 1 to accept.");
    expect(cellPrompt("  ")).toBe("Incoming call. Press 1 to accept.");
    expect(cellPrompt(undefined)).toBe("Incoming call. Press 1 to accept.");
    // Nothing is bridged before the 1.
    expect(telnyx.commands.some((c) => c.action === "bridge")).toBe(false);

    await send(callEvent("call.gather.ended", { ...CELL, status: "valid", digits: "1", client_state: stateOf("gather_using_speak") }));
    expect(telnyx.last("bridge")).toMatchObject({ callControlId: "v3:leg-cell", body: { call_control_id: "v3:cc-1" } });
    expect(await row()).toMatchObject({ route: "human", answered_by: "cell", app_ring_secs: 15, cell_ring_secs: 8 });
    expect(telnyx.commands.some((c) => c.action === "answer")).toBe(false);
  });

  it("uses the voice from RING_PROMPT_VOICE when set", async () => {
    const e = ringEnv({ RING_MODE: "cell", RING_PROMPT_VOICE: "Telnyx.NaturalHD.test" });
    await ringApp(e);
    await send(callEvent("call.answered", { ...CELL, client_state: dialState(OWNER_CELL) }), e);
    expect(telnyx.last("gather_using_speak")?.body.voice).toBe("Telnyx.NaturalHD.test");
  });

  it("shows the professional number on the cell with CELL_CALLER_ID line, and for a caller without a number", async () => {
    const e = ringEnv({ RING_MODE: "cell", CELL_CALLER_ID: "line" });
    await ringApp(e);
    expect(telnyx.last("dial")?.body).toMatchObject({ from: "+15555550199" });
    expect(telnyx.last("dial")?.body.diversion).toBeUndefined();

    await resetDb();
    await send(callEvent("call.initiated", { ...CALL, from: "anonymous" }, "anon"), ringEnv({ RING_MODE: "cell" }));
    expect(telnyx.last("dial")?.body).toMatchObject({ from: "+15555550199" });
    expect(telnyx.last("dial")?.body.diversion).toBeUndefined();
  });

  for (const [label, gather] of [
    ["another key", { status: "valid", digits: "2" }],
    ["no key at all", { status: "timeout" }],
    ["a key that is not accepted", { status: "invalid" }],
  ] as const) {
    it(`hangs the cell up on ${label}, then hands the caller to the assistant`, async () => {
      await ringApp();
      await appTimesOut();
      await send(callEvent("call.answered", { ...CELL, client_state: dialState(OWNER_CELL) }));
      await send(callEvent("call.gather.ended", { ...CELL, ...gather, client_state: stateOf("gather_using_speak") }));
      expect(telnyx.last("hangup")?.callControlId).toBe("v3:leg-cell");
      expect(telnyx.commands.some((c) => c.action === "bridge" || c.action === "answer")).toBe(false);

      await send(callEvent("call.hangup", { ...CELL, hangup_cause: "normal_clearing", client_state: stateOf("gather_using_speak") }));
      const answer = telnyx.last("answer");
      expect(answer?.callControlId).toBe("v3:cc-1");
      expect(answer?.body.assistant).toEqual({ id: "assistant-test-0000" });
      expect(answer?.body.command_id).toBe("answer-sess-1");
      expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "ai" });
      expect(await row()).toMatchObject({ route: "assistant", answered_by: null });
    });
  }

  it("does nothing on a gather that ended because the cell hung up; the hangup moves on", async () => {
    await ringApp();
    await appTimesOut();
    await send(callEvent("call.answered", { ...CELL, client_state: dialState(OWNER_CELL) }));
    const before = telnyx.commands.length;
    await send(callEvent("call.gather.ended", { ...CELL, status: "call_hangup", client_state: stateOf("gather_using_speak") }));
    expect(telnyx.commands.length).toBe(before);
  });
});

describe("nobody answers", () => {
  it("rings the app, then the cell, then answers with the assistant, exactly as before", async () => {
    await ringApp();
    await appTimesOut();
    await send(callEvent("call.hangup", { ...CELL, start_time: at(17), hangup_cause: "timeout", client_state: dialState(OWNER_CELL) }, undefined, at(37)));
    expect(telnyx.actions()).toEqual(["dial", "client_state_update", "status", "dial", "client_state_update", "status", "answer"]);
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(await row()).toMatchObject({ route: "assistant", app_ring_secs: 15, cell_ring_secs: 20 });
    // The rest of the call is the assistant flow, unchanged.
    await send(callEvent("call.answered", { client_state: stateOf("answer") }));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "timeout" }));
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:cc-1");
  });

  it("keeps the voicemail fallback when the assistant cannot be attached", async () => {
    await ringApp(ringEnv({ RING_MODE: "app" }));
    telnyx.fail = (c) => (c.action === "answer" && c.body.assistant ? 422 : null);
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }), ringEnv({ RING_MODE: "app" }));
    expect(telnyx.commands.filter((c) => c.action === "answer").map((c) => Boolean(c.body.assistant))).toEqual([true, false]);
    expect(await row()).toMatchObject({ route: "voicemail", fallback_reason: "assistant_answer_failed" });
  });

  it("goes on when a phone cannot be dialed at all", async () => {
    telnyx.fail = (c) => (c.action === "dial" && c.body.to === APP_SIP_URI ? 422 : null);
    await ringApp();
    // The app is tried twice, the second time without the caller's name (in case Telnyx refused the name),
    // then the cell is rung.
    expect(telnyx.commands.filter((c) => c.action === "dial").map((c) => [c.body.to, c.body.from_display_name ?? null])).toEqual([
      [APP_SIP_URI, "Alex Example"],
      [APP_SIP_URI, null],
      [OWNER_CELL, null],
    ]);
    telnyx.fail = (c) => (c.action === "dial" ? "network" : null);
    await resetDb();
    await send(callEvent("call.initiated", CALL, "again"));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
  });

  it("still rings when the caller's client_state cannot be updated (D1 keeps the leg)", async () => {
    telnyx.fail = (c) => (c.action === "client_state_update" ? 422 : null);
    await ringApp();
    expect(await row()).toMatchObject({ human_leg_control_id: "v3:leg-app" });
    // The caller hangs up; their leg carries no state of ours, so the leg is found in D1.
    await send(callEvent("call.hangup", { hangup_cause: "originator_cancel" }));
    expect(telnyx.last("hangup")).toMatchObject({ callControlId: "v3:leg-app", body: { command_id: "ring-cancel-sess-1" } });
  });
});

describe("the caller hangs up while a phone rings", () => {
  it("cancels the ringing leg at once and rings nothing else", async () => {
    await ringApp();
    await send(callEvent("call.hangup", { hangup_cause: "originator_cancel", hangup_source: "caller", client_state: stateOf("client_state_update") }));
    expect(telnyx.last("hangup")).toMatchObject({ callControlId: "v3:leg-app" });
    // Then the cancelled leg reports its end: no cell, no assistant.
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "originator_cancel", client_state: dialState(APP_SIP_URI) }));
    expect(telnyx.actions()).toEqual(["dial", "client_state_update", "hangup"]);
    expect(await row()).toMatchObject({ status: "completed", route: null });
  });

  it("cancels the cell leg while the prompt plays", async () => {
    await ringApp();
    await appTimesOut();
    await send(callEvent("call.answered", { ...CELL, client_state: dialState(OWNER_CELL) }));
    await send(callEvent("call.hangup", { hangup_cause: "originator_cancel", client_state: stateOf("client_state_update") }));
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:leg-cell");
    await send(callEvent("call.hangup", { ...CELL, hangup_cause: "normal_clearing", client_state: stateOf("gather_using_speak") }));
    expect(telnyx.commands.some((c) => c.action === "answer" || c.action === "bridge")).toBe(false);
  });

  it("stops when Telnyx says the caller is gone even before the caller's hangup event arrived", async () => {
    await ringApp();
    telnyx.alive = () => false;
    await appTimesOut();
    expect(telnyx.actions()).toEqual(["dial", "client_state_update", "status"]);
  });

  it("rings on when neither D1 nor Telnyx can tell, rather than strand a waiting caller", async () => {
    await ringApp();
    telnyx.alive = () => "error";
    await appTimesOut();
    expect(telnyx.last("dial")?.body.to).toBe(OWNER_CELL);
  });

  it("hangs up the owner's leg when the caller left just as the owner answered", async () => {
    await ringApp();
    telnyx.fail = (c) => (c.action === "bridge" ? 422 : null);
    telnyx.alive = () => false;
    await send(callEvent("call.answered", { ...APP, client_state: dialState(APP_SIP_URI) }));
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:leg-app");
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "normal_clearing", client_state: dialState(APP_SIP_URI) }));
    expect(telnyx.commands.some((c) => c.action === "answer")).toBe(false);
    expect(telnyx.commands.filter((c) => c.action === "dial")).toHaveLength(1);
    expect(await row()).toMatchObject({ route: null, answered_by: null });
  });

  it("does not fail the event when the leg to cancel is already gone", async () => {
    await ringApp();
    telnyx.fail = (c) => (c.action === "hangup" ? 422 : null);
    const res = await send(callEvent("call.hangup", { hangup_cause: "originator_cancel", client_state: stateOf("client_state_update") }));
    expect(res.status).toBe(200);
  });
});

describe("duplicate and out-of-order events", () => {
  it("bridges once for a repeated delivery, and repeats the same command id for a new event id", async () => {
    await ringApp();
    const answered = callEvent("call.answered", { ...APP, client_state: dialState(APP_SIP_URI) }, "ans-1");
    await send(answered);
    expect(await (await send(answered)).text()).toBe("duplicate");
    await send(callEvent("call.answered", { ...APP, client_state: dialState(APP_SIP_URI) }, "ans-2"));
    expect(telnyx.commands.filter((c) => c.action === "bridge").map((c) => c.body.command_id)).toEqual(["bridge-sess-1", "bridge-sess-1"]);
  });

  it("ignores a late end of the app leg after the cell was bridged", async () => {
    await ringApp();
    await appTimesOut();
    await send(callEvent("call.answered", { ...CELL, client_state: dialState(OWNER_CELL) }));
    await send(callEvent("call.gather.ended", { ...CELL, status: "valid", digits: "1", client_state: stateOf("gather_using_speak") }));
    const before = telnyx.actions();
    // The same app-leg end delivered again under a new event id.
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }, "late-1"));
    expect(telnyx.actions()).toEqual(before);
  });

  it("does not hand over to the assistant twice", async () => {
    await ringApp(ringEnv({ RING_MODE: "app" }));
    const e = ringEnv({ RING_MODE: "app" });
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }, "end-1"), e);
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "timeout", client_state: dialState(APP_SIP_URI) }, "end-2"), e);
    expect(telnyx.commands.filter((c) => c.action === "answer")).toHaveLength(1);
  });

  it("treats the end of a bridged leg as the owner hanging up even if its client_state was not updated", async () => {
    await ringApp();
    await send(callEvent("call.answered", { ...APP, client_state: dialState(APP_SIP_URI) }));
    // The leg's end still carries the ringing state, but D1 says the owner took the call.
    await send(callEvent("call.hangup", { ...APP, hangup_cause: "normal_clearing", client_state: dialState(APP_SIP_URI) }));
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:cc-1");
    expect(telnyx.commands.filter((c) => c.action === "dial")).toHaveLength(1);
    expect(telnyx.commands.some((c) => c.action === "answer")).toBe(false);
  });
});

describe("guardrails come first", () => {
  it("never rings for a blocked number, a spam flag or a spending limit", async () => {
    await env.DB.prepare("INSERT INTO blocked_numbers (number, created_at) VALUES ('+15555550100', ?1)").bind(t0).run();
    await send(callEvent("call.initiated", CALL, "b"));
    expect(telnyx.actions()).toEqual(["reject"]);
    await resetDb();

    await send(callEvent("call.initiated", { ...CALL, call_screening_result: "spam_likely" }, "s"));
    expect(telnyx.actions()).toEqual(["reject", "answer"]);
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
    await resetDb();

    await send(callEvent("call.initiated", CALL, "l"), ringEnv({ DAILY_LIMIT_CENTS: "0" }));
    expect(telnyx.actions().filter((a) => a === "dial")).toEqual([]);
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

  it("skips the human steps and answers with the voicemail greeting (the spending limit cannot be read either)", async () => {
    expect((await send(callEvent("call.initiated", CALL), brokenEnv())).status).toBe(200);
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
  });

  it("still bridges from client_state alone when D1 fails during the ringing", async () => {
    await ringApp();
    const broken = brokenEnv();
    await send(callEvent("call.answered", { ...APP, client_state: dialState(APP_SIP_URI) }), broken);
    expect(telnyx.last("bridge")?.body.call_control_id).toBe("v3:cc-1");
    await send(callEvent("call.hangup", { hangup_cause: "normal_clearing", client_state: stateOf("client_state_update") }), broken);
    expect(telnyx.last("hangup")?.callControlId).toBe("v3:leg-app");
  });
});
