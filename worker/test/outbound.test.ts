import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { upsertCall } from "../src/calls";
import {
  classifyDestination,
  decodeAppState,
  decodeFarState,
  isOutcome,
  outcomeForDialError,
  outcomeForHangup,
  rejectCauseFor,
  OUTBOUND_RING_SECS,
} from "../src/outbound";
import { TelnyxCommandError } from "../src/telnyx";
import { makeHarness } from "./api-helpers";
import { callEvent, FakeTelnyx, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

// Obviously fake numbers: 555 exchanges and a test-only business number.
const BUSINESS = "+12025550100";
const CALLED = "+12125550123";
const APP = { call_control_id: "v3:app-leg", call_session_id: "out-sess-1", call_leg_id: "app-leg", connection_id: "cred-conn-test" };
const FAR = { call_control_id: "v3:leg-cell", call_session_id: "v3:leg-cell-session", call_leg_id: "far-leg" };

describe("classifyDestination", () => {
  it.each([
    ["+12125550123", "+12125550123", false],
    ["2125550123", "+12125550123", false],
    ["1 (212) 555-0123", "+12125550123", false],
    ["sip:+12125550123@sip.telnyx.com", "+12125550123", false],
    ["sip:12125550123@sip.telnyx.com;transport=tls", "+12125550123", false],
    // Canada is allowed (Toronto, Vancouver).
    ["+14165550123", "+14165550123", false],
    ["6045550123", "+16045550123", false],
    // Toll-free is allowed and marked.
    ["8005550123", "+18005550123", true],
    ["+18885550123", "+18885550123", true],
  ])("allows %s", (raw, e164, tollFree) => {
    expect(classifyDestination(raw)).toEqual({ kind: "ok", e164, tollFree });
  });

  it.each([
    ["911", "emergency"],
    ["112", "emergency"],
    ["988", "emergency"],
    ["933", "emergency"],
    ["411", "service_code"],
    ["611", "service_code"],
    ["+442079460958", "international"],
    ["011442079460958", "international"],
    ["+5215555550123", "international"],
    // Caribbean and US territories dial as +1 but bill as international.
    ["+18765550123", "outside_us_ca"],
    ["8095550123", "outside_us_ca"],
    ["+17875550123", "outside_us_ca"],
    ["+12425550123", "outside_us_ca"],
    // Premium and special-rate.
    ["+19005550123", "premium"],
    ["+12129760123", "premium"],
    ["5005550123", "premium"],
    ["+17005550123", "premium"],
    ["8805550123", "premium"],
    // Not a callable number.
    ["", "invalid"],
    ["abc", "invalid"],
    ["*67", "invalid"],
    ["12345", "invalid"],
    ["1125550123", "invalid"],
    ["2121550123", "invalid"],
    ["2115550123", "invalid"],
  ])("refuses %s as %s", (raw, reason) => {
    expect(classifyDestination(raw)).toEqual({ kind: "refused", reason });
  });

  it("refuses a missing number", () => {
    expect(classifyDestination(null)).toEqual({ kind: "refused", reason: "invalid" });
  });
});

describe("outcomes", () => {
  it.each([
    [null, "486", "busy"],
    ["user_busy", null, "busy"],
    ["timeout", null, "no_answer"],
    [null, "480", "no_answer"],
    ["call_rejected", null, "declined"],
    [null, "603", "declined"],
    [null, "404", "invalid_number"],
    ["unallocated_number", null, "invalid_number"],
    [null, "402", "no_funds"],
    [null, "403", "not_allowed"],
    ["normal_clearing", null, "failed"],
    [null, null, "failed"],
  ])("hangup cause %s / SIP %s is %s", (cause, sip, outcome) => {
    expect(outcomeForHangup(cause, sip)).toBe(outcome);
  });

  it("reads a refused Dial", () => {
    expect(outcomeForDialError(new TelnyxCommandError("dial failed: HTTP 402", 402, false))).toBe("no_funds");
    expect(outcomeForDialError(new TelnyxCommandError("dial failed: HTTP 422 10010 Insufficient balance", 422, false))).toBe("no_funds");
    expect(outcomeForDialError(new TelnyxCommandError("dial failed: HTTP 403", 403, false))).toBe("not_allowed");
    expect(outcomeForDialError(new TelnyxCommandError("dial failed: HTTP 422 Invalid number format", 422, false))).toBe("invalid_number");
    expect(outcomeForDialError(new TelnyxCommandError("dial failed: TimeoutError", null, true))).toBe("failed");
    expect(outcomeForDialError(new Error("boom"))).toBe("failed");
  });

  it("gives the app leg the closest SIP answer", () => {
    expect(rejectCauseFor("busy")).toBe("USER_BUSY");
    expect(rejectCauseFor("invalid_number")).toBe("NOT_FOUND");
    expect(rejectCauseFor("refused:invalid")).toBe("NOT_FOUND");
    expect(rejectCauseFor("declined")).toBe("CALL_REJECTED");
    expect(rejectCauseFor("refused:international")).toBe("CALL_REJECTED");
    expect(rejectCauseFor("not_allowed")).toBe("CALL_REJECTED");
    expect(rejectCauseFor("no_answer")).toBe("TEMPORARILY_UNAVAILABLE");
    expect(rejectCauseFor("no_funds")).toBe("TEMPORARILY_UNAVAILABLE");
    expect(rejectCauseFor("failed")).toBe("TEMPORARILY_UNAVAILABLE");
  });

  it("knows its own outcomes only", () => {
    expect(isOutcome("busy")).toBe(true);
    expect(isOutcome("refused:premium")).toBe(true);
    expect(isOutcome("refused:whatever")).toBe(false);
    expect(isOutcome("hangup")).toBe(false);
    expect(isOutcome(null)).toBe(false);
  });
});

describe("outgoing call flow", () => {
  let keys: TestKeys;
  let telnyx: FakeTelnyx;
  let testEnv: Env;
  let worker: ReturnType<typeof makeWorker>;

  beforeEach(async () => {
    await resetDb();
    keys = await makeKeys();
    telnyx = new FakeTelnyx();
    testEnv = { ...makeEnv(keys, []), BUSINESS_NUMBER: BUSINESS };
    worker = makeWorker(telnyx);
  });

  async function send(event: unknown, path = "/telnyx/outbound", e: Env = testEnv): Promise<Response> {
    return worker.fetch(await signedRequest(keys, path, event), e);
  }

  async function row() {
    return env.DB.prepare("SELECT * FROM calls WHERE call_session_id = ?1").bind(APP.call_session_id).first<Record<string, unknown>>();
  }

  /** The app places a call: its parked leg arrives. */
  function appInitiated(to: string, extra: Record<string, unknown> = {}) {
    return callEvent("call.initiated", { ...APP, direction: "outgoing", state: "parked", from: "gencredtestuser", to, start_time: "2026-12-10T10:00:00.000Z", ...extra });
  }

  function farState(): string {
    const dial = telnyx.last("dial");
    if (typeof dial?.body.client_state !== "string") throw new Error("no dial");
    return dial.body.client_state;
  }

  function appState(): string {
    const update = telnyx.last("client_state_update");
    return typeof update?.body.client_state === "string" ? update.body.client_state : "";
  }

  it("dials the number from the business number and remembers both legs", async () => {
    const res = await send(appInitiated(CALLED, { from: "+19995550000" }));
    expect(res.status).toBe(200);
    const dial = telnyx.last("dial");
    expect(dial?.body).toMatchObject({
      connection_id: APP.connection_id,
      to: CALLED,
      // Whatever the app sent as its caller id, the far phone sees the business number.
      from: BUSINESS,
      timeout_secs: OUTBOUND_RING_SECS,
      webhook_url: "https://hub.example.test/telnyx/outbound",
    });
    expect(decodeFarState(dial?.body.client_state)).toEqual({ s: "o_far", a: APP.call_control_id, k: APP.call_session_id });
    expect(decodeAppState(appState())).toEqual({ s: "o_app", l: FAR.call_control_id, k: APP.call_session_id });
    expect(telnyx.actions()).not.toContain("reject");
    expect(await row()).toMatchObject({
      direction: "outgoing",
      from_number: BUSINESS,
      to_number: CALLED,
      status: "initiated",
      route: null,
      human_leg_control_id: FAR.call_control_id,
    });
  });

  it("normalizes the dialed number before it calls", async () => {
    await send(appInitiated("sip:12125550123@sip.telnyx.com"));
    expect(telnyx.last("dial")?.body.to).toBe(CALLED);
  });

  it.each([
    ["911", "refused:emergency"],
    ["+442079460958", "refused:international"],
    ["+19005550123", "refused:premium"],
    ["+18765550123", "refused:outside_us_ca"],
    ["411", "refused:service_code"],
  ])("never dials %s, and turns the app leg away", async (to, outcome) => {
    await send(appInitiated(to));
    expect(telnyx.actions()).not.toContain("dial");
    expect(telnyx.last("reject")).toMatchObject({ callControlId: APP.call_control_id, body: { cause: "CALL_REJECTED" } });
    expect(await row()).toMatchObject({ direction: "outgoing", end_reason: outcome });
  });

  it("refuses everything while the business number is not set", async () => {
    await send(appInitiated(CALLED), "/telnyx/outbound", { ...testEnv, BUSINESS_NUMBER: "" });
    expect(telnyx.actions()).not.toContain("dial");
    expect(telnyx.last("reject")?.body.cause).toBe("TEMPORARILY_UNAVAILABLE");
    expect((await row())?.end_reason).toBe("failed");
  });

  it("hangs up the app leg when reject is not accepted", async () => {
    telnyx.fail = (c) => (c.action === "reject" ? 422 : null);
    await send(appInitiated("+442079460958"));
    expect(telnyx.last("hangup")?.callControlId).toBe(APP.call_control_id);
  });

  it("says when the balance is too low", async () => {
    telnyx.fail = (c) => (c.action === "dial" ? 402 : null);
    await send(appInitiated(CALLED));
    expect(telnyx.last("reject")?.body.cause).toBe("TEMPORARILY_UNAVAILABLE");
    expect((await row())?.end_reason).toBe("no_funds");
  });

  it("cancels the far phone when the owner hung up during the Dial", async () => {
    telnyx.alive = (id) => id !== APP.call_control_id;
    await send(appInitiated(CALLED));
    expect(telnyx.last("hangup")?.callControlId).toBe(FAR.call_control_id);
    expect((await row())?.end_reason).toBe("cancelled");
  });

  it("bridges when the far phone answers, and ends both sides when it hangs up", async () => {
    await send(appInitiated(CALLED));
    const state = farState();
    await send(callEvent("call.answered", { ...FAR, client_state: state }, undefined, "2026-12-10T10:00:08.000Z"));
    expect(telnyx.last("bridge")).toMatchObject({ callControlId: FAR.call_control_id, body: { call_control_id: APP.call_control_id } });
    expect(await row()).toMatchObject({ status: "answered", end_reason: "connected" });

    await send(callEvent("call.hangup", { ...FAR, client_state: state, hangup_cause: "normal_clearing" }, undefined, "2026-12-10T10:01:08.000Z"));
    expect(telnyx.last("hangup")?.callControlId).toBe(APP.call_control_id);
    expect(telnyx.actions()).not.toContain("reject");

    await send(callEvent("call.hangup", { ...APP, direction: "outgoing", client_state: appState(), hangup_source: "callee" }, undefined, "2026-12-10T10:01:08.000Z"));
    expect(await row()).toMatchObject({ status: "completed", duration_secs: 60, end_reason: "connected" });
  });

  it("tells the app the far phone was busy", async () => {
    await send(appInitiated(CALLED));
    await send(callEvent("call.hangup", { ...FAR, client_state: farState(), hangup_cause: "user_busy", sip_hangup_cause: "486" }));
    expect(telnyx.last("reject")).toMatchObject({ callControlId: APP.call_control_id, body: { cause: "USER_BUSY" } });
    expect((await row())?.end_reason).toBe("busy");
    // The app leg's own hangup afterwards keeps the outcome.
    await send(callEvent("call.hangup", { ...APP, direction: "outgoing", client_state: appState() }));
    expect(await row()).toMatchObject({ status: "completed", end_reason: "busy", duration_secs: 0 });
  });

  it("cancels the ringing far phone when the owner hangs up first", async () => {
    await send(appInitiated(CALLED));
    const state = farState();
    await send(callEvent("call.hangup", { ...APP, direction: "outgoing", client_state: appState(), hangup_source: "caller" }));
    expect(telnyx.last("hangup")?.callControlId).toBe(FAR.call_control_id);
    expect((await row())?.end_reason).toBe("cancelled");
    // The far leg's own hangup then sends nothing to the app.
    await send(callEvent("call.hangup", { ...FAR, client_state: state, hangup_cause: "originator_cancel" }));
    expect(telnyx.actions()).not.toContain("reject");
    expect((await row())?.end_reason).toBe("cancelled");
  });

  it("finds the far leg in D1 when the app leg's state is missing", async () => {
    await send(appInitiated(CALLED));
    await send(callEvent("call.hangup", { ...APP, direction: "outgoing" }));
    expect(telnyx.last("hangup")?.callControlId).toBe(FAR.call_control_id);
  });

  it("handles a far-leg event that reached the incoming-call route", async () => {
    await send(appInitiated(CALLED));
    await send(callEvent("call.answered", { ...FAR, client_state: farState() }), "/telnyx/events");
    expect(telnyx.last("bridge")?.body.call_control_id).toBe(APP.call_control_id);
  });

  it("ignores events that are not about an outgoing call, and duplicates", async () => {
    const incoming = callEvent("call.initiated", { ...APP, direction: "incoming", from: CALLED, to: BUSINESS });
    expect(await (await send(incoming)).text()).toBe("ignored");
    expect(await (await send(callEvent("call.hangup", { call_control_id: "v3:other", call_session_id: "other" }))).text()).toBe("handled");
    expect(telnyx.commands).toHaveLength(0);
    const first = appInitiated(CALLED);
    await send(first);
    const dials = telnyx.actions().filter((a) => a === "dial").length;
    expect(await (await send(first)).text()).toBe("duplicate");
    expect(telnyx.actions().filter((a) => a === "dial")).toHaveLength(dials);
  });

  it("refuses unsigned events", async () => {
    const res = await worker.fetch(await signedRequest(keys, "/telnyx/outbound", appInitiated(CALLED), { sign: false }), testEnv);
    expect(res.status).toBe(401);
    expect(telnyx.commands).toHaveLength(0);
  });
});

describe("outgoing calls in the owner API", () => {
  async function seedOutgoing(id: string, to: string, receivedAt: string, outcome: string | null) {
    await upsertCall(env.DB, id, { direction: "outgoing", from: BUSINESS, to, startedAt: receivedAt, status: "completed", endReason: outcome });
    await env.DB.prepare("UPDATE calls SET received_at = ?2 WHERE call_session_id = ?1").bind(id, receivedAt).run();
  }

  it("answers how the newest outgoing call to a number ended", async () => {
    const h = await makeHarness();
    const now = new Date().toISOString();
    const earlier = new Date(Date.now() - 60_000).toISOString();
    await seedOutgoing("out-old", CALLED, earlier, "busy");
    await seedOutgoing("out-new", CALLED, now, "no_funds");
    const since = new Date(Date.now() - 10_000).toISOString();
    const res = await h.owner(`/api/calling/outgoing?to=${encodeURIComponent(CALLED)}&since=${encodeURIComponent(since)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ call: { id: "out-new", outcome: "no_funds", status: "completed" } });

    const none = await h.owner(`/api/calling/outgoing?to=${encodeURIComponent("+13105550123")}&since=${encodeURIComponent(since)}`);
    expect(await none.json()).toEqual({ call: null });
  });

  it("checks its query and its caller", async () => {
    const h = await makeHarness();
    expect((await h.owner("/api/calling/outgoing?to=2125550123&since=2026-12-10T10:00:00Z")).status).toBe(400);
    expect((await h.owner(`/api/calling/outgoing?to=${encodeURIComponent(CALLED)}&since=yesterday`)).status).toBe(400);
    expect((await h.owner(`/api/calling/outgoing?to=${encodeURIComponent(CALLED)}&since=2026-12-10T10:00:00Z`, { method: "POST" })).status).toBe(405);
    expect((await h.raw(`/api/calling/outgoing?to=${encodeURIComponent(CALLED)}&since=2026-12-10T10:00:00Z`)).status).toBe(401);
  });

  it("lists an outgoing call as kind outgoing, already seen, with the number called", async () => {
    const h = await makeHarness();
    await seedOutgoing("out-1", CALLED, new Date().toISOString(), "no_answer");
    const page = await (await h.owner("/api/calls")).json<{ calls: Array<Record<string, unknown>> }>();
    expect(page.calls[0]).toMatchObject({
      id: "out-1",
      kind: "outgoing",
      direction: "outgoing",
      from: BUSINESS,
      to: CALLED,
      outgoingResult: "no_answer",
      seen: true,
      route: null,
    });
    const missed = await (await h.owner("/api/calls?filter=missed")).json<{ calls: unknown[] }>();
    expect(missed.calls).toHaveLength(0);
    const detail = await (await h.owner("/api/calls/out-1")).json<{ call: Record<string, unknown> }>();
    expect(detail.call).toMatchObject({ kind: "outgoing", to: CALLED, outgoingResult: "no_answer" });
  });
});
