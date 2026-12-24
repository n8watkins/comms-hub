// Phone lines (migration 0024, src/lines.ts, worker/README.md "Lines"): which line a call is on, what each line
// answers with, the per-line settings over the shared ones, the lines API, the outgoing caller id and the emails.
// Every number, name and id here is made up (555-01xx numbers, example.test addresses).

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { LineSettingsView } from "../src/api/lines";
import { addBlock } from "../src/blocklist";
import type { CallRow } from "../src/calls";
import { byLine, composeDigestEmail, digestItem } from "../src/digest";
import { decodeState } from "../src/events";
import {
  BUILTIN_DEFAULT_LINE,
  NEW_LINE_CHIP,
  contactLabelFor,
  lineForNumber,
  lineOfCall,
  loadLines,
  type Line,
} from "../src/lines";
import { meetingRulesForLine, writeLineMeetings, writeLineRinging } from "../src/linesettings";
import { readMeetingRules } from "../src/google/config";
import { chooseLine, decodeFarState, lineHeader } from "../src/outbound";
import { decodeLegState } from "../src/ring";
import { makeHarness, seedCall, type ApiHarness } from "./api-helpers";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

/** The business number the tests' calls arrive on (INITIATED.to) and the Second line test number. */
const MAIN_NUMBER = "+15555550199";
const SECOND_NUMBER = "+15555550188";
const SECOND_ASSISTANT = "assistant-test-second";
const now = (): string => new Date().toISOString();

/** The two lines, as the owner would set them up with scripts/line-set.mjs. */
async function addLines(opts: { tfpAssistant?: string | null; n8Number?: string | null } = {}): Promise<void> {
  const t = now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO lines (id, name, number, is_default, position, icon, chip_bg, chip_fg, created_at, updated_at) VALUES ('main', 'My line', ?1, 1, 0, 'default', '#0b5e5a', '#ffffff', ?2, ?2)",
    ).bind(opts.n8Number ?? null, t),
    env.DB.prepare(
      "INSERT INTO lines (id, name, number, is_default, position, icon, chip_bg, chip_fg, assistant_id, created_at, updated_at) VALUES ('second', 'Second line', ?1, 0, 1, 'default', ?2, ?3, ?4, ?5, ?5)",
    ).bind(SECOND_NUMBER, NEW_LINE_CHIP.bg, NEW_LINE_CHIP.fg, opts.tfpAssistant === undefined ? SECOND_ASSISTANT : opts.tfpAssistant, t),
  ]);
}

/** Only the default line, as migration 0024 leaves the table. */
async function addMainLine(): Promise<void> {
  await addLines();
  await env.DB.prepare("DELETE FROM lines WHERE id = 'second'").run();
}

/** Runs `act` while the lines table cannot be read. */
async function withLinesUnreadable(act: () => Promise<unknown>): Promise<void> {
  await env.DB.prepare("ALTER TABLE lines RENAME TO lines_hidden").run();
  try {
    await act();
  } finally {
    await env.DB.prepare("ALTER TABLE lines_hidden RENAME TO lines").run();
  }
}

function line(over: Partial<Line> & { id: string }): Line {
  return { ...BUILTIN_DEFAULT_LINE, isDefault: false, iconSet: null, icon: null, number: null, position: 1, name: `${over.id}.test`, ...over };
}

const MAIN = BUILTIN_DEFAULT_LINE;
const SECOND = line({ id: "second", name: "Second line", number: SECOND_NUMBER, assistantId: SECOND_ASSISTANT, chipBg: NEW_LINE_CHIP.bg, chipFg: NEW_LINE_CHIP.fg });

describe("which line", () => {
  it("is the number called; an unknown number, or none, is the default line", () => {
    const lines = [MAIN, SECOND];
    expect(lineForNumber(lines, SECOND_NUMBER).id).toBe("second");
    expect(lineForNumber(lines, "+15555550177").id).toBe("main");
    expect(lineForNumber(lines, null).id).toBe("main");
    expect(lineForNumber([SECOND], MAIN_NUMBER).id).toBe("main");
  });

  it("is the stored line of a call, else the number called (from, for an outgoing call)", () => {
    const lines = [MAIN, SECOND];
    expect(lineOfCall(lines, { line_id: "second", to_number: MAIN_NUMBER }).id).toBe("second");
    expect(lineOfCall(lines, { line_id: null, to_number: SECOND_NUMBER }).id).toBe("second");
    expect(lineOfCall(lines, { line_id: null, direction: "outgoing", from_number: SECOND_NUMBER, to_number: "+15555550101" }).id).toBe("second");
    expect(lineOfCall(lines, { line_id: "gone", to_number: SECOND_NUMBER }).id).toBe("main");
    expect(lineOfCall(lines, null).id).toBe("main");
  });

  it("reads the default line alone when the table is empty or missing", async () => {
    await resetDb();
    expect((await loadLines(env.DB)).map((l) => l.id)).toEqual(["main"]);
    await addLines();
    expect((await loadLines(env.DB)).map((l) => l.id)).toEqual(["main", "second"]);
    const broken = { prepare: () => ({ all: () => Promise.reject(new Error("no such table: lines")) }) } as unknown as D1Database;
    const logged: string[] = [];
    expect(await loadLines(broken, (e) => logged.push(e))).toEqual([BUILTIN_DEFAULT_LINE]);
    expect(logged).toEqual(["lines_read_failed"]);
  });

  it("labels a saved contact with its line's label", () => {
    const labels = { labelDefault: "Default label" };
    expect(contactLabelFor(MAIN, labels)).toBe("Default label");
    expect(contactLabelFor(MAIN, { labelDefault: "" })).toBe("My line");
    expect(contactLabelFor(SECOND, labels)).toBe("Second line");
    expect(contactLabelFor({ ...SECOND, contactLabel: "Clients" }, labels)).toBe("Clients");
    expect(contactLabelFor({ ...MAIN, contactLabel: "Clients" }, labels)).toBe("Clients");
    expect(contactLabelFor(line({ id: "other", name: "other.test" }), labels)).toBe("other.test");
  });
});

describe("an incoming call", () => {
  let keys: TestKeys;
  let telnyx: FakeTelnyx;
  let worker: ReturnType<typeof makeWorker>;
  let testEnv: Env;

  beforeEach(async () => {
    await resetDb();
    keys = await makeKeys();
    telnyx = new FakeTelnyx();
    testEnv = makeEnv(keys, []);
    worker = makeWorker(telnyx);
  });

  const send = async (event: unknown, e: Env = testEnv): Promise<Response> => worker.fetch(await signedRequest(keys, "/telnyx/events", event), e);
  const row = () => env.DB.prepare("SELECT * FROM calls WHERE call_session_id = 'sess-1'").first<Record<string, unknown>>();

  it("with one line, is the default line and answers exactly as before", async () => {
    await addMainLine();
    await send(callEvent("call.initiated", INITIATED));
    const answer = telnyx.last("answer");
    expect(answer?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "ai" });
    expect((await row())?.line_id).toBe("main");
  });

  it("is answered and stored without a line while the lines cannot be read, so it is the default line's once they can", async () => {
    await addLines();
    await withLinesUnreadable(() => send(callEvent("call.initiated", INITIATED)));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    const stored = await row();
    expect(stored).toMatchObject({ from_number: INITIATED.from, line_id: null });
    expect(lineOfCall(await loadLines(env.DB), stored).id).toBe("main");
  });

  it("from a blocked number is rejected and stored without a line while the lines cannot be read", async () => {
    await addLines();
    await addBlock(env.DB, INITIATED.from, null);
    await withLinesUnreadable(() => send(callEvent("call.initiated", INITIATED)));
    expect(telnyx.last("reject")).toBeDefined();
    expect(await row()).toMatchObject({ route: "blocked", line_id: null });
  });

  it("to the Second line number, is that line and gets that line's assistant", async () => {
    await addLines();
    await send(callEvent("call.initiated", { ...INITIATED, to: SECOND_NUMBER }));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: SECOND_ASSISTANT });
    expect(await row()).toMatchObject({ line_id: "second", to_number: SECOND_NUMBER, route: "assistant" });
  });

  it("to a number no line has, is the default line", async () => {
    await addLines();
    await send(callEvent("call.initiated", { ...INITIATED, to: "+15555550177" }));
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect((await row())?.line_id).toBe("main");
  });

  it("on a line without an assistant, takes a message instead of reaching another line's", async () => {
    await addLines({ tfpAssistant: null });
    await send(callEvent("call.initiated", { ...INITIATED, to: SECOND_NUMBER }));
    expect(telnyx.last("answer")?.body.assistant).toBeUndefined();
    expect(await row()).toMatchObject({ line_id: "second", route: "voicemail", fallback_reason: "no_assistant_configured" });
  });

  describe("ringing the owner first", () => {
    const APP_SIP_URI = "sip:gencredtestuser@sip.telnyx.com";
    const ringEnv = (): Env => ({
      ...makeEnv(keys, [], {}, { RING_MODE: "app_then_cell", QUIET_START: "00:00", QUIET_END: "00:00" }),
      APP_SIP_URI,
      OWNER_CELL: "+15555550123",
    });
    const appDial = () => [...telnyx.commands].reverse().find((c) => c.action === "dial" && c.body.to === APP_SIP_URI);

    it("with one line, sends no line headers and keeps the line out of the state", async () => {
      await send(callEvent("call.initiated", { ...INITIATED, connection_id: "conn-test-1" }), ringEnv());
      const dial = appDial();
      expect(dial).toBeDefined();
      expect(dial?.body.custom_headers).toBeUndefined();
      expect(decodeLegState(dial?.body.client_state)).not.toHaveProperty("n");
    });

    it("with two lines, tells the app which line rings in the INVITE's headers", async () => {
      await addLines();
      await send(callEvent("call.initiated", { ...INITIATED, to: SECOND_NUMBER, connection_id: "conn-test-1" }), ringEnv());
      const dial = appDial();
      expect(dial?.body.custom_headers).toEqual([
        { name: "X-Hub-Line", value: "second" },
        { name: "X-Hub-Call", value: "sess-1" },
      ]);
      expect(decodeLegState(dial?.body.client_state)).toMatchObject({ n: "second" });
      // A default-line call names its line too, so the app can tell the two apart.
      await resetDb();
      await addLines();
      telnyx.commands.length = 0;
      await send(callEvent("call.initiated", { ...INITIATED, connection_id: "conn-test-1" }), ringEnv());
      expect(appDial()?.body.custom_headers).toEqual([
        { name: "X-Hub-Line", value: "main" },
        { name: "X-Hub-Call", value: "sess-1" },
      ]);
    });

    it("follows the line's own 'receptionist takes every call', and the other line keeps ringing", async () => {
      await addLines();
      await writeLineRinging(env.DB, "second", true, null);
      await send(callEvent("call.initiated", { ...INITIATED, to: SECOND_NUMBER, connection_id: "conn-test-1" }), ringEnv());
      expect(appDial()).toBeUndefined();
      expect(telnyx.last("answer")?.body.assistant).toEqual({ id: SECOND_ASSISTANT });

      await resetDb();
      await addLines();
      await writeLineRinging(env.DB, "second", true, null);
      telnyx.commands.length = 0;
      await send(callEvent("call.initiated", { ...INITIATED, connection_id: "conn-test-1" }), ringEnv());
      expect(appDial()).toBeDefined();
    });
  });
});

describe("meeting settings per line", () => {
  beforeEach(resetDb);

  it("put the line's own over the shared ones, and write to the line's calendar", async () => {
    await addLines();
    await env.DB.prepare("UPDATE lines SET booking_calendar_id = 'second-calendar@group.example.test' WHERE id = 'second'").run();
    const shared = readMeetingRules(env);
    await writeLineMeetings(env.DB, "second", { minutes: 45, days: [2, 4] });
    const second = await meetingRulesForLine(env.DB, shared, "second");
    expect(second).toMatchObject({ slotMinutes: 45, days: [2, 4], bufferMinutes: shared.bufferMinutes, callStart: shared.callStart });
    const main = await meetingRulesForLine(env.DB, shared, "main");
    expect(main).toMatchObject({ slotMinutes: shared.slotMinutes, days: shared.days });
    await writeLineMeetings(env.DB, "second", null);
    expect(await meetingRulesForLine(env.DB, shared, "second")).toMatchObject({ slotMinutes: shared.slotMinutes, days: shared.days });
  });
});

describe("the lines API", () => {
  let h: ApiHarness;
  beforeEach(async () => {
    h = await makeHarness({ BUSINESS_NUMBER: MAIN_NUMBER });
  });

  const put = (path: string, body: unknown): Promise<Response> => h.owner(path, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

  it("lists the default line alone before any line is added", async () => {
    const body = await (await h.owner("/api/lines")).json<{ lines: Array<Record<string, unknown>> }>();
    expect(body.lines).toHaveLength(1);
    expect(body.lines[0]).toMatchObject({
      id: "main",
      name: "My line",
      numberLast4: "0199",
      isDefault: true,
      chip: { bg: "#0b5e5a", fg: "#ffffff" },
      configured: { number: true, assistant: true, bookingCalendar: false, summaryEmail: false },
      texting: false,
    });
  });

  it("lists both lines, default first, never with their full numbers or ids", async () => {
    await addLines();
    const res = await h.owner("/api/lines");
    const text = await res.text();
    expect(text).not.toContain(SECOND_NUMBER);
    expect(text).not.toContain(SECOND_ASSISTANT);
    const { lines } = JSON.parse(text) as { lines: Array<Record<string, unknown>> };
    expect(lines.map((l) => l.id)).toEqual(["main", "second"]);
    expect(lines[1]).toMatchObject({ name: "Second line", numberLast4: "0188", isDefault: false, chip: NEW_LINE_CHIP, configured: { number: true, assistant: true } });
    expect((lines[0]?.icon as { x1: string }).x1).toBe("https://hub.example.test/brand/comms-tile-24.png");
    expect(lines[1]?.icon).toEqual({
      x1: "https://hub.example.test/brand/comms-tile-24.png",
      x2: "https://hub.example.test/brand/comms-tile-48.png",
      x3: "https://hub.example.test/brand/comms-tile-72.png",
    });
  });

  it("reads and saves one line's own settings, with null for 'Same as all lines'", async () => {
    await addLines();
    const first = await (await h.owner("/api/lines/second/settings")).json<LineSettingsView>();
    expect(first.ringing).toMatchObject({ takeAll: null, schedules: null });
    expect(first.meetings.own).toBeNull();
    expect(first.meetings.effective).toEqual(first.meetings.shared);

    const saved = await (await put("/api/lines/second/settings/ringing", { takeAll: true, schedules: null })).json<LineSettingsView>();
    expect(saved.ringing).toMatchObject({ takeAll: true, schedules: null, effective: { takeAll: true } });
    expect(saved.updatedAt).toEqual(expect.any(String));
    // The other line is untouched.
    const main = await (await h.owner("/api/lines/main/settings")).json<LineSettingsView>();
    expect(main.ringing.takeAll).toBeNull();

    const meetings = await (await put("/api/lines/second/settings/meetings", { meetings: { minutes: 45 } })).json<LineSettingsView>();
    expect(meetings.meetings.own).toEqual({ minutes: 45 });
    expect(meetings.meetings.effective.minutes).toBe(45);
    expect(meetings.meetings.shared.minutes).toBe(30);
    const back = await (await put("/api/lines/second/settings/meetings", { meetings: null })).json<LineSettingsView>();
    expect(back.meetings.own).toBeNull();
    expect(back.meetings.effective.minutes).toBe(30);
  });

  it("refuses a bad save and an unknown line, changing nothing", async () => {
    await addLines();
    for (const body of [{ takeAll: "yes", schedules: null }, { takeAll: true }, { takeAll: null, schedules: null, extra: 1 }]) {
      const res = await put("/api/lines/second/settings/ringing", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await res.json<{ error: { code: string } }>()).error.code).toBe("bad_settings");
    }
    expect((await put("/api/lines/second/settings/meetings", { meetings: { minutes: "long" } })).status).toBe(400);
    expect((await h.owner("/api/lines/nope/settings")).status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM line_settings").first("n")).toBe(0);
  });

  it("puts the line on every call, and filters the list by line", async () => {
    await addLines();
    await seedCall({ id: "c-main", route: "assistant", receivedAt: new Date(Date.now() - 60_000).toISOString() });
    await seedCall({ id: "c-second", route: "assistant", receivedAt: new Date(Date.now() - 30_000).toISOString() });
    await env.DB.prepare("UPDATE calls SET line_id = 'second', to_number = ?1 WHERE call_session_id = 'c-second'").bind(SECOND_NUMBER).run();
    const all = await (await h.owner("/api/calls")).json<{ calls: Array<{ id: string; line: { id: string; numberLast4: string } }> }>();
    expect(all.calls.map((c) => [c.id, c.line.id, c.line.numberLast4])).toEqual([
      ["c-second", "second", "0188"],
      ["c-main", "main", "0199"],
    ]);
    const second = await (await h.owner("/api/calls?line=second")).json<{ calls: Array<{ id: string }> }>();
    expect(second.calls.map((c) => c.id)).toEqual(["c-second"]);
    // A call stored before lines (no line_id) counts as the default line's.
    await env.DB.prepare("UPDATE calls SET line_id = NULL WHERE call_session_id = 'c-main'").run();
    const main = await (await h.owner("/api/calls?line=main")).json<{ calls: Array<{ id: string }> }>();
    expect(main.calls.map((c) => c.id)).toEqual(["c-main"]);
    const bad = await h.owner("/api/calls?line=nope");
    expect(bad.status).toBe(400);
    expect((await bad.json<{ error: { code: string } }>()).error.code).toBe("bad_line");
    const detail = await (await h.owner("/api/calls/c-second")).json<{ call: { line: { id: string } } }>();
    expect(detail.call.line.id).toBe("second");
  });

  it("lists the calls ringing now with their line", async () => {
    await addLines();
    const t = now();
    await env.DB.prepare(
      "INSERT INTO calls (call_session_id, from_number, to_number, direction, received_at, updated_at, status, route, caller_name, line_id) VALUES ('ring-1', '+15555550101', ?1, 'incoming', ?2, ?2, 'initiated', NULL, 'Alex Example', 'second')",
    )
      .bind(SECOND_NUMBER, t)
      .run();
    await seedCall({ id: "done-1", route: "assistant", receivedAt: t });
    const body = await (await h.owner("/api/calls/ringing")).json<{ calls: Array<Record<string, unknown>> }>();
    expect(body.calls).toHaveLength(1);
    expect(body.calls[0]).toMatchObject({ id: "ring-1", from: "+15555550101", callerIdName: "Alex Example", receivedAt: t, line: { id: "second", name: "Second line" } });
  });

  it("shows what each line spent beside the one total", async () => {
    await addLines();
    const status = await (await h.owner("/api/status")).json<{ status: { spend: { byLine: Array<{ line: { id: string } }> } } }>();
    expect(status.status.spend.byLine.map((s) => s.line.id)).toEqual(["main", "second"]);
  });
});

describe("the outgoing line", () => {
  it("is the one asked for (by id or number), else the line the person last called, else the default", () => {
    const lines = [MAIN, SECOND];
    expect(chooseLine(lines, "second", null)).toMatchObject({ kind: "ok", line: { id: "second" }, by: "asked" });
    expect(chooseLine(lines, SECOND_NUMBER, "main")).toMatchObject({ kind: "ok", line: { id: "second" }, by: "asked" });
    expect(chooseLine(lines, null, "second")).toMatchObject({ kind: "ok", line: { id: "second" }, by: "callback" });
    expect(chooseLine(lines, null, null)).toMatchObject({ kind: "ok", line: { id: "main" }, by: "default" });
    expect(chooseLine(lines, "+15555550177", null)).toEqual({ kind: "unknown" });
    expect(chooseLine(lines, "elsewhere", null)).toEqual({ kind: "unknown" });
  });

  it("reads the X-Hub-Line header from the parked leg", () => {
    expect(lineHeader([{ name: "X-Hub-Line", value: "second" }])).toBe("second");
    expect(lineHeader([{ name: "x-hub-line", value: " second " }])).toBe("second");
    expect(lineHeader([{ name: "X-Other", value: "a" }])).toBeNull();
    expect(lineHeader(undefined)).toBeNull();
  });

  describe("on a placed call", () => {
    const APP = { call_control_id: "v3:app-leg", call_session_id: "out-sess-1", call_leg_id: "app-leg", connection_id: "cred-conn-test" };
    const CALLED = "+12125550123";
    let keys: TestKeys;
    let telnyx: FakeTelnyx;
    let worker: ReturnType<typeof makeWorker>;
    let testEnv: Env;

    beforeEach(async () => {
      await resetDb();
      keys = await makeKeys();
      telnyx = new FakeTelnyx();
      testEnv = { ...makeEnv(keys, []), BUSINESS_NUMBER: MAIN_NUMBER };
      worker = makeWorker(telnyx);
    });

    const place = async (extra: Record<string, unknown> = {}) =>
      worker.fetch(
        await signedRequest(keys, "/telnyx/outbound", callEvent("call.initiated", { ...APP, direction: "outgoing", state: "parked", from: "gencredtestuser", to: CALLED, ...extra })),
        testEnv,
      );
    const row = () => env.DB.prepare("SELECT * FROM calls WHERE call_session_id = 'out-sess-1'").first<Record<string, unknown>>();

    it("shows the business number with one line, as before", async () => {
      await addMainLine();
      await place();
      expect(telnyx.last("dial")?.body.from).toBe(MAIN_NUMBER);
      expect(decodeFarState(telnyx.last("dial")?.body.client_state)).toEqual({ s: "o_far", a: APP.call_control_id, k: APP.call_session_id });
      expect(await row()).toMatchObject({ from_number: MAIN_NUMBER, line_id: "main" });
    });

    it("shows the business number and is stored without a line while the lines cannot be read", async () => {
      await addLines();
      await withLinesUnreadable(() => place());
      expect(telnyx.last("dial")?.body.from).toBe(MAIN_NUMBER);
      expect(await row()).toMatchObject({ from_number: MAIN_NUMBER, line_id: null });
    });

    it("shows the chosen line's number", async () => {
      await addLines();
      await place({ custom_headers: [{ name: "X-Hub-Line", value: "second" }] });
      expect(telnyx.last("dial")?.body.from).toBe(SECOND_NUMBER);
      expect(await row()).toMatchObject({ from_number: SECOND_NUMBER, line_id: "second" });
    });

    it("calls back on the line the person called", async () => {
      await addLines();
      await env.DB.prepare(
        "INSERT INTO calls (call_session_id, from_number, to_number, direction, received_at, updated_at, status, route, line_id) VALUES ('earlier', ?1, ?2, 'incoming', ?3, ?3, 'completed', 'assistant', 'second')",
      )
        .bind(CALLED, SECOND_NUMBER, new Date(Date.now() - 3_600_000).toISOString())
        .run();
      await place();
      expect(telnyx.last("dial")?.body.from).toBe(SECOND_NUMBER);
    });

    // A call that came in while the lines could not be read is stored without one; the number called still says it.
    it.each([
      { newest: "the default line", called: MAIN_NUMBER, before: { called: SECOND_NUMBER, line: "second" } },
      { newest: "the second line", called: SECOND_NUMBER, before: { called: MAIN_NUMBER, line: "main" } },
    ])("calls back on $newest when the person's newest call was to its number and stored without a line", async ({ called, before }) => {
      await addLines();
      const add =
        "INSERT INTO calls (call_session_id, from_number, to_number, direction, received_at, updated_at, status, route, line_id) VALUES (?1, ?2, ?3, 'incoming', ?4, ?4, 'completed', 'assistant', ?5)";
      await env.DB.batch([
        env.DB.prepare(add).bind("older", CALLED, before.called, new Date(Date.now() - 7_200_000).toISOString(), before.line),
        env.DB.prepare(add).bind("newer", CALLED, called, new Date(Date.now() - 3_600_000).toISOString(), null),
      ]);
      await place();
      expect(telnyx.last("dial")?.body.from).toBe(called);
    });

    it("refuses a line that is not the account's, and never dials", async () => {
      await addLines();
      await place({ custom_headers: [{ name: "X-Hub-Line", value: "+15555550177" }] });
      expect(telnyx.actions()).not.toContain("dial");
      expect(telnyx.last("reject")?.callControlId).toBe(APP.call_control_id);
      expect((await row())?.end_reason).toBe("refused:unknown_line");
    });
  });
});

describe("the emails", () => {
  const row = (id: string, lineId: string | null): CallRow => ({
    call_session_id: id,
    call_control_id: "cc",
    from_number: "+15555550100",
    to_number: MAIN_NUMBER,
    caller_name: "ALEX EXAMPLE",
    received_at: "2026-12-01T18:00:00.000Z",
    started_at: "2026-12-01T18:00:00.000Z",
    answered_at: "2026-12-01T18:00:01.000Z",
    duration_secs: 95,
    recording_secs: null,
    screening: "clear",
    route: "assistant",
    fallback_reason: null,
    status: "completed",
    answered_by: null,
    app_ring_secs: null,
    cell_ring_secs: null,
    human_leg_control_id: null,
    ...(lineId ? { line_id: lineId } : {}),
  });
  const item = (id: string, l: Line) =>
    digestItem({ call: row(id, l.id), summary: { caller_name: `Caller ${id}`, gist: "A question", flags: [] }, contactName: null, href: null, line: l }, { listDayKey: "2026-12-01", centsPerMinute: 5.7 });
  const opts = { now: new Date("2026-12-02T02:05:00.000Z"), windowStart: "2026-12-01T01:55:00.000Z", assetOrigin: "https://hub.example.test" };

  it("group by line, the default line first", () => {
    const groups = byLine([{ line: SECOND, n: 1 }, { line: MAIN, n: 2 }, { line: SECOND, n: 3 }]);
    expect(groups.map((g) => [g.line.id, g.items.map((i) => i.n)])).toEqual([
      ["main", [2]],
      ["second", [1, 3]],
    ]);
  });

  it("with one line, show no line sections", () => {
    const mail = composeDigestEmail({ items: [item("a", MAIN), item("b", MAIN)], ...opts });
    expect(mail.text).not.toContain("==");
    expect(mail.text.split("\n")[0]).toContain("My line");
  });

  it("with two lines, show a section per line with its name", () => {
    const mail = composeDigestEmail({ items: [item("a", SECOND), item("b", MAIN), item("c", SECOND)], ...opts });
    expect(mail.text).toContain("== My line: 1 call ==");
    expect(mail.text).toContain("== Second line: 2 calls ==");
    expect(mail.text.indexOf("== My line")).toBeLessThan(mail.text.indexOf("== Second line"));
    expect(mail.text.split("\n")[0]).toContain("All lines");
    expect(mail.html).toContain("Second line");
    expect(mail.html).toContain("comms-tile-");
  });
});
