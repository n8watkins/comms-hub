import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorker } from "../src/index";
import { buildGoogleLink, GOOGLE_PATH } from "../src/links";
import { createTelnyxClient } from "../src/telnyx";
import { zonedTimeToUtc } from "../src/google/time";
import { FakeGoogle, fakePerson } from "./googlefake";
import { svgIcon } from "../src/icons";
import { FakeTelnyx, makeEnv, makeKeys, resetDb, signedRequest, tamperSignature, TEST_LINK_SECRET, type SentEmail, type TestKeys } from "./helpers";

const ORIGIN = "https://hub.example.test";
// Monday 2026-12-07, 10:00 in Los Angeles.
const NOW = Date.UTC(2026, 11, 7, 18, 0);
const la = (month: number, day: number, hour: number, minute = 0): number => zonedTimeToUtc(2026, month, day, hour, minute, "America/Los_Angeles");
const CALLER = "+15555550142";
const SECRET_EMAIL = "sam.secret@example.test";

let keys: TestKeys;
let sent: SentEmail[];
let google: FakeGoogle;
let testEnv: Env;
let worker: ReturnType<typeof createWorker>;

function setup(vars: Partial<Env> = {}): void {
  worker = createWorker({
    makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: new FakeTelnyx().fetch }),
    makeGoogle: () => google.client(),
  });
  // The longest lookup budget, so a refresh that should finish in time does so also on a loaded machine;
  // the test of a slow Google sets its own short budget.
  testEnv = makeEnv(keys, sent, {}, { GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret", GOOGLE_REFRESH_TOKEN: "refresh-token", CONTACTS_LOOKUP_BUDGET_MS: "5000", ...vars });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await resetDb();
  keys = await makeKeys();
  sent = [];
  google = new FakeGoogle();
  setup();
});

afterEach(() => {
  vi.useRealTimers();
});

async function post(path: string, body: unknown, opts: { sign?: boolean } = {}): Promise<Response> {
  return worker.fetch(await signedRequest(keys, path, body, opts), testEnv);
}

/** The call in progress that tool requests must belong to (call control id "cc-now"). */
async function liveCall(from: string | null = CALLER, extra: { route?: string; status?: string; id?: string } = {}): Promise<void> {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO calls (call_session_id, call_control_id, from_number, to_number, received_at, screening, route, status, conversation_id, updated_at)
     VALUES (?5, ?6, ?1, '+15555550199', ?2, 'clear', ?3, ?4, 'conv-1', ?2)`,
  )
    .bind(from, new Date(NOW - 60_000).toISOString(), extra.route ?? "assistant", extra.status ?? "answered", `s-${extra.id ?? "now"}`, `cc-${extra.id ?? "now"}`)
    .run();
}

async function seedContact(
  phone = CALLER,
  extra: Partial<{ email: string | null; personal: number; name: string; first: string; org: string; refreshedAt: string }> = {},
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES (?1, 'people/c77', ?2, ?3, ?4, ?5, ?6, ?7)",
  )
    .bind(phone, extra.name ?? "Sam Example", extra.first ?? "Sam", extra.org ?? "Example Co", extra.email === undefined ? SECRET_EMAIL : extra.email, extra.personal ?? 0, extra.refreshedAt ?? new Date(NOW).toISOString())
    .run();
  await env.DB.prepare("INSERT OR REPLACE INTO google_state (key, value) VALUES ('contacts_refreshed_at', ?1)").bind(new Date(NOW).toISOString()).run();
}

// -- The dynamic variables webhook ------------------------------------------------------------------------

const init = (number: unknown): unknown => ({
  data: { record_type: "event", event_type: "assistant.initialization", id: "e1", payload: { telnyx_end_user_target: number, call_control_id: "cc-now", assistant_id: "a" } },
});

async function variables(number: unknown): Promise<Record<string, string>> {
  const res = await post("/telnyx/variables", init(number));
  expect(res.status).toBe(200);
  const body = await res.json<{ dynamic_variables: Record<string, string> }>();
  return body.dynamic_variables;
}

describe("POST /telnyx/variables", () => {
  it("needs a valid Telnyx signature", async () => {
    expect((await post("/telnyx/variables", init(CALLER), { sign: false })).status).toBe(401);
    expect((await worker.fetch(new Request(`${ORIGIN}/telnyx/variables`), testEnv)).status).toBe(405);
  });

  it("answers with explicit unknown values for a caller who is not in the contacts", async () => {
    await seedContact("+15555550999");
    expect(await variables(CALLER)).toEqual({
      caller_known: "false",
      first_name: "unknown",
      full_name: "unknown",
      organization: "unknown",
      email_on_file: "false",
      is_personal: "false",
      has_called_before: "false",
      last_call_date: "unknown",
      caller_id_match_is_probable: "true",
    });
    expect((await variables("anonymous")).caller_known).toBe("false");
    expect((await variables(undefined)).caller_known).toBe("false");
  });

  it("greets a known contact and never returns the email or any other field", async () => {
    await seedContact(CALLER, { personal: 1 });
    const res = await post("/telnyx/variables", init(CALLER));
    const text = await res.text();
    const vars = (JSON.parse(text) as { dynamic_variables: Record<string, string> }).dynamic_variables;
    expect(vars).toEqual({
      caller_known: "true",
      first_name: "Sam",
      full_name: "Sam Example",
      organization: "Example Co",
      email_on_file: "true",
      is_personal: "true",
      has_called_before: "false",
      last_call_date: "unknown",
      caller_id_match_is_probable: "true",
    });
    expect(text).not.toContain(SECRET_EMAIL);
    expect(text).not.toContain("example.test");
    expect(text).not.toContain("people/c77");
    expect(text).not.toContain(CALLER);
  });

  it("says whether an email is on file, as a boolean only", async () => {
    await seedContact(CALLER, { email: null });
    expect((await variables(CALLER)).email_on_file).toBe("false");
  });

  it("gives only whether the number called before and the date, never anything from the earlier call", async () => {
    await seedContact();
    await env.DB.prepare(
      `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, received_at, started_at, route, updated_at)
       VALUES ('s-old', 'cc-old', ?1, '+15555550199', '2026-12-01T20:00:00.000Z', '2026-12-01T20:00:00.000Z', 'assistant', '2026-12-01T20:00:00.000Z'),
              ('s-now', 'cc-now', ?1, '+15555550199', '2026-12-07T17:59:00.000Z', '2026-12-07T17:59:00.000Z', 'assistant', '2026-12-07T17:59:00.000Z')`,
    )
      .bind(CALLER)
      .run();
    await env.DB.prepare("INSERT INTO insights (conversation_id, call_session_id, summary_json, received_at) VALUES ('c1', 's-old', ?1, '2026-12-01T20:05:00.000Z')")
      .bind(JSON.stringify({ gist: "TOPIC-FROM-EARLIER-CALL about a quote", wants: "WANTS-TEXT", callback: "callback@example.test", email_given: "given@example.test" }))
      .run();
    const res = await post("/telnyx/variables", init(CALLER));
    const text = await res.text();
    const vars = (JSON.parse(text) as { dynamic_variables: Record<string, string> }).dynamic_variables;
    expect(vars).toMatchObject({ has_called_before: "true", last_call_date: "Tue, Dec 1" });
    // Nothing that was said, written or given on any call, and no contact field beyond the allowed ones.
    for (const secret of ["TOPIC-FROM-EARLIER-CALL", "WANTS-TEXT", "callback@example.test", "given@example.test", SECRET_EMAIL, "quote"]) expect(text).not.toContain(secret);
    expect(Object.keys(vars).sort()).toEqual(
      ["caller_id_match_is_probable", "caller_known", "email_on_file", "first_name", "full_name", "has_called_before", "is_personal", "last_call_date", "organization"],
    );
    for (const value of Object.values(vars)) expect(value.length).toBeLessThanOrEqual(100);
  });

  it("looks in the cache first and does not call Google while it is fresh", async () => {
    await seedContact();
    await variables(CALLER);
    expect(google.requests).toEqual([]);
  });

  it("refreshes a stale cache from Google within the budget, paging through every contact", async () => {
    google.pageSize = 2;
    google.people = [
      fakePerson("Sam Example", "(555) 555-0142", { emailAddresses: [{ value: SECRET_EMAIL }], memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/personal" } }] }),
      fakePerson("Pat Other", "555-555-0143"),
      fakePerson("No Phone", ""),
      fakePerson("Lee Abroad", "+44 20 7946 0958"),
      fakePerson("Kim Last", "+15555550145"),
    ];
    const vars = await variables(CALLER);
    expect(vars).toMatchObject({ caller_known: "true", first_name: "Sam", is_personal: "true", email_on_file: "true" });
    const rows = await env.DB.prepare("SELECT phone FROM contacts_cache ORDER BY phone").all<{ phone: string }>();
    expect(rows.results.map((r) => r.phone)).toEqual(["+15555550142", "+15555550143", "+15555550145", "+442079460958"]);
    expect(google.requests.filter((r) => r.includes("/connections"))).toHaveLength(3);
  });

  it("drops contacts that were removed in Google at the next refresh, and keeps the cache when a refresh fails", async () => {
    await seedContact("+15555550888", { refreshedAt: "2020-01-01T00:00:00.000Z" });
    await env.DB.prepare("UPDATE google_state SET value = '2020-01-01T00:00:00.000Z' WHERE key = 'contacts_refreshed_at'").run();
    google.freeBusyFails = false;
    const failing = new FakeGoogle();
    failing.refreshFails = 400;
    google = failing;
    setup();
    expect((await variables("+15555550888")).caller_known).toBe("true");
    google = new FakeGoogle();
    google.people = [fakePerson("Sam Example", "555-555-0142")];
    setup();
    expect((await variables("+15555550888")).caller_known).toBe("false");
    expect((await variables(CALLER)).caller_known).toBe("true");
  });

  it("goes on as an unknown caller when Google is slow, and still fills the cache afterwards", async () => {
    google.connectionsDelayMs = 400;
    google.people = [fakePerson("Sam Example", "555-555-0142")];
    setup({ CONTACTS_LOOKUP_BUDGET_MS: "100" });
    const started = performance.now();
    const res = await post("/telnyx/variables", init(CALLER));
    const vars = (await res.json<{ dynamic_variables: Record<string, string> }>()).dynamic_variables;
    expect(vars.caller_known).toBe("false");
    expect(performance.now() - started).toBeLessThan(5000);
    // The refresh went on in the background (awaited by the harness), so the next call knows the caller.
    expect((await variables(CALLER)).caller_known).toBe("true");
  });

  it("answers 200 with unknown values when Google is not connected or fails", async () => {
    setup({ GOOGLE_REFRESH_TOKEN: undefined });
    worker = createWorker({ makeClient: () => createTelnyxClient({ apiKey: "k" }) });
    expect((await variables(CALLER)).caller_known).toBe("false");
    google.refreshFails = 400;
    setup();
    expect((await variables(CALLER)).caller_known).toBe("false");
  });
});

// -- The tools -----------------------------------------------------------------------------------------------

const slot = (hour: number, minute = 0, day = 8): string => new Date(la(12, day, hour, minute)).toISOString();

interface ToolResult {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

/** Calls a tool as Telnyx would for the call in progress (cc-now), unless told otherwise. */
async function tool(name: "find-times" | "hold-time", args: Record<string, unknown>, opts: { live?: boolean; callId?: string | null } = {}): Promise<ToolResult> {
  if (opts.live !== false) await liveCall();
  const preset = opts.callId === null ? {} : { call_control_id: opts.callId ?? "cc-now" };
  const res = await post(`/telnyx/tools/${name}`, { ...preset, ...args });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, text };
}

/** find_times for the call in progress, so that hold_time may use the times it returns. */
const offer = (kind = "call", day = "2026-12-08"): Promise<ToolResult> => tool("find-times", { kind, preferred_day: day });

const spelled = { caller_name: "Sam", reason: "Quote", email: "sam@example.test" };

async function bookingCount(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM bookings").first<number>("n")) ?? -1;
}

describe("tool requests are tied to a live call", () => {
  it("needs a valid Telnyx signature", async () => {
    expect((await post("/telnyx/tools/find-times", { kind: "call", call_control_id: "cc-now" }, { sign: false })).status).toBe(401);
    expect((await post("/telnyx/tools/hold-time", { kind: "call", call_control_id: "cc-now" }, { sign: false })).status).toBe(401);
  });

  it("rejects a request whose call the Worker does not know, or does not know as in progress", async () => {
    const cases: Array<[string, () => Promise<ToolResult>]> = [
      ["no call id", () => tool("find-times", { kind: "call" }, { callId: null })],
      ["placeholder never filled in", () => tool("find-times", { kind: "call" }, { callId: "{{call_control_id}}" })],
      ["unknown call", () => tool("find-times", { kind: "call" }, { callId: "cc-unknown" })],
      ["finished call", async () => (await liveCall(CALLER, { status: "completed" }), tool("find-times", { kind: "call" }, { live: false }))],
      ["voicemail call", async () => (await liveCall(CALLER, { route: "voicemail" }), tool("find-times", { kind: "call" }, { live: false }))],
      ["hold, no call", () => tool("hold-time", { kind: "call", start: slot(9), ...spelled }, { callId: "cc-unknown" })],
    ];
    for (const [label, run] of cases) {
      const res = await run();
      expect(res.status, label).toBe(403);
      expect(res.body.status, label).toBe("rejected");
    }
    expect(google.requests).toEqual([]);
    expect(await bookingCount()).toBe(0);
  });

  it("takes the caller's number from its own call record, not from the request", async () => {
    await seedContact();
    await offer("call");
    // A request that claims another number is ignored: the call record says who is calling.
    const held = await tool("hold-time", { kind: "call", start: slot(9), caller_name: "Sam", reason: "Quote", caller_number: "+15555550999" });
    expect(held.body.status).toBe("held");
    expect(await env.DB.prepare("SELECT caller_number, guest_email FROM bookings").first()).toEqual({ caller_number: CALLER, guest_email: SECRET_EMAIL });
  });
});

describe("find_times", () => {
  it("offers up to three open times in words and never any detail of what is busy", async () => {
    google.busy = [{ start: new Date(la(12, 8, 8)).toISOString(), end: new Date(la(12, 8, 9, 30)).toISOString() }];
    const { body, text } = await tool("find-times", { kind: "call" });
    expect(body.status).toBe("ok");
    expect((body.slots as Array<{ spoken: string }>).map((s) => s.spoken)).toEqual(["Tuesday at 10:00 AM", "Wednesday at 8:00 AM", "Thursday at 8:00 AM"]);
    expect(body.say).toBe("Alex has these times open: Tuesday at 10:00 AM, Wednesday at 8:00 AM, or Thursday at 8:00 AM. Would any of those work?");
    expect(Object.keys(body).sort()).toEqual(["kind", "say", "slots", "status"]);
    expect(text).not.toMatch(/summary|title|HOLD|attendee|busy|booked|taken/i);
  });

  it("never returns more than three slots, even for a preferred day with many free", async () => {
    const { body } = await offer("call", "2026-12-09");
    expect(body.slots).toHaveLength(3);
  });

  it("treats a pending hold in the database as busy too", async () => {
    await seedContact();
    await offer("call");
    expect((await tool("hold-time", { kind: "call", start: slot(8), caller_name: "Sam Example", reason: "A website quote" })).body.status).toBe("held");
    google.busy = []; // even if Google's free/busy did not show the hold yet
    const { body } = await offer("call");
    // 8:00 is held, and 8:30 sits inside the buffer after it.
    expect((body.slots as Array<{ start: string }>)[0]?.start).toBe(slot(9));
  });

  it("asks for the kind when it is missing and sends interviews to the owner", async () => {
    expect((await tool("find-times", {})).body.status).toBe("need_kind");
    const interview = await tool("find-times", { kind: "interview" });
    expect(interview.body.status).toBe("interview");
    expect(google.requests).toEqual([]);
  });

  it("reads a preferred weekday", async () => {
    const { body } = await tool("find-times", { kind: "call", preferred_day: "Thursday" });
    expect((body.slots as Array<{ spoken: string }>).map((s) => s.spoken)).toEqual(["Thursday at 8:00 AM", "Thursday at 8:30 AM", "Thursday at 9:00 AM"]);
  });

  it("says plainly when the calendar cannot be read", async () => {
    google.freeBusyFails = true;
    const { body } = await tool("find-times", { kind: "call" });
    expect(body.status).toBe("unavailable");
    expect(String(body.say)).toContain("can't see");
  });

  it("allows only two lookups per call, then answers with words and asks Google nothing", async () => {
    expect((await offer()).body.status).toBe("ok");
    expect((await offer("call", "2026-12-09")).body.status).toBe("ok");
    const requests = google.requests.length;
    const third = await offer("call", "2026-12-10");
    expect(third.status).toBe(200);
    expect(third.body).toEqual({ status: "limit", say: "I can't look up more times on this call, but I'll pass your preference to Alex." });
    expect(google.requests).toHaveLength(requests);
    // Another call has its own two.
    await liveCall(CALLER, { id: "two" });
    expect((await tool("find-times", { kind: "call" }, { live: false, callId: "cc-two" })).body.status).toBe("ok");
  });

  it("counts lookups made at the same moment, and takes the limit from a plain var", async () => {
    setup({ FIND_TIMES_MAX_PER_CALL: "1" });
    await liveCall();
    const results = await Promise.all([tool("find-times", { kind: "call" }), tool("find-times", { kind: "call" }), tool("find-times", { kind: "call" })]);
    expect(results.filter((r) => r.body.status === "ok")).toHaveLength(1);
    expect(results.filter((r) => r.body.status === "limit")).toHaveLength(2);
  });

  it("looks ahead only a limited number of days, and says nothing about why a time is missing", async () => {
    const far = await offer("call", "2026-12-30");
    expect(far.body.status).toBe("none");
    expect(google.requests).toEqual([]);
    // Everything up to the limit (14 days from today = Dec 21) is busy: nothing beyond it is offered.
    google.busy = [{ start: new Date(la(12, 8, 0)).toISOString(), end: new Date(la(12, 22, 0)).toISOString() }];
    const { body, text } = await tool("find-times", { kind: "call" });
    expect(body.status).toBe("none");
    expect(text).not.toMatch(/busy|booked|taken|calendar is/i);
    setup({ MEETING_HORIZON_DAYS: "30" });
    google.busy = [];
    await liveCall(CALLER, { id: "wide" });
    const wide = await tool("find-times", { kind: "call", preferred_day: "2026-12-30" }, { live: false, callId: "cc-wide" });
    expect(wide.body.status).toBe("ok");
  });
});

describe("hold_time", () => {
  it("creates a tentative hold with no guests and no notifications, and stores a pending booking", async () => {
    await offer("call");
    const { body } = await tool("hold-time", { kind: "call", start: slot(9), caller_name: "Sam Example", reason: "A website quote", email: "Sam.Example@Example.test" });
    expect(body).toEqual({
      status: "held",
      when: "Tuesday at 9:00 AM",
      say: "I've penciled in Tuesday at 9:00 AM. Alex will confirm, and you'll get a calendar invitation by email.",
    });
    const event = [...google.events.values()][0]!;
    expect(event.body).toMatchObject({ status: "tentative", transparency: "opaque", summary: "HOLD: Sam Example (call)" });
    expect(event.body.attendees).toBeUndefined();
    expect(event.query.get("sendUpdates")).toBe("none");
    const row = await env.DB.prepare("SELECT status, guest_email, email_is_new, event_id, starts_at FROM bookings").first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "pending", guest_email: "sam.example@example.test", email_is_new: 1, event_id: event.id, starts_at: slot(9) });
  });

  it("uses the email on file for a known contact, ignores another address, and never returns or speaks it", async () => {
    await seedContact();
    await offer("in_person");
    const { body, text } = await tool("hold-time", { kind: "in_person", start: slot(17, 30), caller_name: "Sam", reason: "Coffee", email: "someone.else@example.test" });
    expect(body.status).toBe("held");
    expect(text).not.toContain(SECRET_EMAIL);
    expect(text).not.toContain("someone.else");
    const row = await env.DB.prepare("SELECT guest_email, email_is_new FROM bookings").first<Record<string, unknown>>();
    expect(row).toEqual({ guest_email: SECRET_EMAIL, email_is_new: 0 });
    expect([...google.events.values()][0]?.body.attendees).toBeUndefined();
  });

  it("asks a caller with no email on file to spell one, and refuses a malformed one", async () => {
    await offer("call");
    expect((await tool("hold-time", { kind: "call", start: slot(9), caller_name: "Sam", reason: "Quote" })).body.status).toBe("need_email");
    expect((await tool("hold-time", { kind: "call", start: slot(9), caller_name: "Sam", reason: "Quote", email: "sam at example" })).body.status).toBe("need_email");
    expect(google.events.size).toBe(0);
    // Asking again is free: a refused request does not use up the one hold of the call.
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("held");
  });

  it("holds only a time that find_times returned in this same call", async () => {
    // Nothing offered yet on this call.
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("need_slot");
    await offer("call"); // offers Tue 8:00, 8:30, 9:00
    for (const start of [slot(9, 30), slot(13), slot(9, 0, 7), slot(9, 0, 12), "soon"]) {
      expect((await tool("hold-time", { kind: "call", start, ...spelled })).body.status, start).toBe("need_slot");
    }
    // The same time as the other kind was not offered either.
    expect((await tool("hold-time", { kind: "in_person", start: slot(9), ...spelled })).body.status).toBe("need_slot");
    // Times offered to another call do not count.
    await liveCall(CALLER, { id: "other" });
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled }, { live: false, callId: "cc-other" })).body.status).toBe("need_slot");
    expect(google.events.size).toBe(0);
    expect(await bookingCount()).toBe(0);
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("held");
  });

  it("says a time is no longer available, without saying why, when it was taken after it was offered", async () => {
    await offer("call");
    google.busy = [{ start: slot(9), end: slot(10) }];
    const res = await tool("hold-time", { kind: "call", start: slot(9), ...spelled });
    expect(res.body).toEqual({ status: "taken", say: "That time is no longer available. Let me find another one for you." });
    expect(google.events.size).toBe(0);
    expect(await bookingCount()).toBe(0);
    // The failed try did not use up the hold of the call.
    google.busy = [];
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("held");
  });

  it("allows one hold per call, even for two requests at the same moment", async () => {
    await offer("call");
    const results = await Promise.all([
      tool("hold-time", { kind: "call", start: slot(8), ...spelled }),
      tool("hold-time", { kind: "call", start: slot(9), ...spelled }),
    ]);
    expect(results.filter((r) => r.body.status === "held")).toHaveLength(1);
    const limited = results.find((r) => r.body.status === "limit")!;
    expect(limited.status).toBe(200);
    expect(limited.body.say).toBe("I can't hold another time on this call, but I'll pass your preference to Alex.");
    expect(google.events.size).toBe(1);
    expect(await bookingCount()).toBe(1);
  });

  async function seedPending(count: number, number: (i: number) => string): Promise<void> {
    for (let i = 0; i < count; i++) {
      await env.DB.prepare(
        `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, guest_name, guest_email, reason, created_at, expires_at)
         VALUES (?1, 'pending', 'call', ?2, ?2, ?3, 'Someone', 'x@example.test', 'x', ?2, ?4)`,
      )
        .bind(`seed${i}`, new Date(la(12, 18, 8 + i)).toISOString(), number(i), new Date(NOW + 86_400_000).toISOString())
        .run();
    }
  }

  it("allows two pending holds per caller number, answering with words when there are two", async () => {
    await seedPending(2, () => CALLER);
    await offer("call");
    const res = await tool("hold-time", { kind: "call", start: slot(9), ...spelled });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "limit", say: "I can't hold a time right now, but I'll pass your request to Alex, and he will get back to you." });
    expect(google.events.size).toBe(0);
    expect(await bookingCount()).toBe(2);
    // The refused try did not use up the call's hold, and another number is not affected.
    await liveCall("+15555550166");
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled }, { live: false })).body.status).toBe("held");
  });

  it("allows five pending holds in total, however many numbers call", async () => {
    await seedPending(5, (i) => `+1555555020${i}`);
    await offer("call");
    const res = await tool("hold-time", { kind: "call", start: slot(9), ...spelled });
    expect(res.body.status).toBe("limit");
    expect(google.events.size).toBe(0);
    // A confirmed or declined hold no longer counts.
    await env.DB.prepare("UPDATE bookings SET status = 'declined' WHERE id = 'seed0'").run();
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("held");
  });

  it("takes every limit from plain vars", async () => {
    setup({ HOLD_MAX_PER_CALL: "2", HOLD_MAX_PER_NUMBER: "5", HOLD_MAX_PENDING: "9" });
    await offer("call");
    expect((await tool("hold-time", { kind: "call", start: slot(8), ...spelled })).body.status).toBe("held");
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("held");
    expect((await tool("hold-time", { kind: "call", start: slot(8, 30), ...spelled })).body.status).toBe("limit");
  });

  it("never holds an interview; it flags the call for the owner instead, once", async () => {
    for (const args of [{ kind: "interview" }, { kind: "call", reason: "Phone interview for a senior role" }]) {
      const { body } = await tool("hold-time", { start: slot(9), caller_name: "Alex", reason: "Interview", email: "alex@example.test", ...args });
      expect(body.status).toBe("interview");
      expect(String(body.say)).toContain("arranges himself");
    }
    expect(google.events.size).toBe(0);
    const rows = await env.DB.prepare("SELECT status FROM bookings").all<{ status: string }>();
    expect(rows.results.map((r) => r.status)).toEqual(["interview"]);
  });

  it("removes the booking and frees the call's hold when the calendar refuses the hold", async () => {
    await offer("call");
    google.eventInsertFails = true;
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("unavailable");
    expect(await bookingCount()).toBe(0);
    google.eventInsertFails = false;
    expect((await tool("hold-time", { kind: "call", start: slot(9), ...spelled })).body.status).toBe("held");
  });
});

// -- Confirm, decline, expiry ---------------------------------------------------------------------------------

async function pendingBooking(kind = "call", extra: Record<string, unknown> = {}): Promise<string> {
  await seedContact();
  await offer(kind);
  await tool("hold-time", { kind, start: slot(kind === "call" ? 9 : 17), caller_name: "Sam Example", reason: "A website quote", ...extra });
  return (await env.DB.prepare("SELECT id FROM bookings").first<string>("id"))!;
}

async function link(action: "confirm" | "decline", id: string): Promise<URL> {
  return new URL((await buildGoogleLink(ORIGIN, TEST_LINK_SECRET, action, id, 3600, Math.floor(NOW / 1000)))!);
}

const getPage = (url: URL): Promise<Response> => worker.fetch(new Request(url), testEnv);
const postPage = (url: URL): Promise<Response> => worker.fetch(new Request(url, { method: "POST" }), testEnv);

describe("owner links", () => {
  it("shows a page on GET without changing anything, with strict headers", async () => {
    const id = await pendingBooking();
    const url = await link("confirm", id);
    const res = await getPage(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain("Sam Example");
    expect(html).toContain('method="post"');
    expect(google.patched).toHaveLength(0);
    expect((await env.DB.prepare("SELECT status FROM bookings").first<{ status: string }>())?.status).toBe("pending");
  });

  it("rejects a link with a wrong signature, another action's signature, or after expiry", async () => {
    const id = await pendingBooking();
    const url = await link("confirm", id);
    expect((await getPage(new URL(url.href.replace("/confirm/", "/decline/")))).status).toBe(400);
    expect((await postPage(new URL(tamperSignature(url.href)))).status).toBe(400);
    const old = new URL((await buildGoogleLink(ORIGIN, TEST_LINK_SECRET, "confirm", id, 10, Math.floor(NOW / 1000) - 100))!);
    const res = await postPage(old);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("expired");
    expect(google.patched).toHaveLength(0);
  });

  it("confirms once: the guest is invited, a call gets a Meet link, and a repeat changes nothing", async () => {
    const id = await pendingBooking();
    const url = await link("confirm", id);
    const res = await postPage(url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<div class="outcome ok"><h1>Confirmed</h1></div>');
    expect(html).toContain("Google sent the invitation with a Meet link.");
    expect(google.patched).toHaveLength(1);
    const patch = google.patched[0]!;
    expect(patch.query.get("sendUpdates")).toBe("all");
    expect(patch.query.get("conferenceDataVersion")).toBe("1");
    expect(patch.body).toMatchObject({ status: "confirmed", attendees: [{ email: SECRET_EMAIL }] });
    expect(JSON.stringify(patch.body.conferenceData)).toContain("hangoutsMeet");
    const again = await postPage(url);
    expect(await again.text()).toContain("Already confirmed");
    expect(google.patched).toHaveLength(1);
    expect(await (await getPage(url)).text()).toContain("Already confirmed");
  });

  it("does not add a Meet link to an in-person meeting", async () => {
    const id = await pendingBooking("in_person");
    await postPage(await link("confirm", id));
    expect(google.patched[0]?.body.conferenceData).toBeUndefined();
  });

  it("goes back to a hold when Google refuses the confirmation, so the link can be tried again", async () => {
    const id = await pendingBooking();
    google.patchEventFails = true;
    const res = await postPage(await link("confirm", id));
    expect(res.status).toBe(502);
    expect((await env.DB.prepare("SELECT status FROM bookings").first<{ status: string }>())?.status).toBe("pending");
    google.patchEventFails = false;
    expect((await postPage(await link("confirm", id))).status).toBe(200);
  });

  it("declines once: the hold is deleted and a repeat or a late confirm changes nothing", async () => {
    const id = await pendingBooking();
    const res = await postPage(await link("decline", id));
    expect(await res.text()).toContain('<div class="outcome ok"><h1>Declined</h1></div>');
    expect(google.deleted).toHaveLength(1);
    expect(google.events.size).toBe(0);
    expect(await (await postPage(await link("decline", id))).text()).toContain("Already declined");
    expect(await (await postPage(await link("confirm", id))).text()).toContain("Already declined");
    expect(google.deleted).toHaveLength(1);
    expect(google.patched).toHaveLength(0);
  });

  it("refuses to decline what was already confirmed, and says so", async () => {
    const id = await pendingBooking();
    await postPage(await link("confirm", id));
    const res = await postPage(await link("decline", id));
    expect(await res.text()).toContain("Nothing was changed");
    expect(google.deleted).toHaveLength(0);
  });

  it("needs a confirm to have an email address and an event", async () => {
    await env.DB.prepare(
      "INSERT INTO bookings (id, status, kind, starts_at, ends_at, guest_name, reason, created_at) VALUES ('noemail', 'pending', 'call', ?1, ?1, 'Sam', 'x', ?1)",
    )
      .bind(new Date(NOW).toISOString())
      .run();
    expect((await postPage(await link("confirm", "noemail"))).status).toBe(409);
  });
});

// -- Which calendars are used ---------------------------------------------------------------------------------

describe("calendars", () => {
  const BIZ = "biz-calendar-fake@example.test";
  const PERSONAL = "personal-calendar-fake@example.test";
  const FAMILY = "family-calendar-fake@example.test";
  const range = (hour: number, minute = 0, endHour = hour + 1, endMinute = 0, day = 8): { start: string; end: string } => ({
    start: slot(hour, minute, day),
    end: slot(endHour, endMinute, day),
  });
  const useCalendars = (): void => setup({ GOOGLE_CALENDAR_ID: BIZ, GOOGLE_BUSY_CALENDAR_IDS: `${PERSONAL}, ${FAMILY}, ${BIZ}` });
  const spokenTimes = (r: ToolResult): string[] => (r.body.slots as Array<{ spoken: string }>).map((s) => s.spoken);

  it("writes holds, confirmations and deletes to the configured calendar", async () => {
    useCalendars();
    const id = await pendingBooking();
    const url = await link("confirm", id);
    expect((await (await postPage(url)).text())).toContain("Confirmed");
    expect(google.eventCalendars.length).toBeGreaterThan(0);
    expect(google.eventCalendars.every((c) => c.endsWith(` ${BIZ}`))).toBe(true);
    expect(google.eventCalendars.map((c) => c.split(" ")[0])).toEqual(expect.arrayContaining(["POST", "PATCH"]));
    expect([...google.events.values()].every((e) => e.calendar === BIZ)).toBe(true);
    expect(await env.DB.prepare("SELECT calendar_id FROM bookings WHERE id = ?1").bind(id).first<string>("calendar_id")).toBe(BIZ);
  });

  it("merges the busy times of every listed calendar into one free/busy request", async () => {
    useCalendars();
    google.busyByCalendar = { [BIZ]: [], [PERSONAL]: [range(8, 0, 9, 30)], [FAMILY]: [range(9, 30, 10, 0)] };
    const result = await offer("call");
    expect(google.freeBusyRequests).toHaveLength(1);
    expect(google.freeBusyRequests[0]).toEqual([BIZ, PERSONAL, FAMILY]);
    // Tuesday 8:00 to 10:00 is taken (with the 15 minute buffer) across two calendars, so the day opens at 10:30.
    expect(spokenTimes(result)[0]).toBe("Tuesday at 10:30 AM");
    expect(JSON.stringify(result.body)).not.toContain("calendar-fake");
  });

  it("counts the events calendar as busy even when it is not in the list", async () => {
    setup({ GOOGLE_CALENDAR_ID: BIZ, GOOGLE_BUSY_CALENDAR_IDS: PERSONAL });
    google.busyByCalendar = { [BIZ]: [range(8, 0, 9, 30)], [PERSONAL]: [] };
    const result = await offer("call");
    expect(google.freeBusyRequests[0]).toEqual([BIZ, PERSONAL]);
    expect(spokenTimes(result)[0]).toBe("Tuesday at 10:00 AM");
    setup({ GOOGLE_CALENDAR_ID: BIZ });
    google.freeBusyRequests.length = 0;
    await liveCall(CALLER, { id: "two" });
    await tool("find-times", { kind: "call", preferred_day: "2026-12-08" }, { callId: "cc-two" });
    expect(google.freeBusyRequests[0]).toEqual([BIZ]);
  });

  it("offers no time when one listed calendar errors, and logs only its position", async () => {
    useCalendars();
    google.freeBusyErrors.add(FAMILY);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const found = await offer("call");
    expect(found.body.status).toBe("unavailable");
    expect(found.body.slots).toBeUndefined();
    const lines = log.mock.calls.map((c) => String(c[0])).join("\n");
    log.mockRestore();
    expect(lines).toContain("find_times_failed");
    expect(lines).toContain("calendar position 3 of 3");
    expect(lines).not.toContain("calendar-fake");
    // A hold is refused the same way, and nothing is stored or written.
    google.freeBusyErrors.clear();
    await offer("call");
    google.freeBusyErrors.add(PERSONAL);
    const held = await tool("hold-time", { kind: "call", start: slot(9), ...spelled });
    expect(held.body.status).toBe("unavailable");
    expect(await bookingCount()).toBe(0);
    expect(google.events.size).toBe(0);
  });

  it("checks a hold against every listed calendar, so a time busy elsewhere is taken", async () => {
    useCalendars();
    await offer("call");
    google.busyByCalendar = { [PERSONAL]: [range(9, 0, 10, 0)] };
    const held = await tool("hold-time", { kind: "call", start: slot(9), ...spelled });
    expect(held.body.status).toBe("taken");
    expect(google.events.size).toBe(0);
  });

  it("behaves exactly as before when neither secret is set", async () => {
    google.busyByCalendar = { primary: [range(8, 0, 8, 45)] };
    const result = await offer("call");
    expect(google.freeBusyRequests).toEqual([["primary"]]);
    expect(spokenTimes(result)[0]).toBe("Tuesday at 9:00 AM");
    const id = await pendingBooking();
    expect(google.eventCalendars.every((c) => c.endsWith(" primary"))).toBe(true);
    expect(await env.DB.prepare("SELECT calendar_id FROM bookings WHERE id = ?1").bind(id).first<string>("calendar_id")).toBe("primary");
  });

  it("keeps a booking made before on the calendar its event is on, and a stored one on its own", async () => {
    // The configured calendar is now the business one; the old event is on the main calendar.
    useCalendars();
    const id = await pendingBooking();
    const old = [...google.events.values()][0]!;
    google.events.set(old.id, { ...old, calendar: "primary" });
    await env.DB.prepare("UPDATE bookings SET calendar_id = NULL WHERE id = ?1").bind(id).run();
    google.eventCalendars.length = 0;
    const res = await postPage(await link("decline", id));
    expect(await res.text()).toContain("Declined");
    expect(google.eventCalendars).toEqual(["DELETE primary"]);
    expect(google.deleted).toEqual([old.id]);
  });

  it("deletes an expired hold on the calendar stored on its booking", async () => {
    useCalendars();
    const id = await pendingBooking();
    const event = [...google.events.values()][0]!;
    google.events.set(event.id, { ...event, calendar: "stored-calendar-fake" });
    await env.DB.prepare("UPDATE bookings SET calendar_id = 'stored-calendar-fake', expires_at = ?2 WHERE id = ?1").bind(id, new Date(NOW - 1000).toISOString()).run();
    google.eventCalendars.length = 0;
    await worker.scheduled(null, testEnv);
    expect(google.eventCalendars).toEqual(["DELETE stored-calendar-fake"]);
    expect(google.deleted).toEqual([event.id]);
  });
});

describe("the cron job", () => {
  it("deletes holds that were not decided in time and tells the owner once", async () => {
    const id = await pendingBooking();
    await env.DB.prepare("UPDATE bookings SET expires_at = ?2 WHERE id = ?1").bind(id, new Date(NOW - 1000).toISOString()).run();
    await worker.scheduled(null, testEnv);
    await worker.scheduled(null, testEnv);
    expect(google.deleted).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Hold expired: Sam Example");
    expect(sent[0]?.text).toContain("Nobody was told");
    expect(await (await postPage(await link("confirm", id))).text()).toContain("Hold expired");
  });

  it("leaves a hold alone until its time, and never touches a confirmed one", async () => {
    const id = await pendingBooking();
    await worker.scheduled(null, testEnv);
    expect(google.deleted).toHaveLength(0);
    await postPage(await link("confirm", id));
    await env.DB.prepare("UPDATE bookings SET expires_at = ?2 WHERE id = ?1").bind(id, new Date(NOW - 1000).toISOString()).run();
    await worker.scheduled(null, testEnv);
    expect(google.deleted).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("refreshes an old contacts cache", async () => {
    await seedContact("+15555550888", { refreshedAt: "2020-01-01T00:00:00.000Z" });
    await env.DB.prepare("UPDATE google_state SET value = ?1 WHERE key = 'contacts_refreshed_at'").bind(new Date(NOW - 7 * 3_600_000).toISOString()).run();
    google.people = [fakePerson("Sam Example", "555-555-0142")];
    await worker.scheduled(null, testEnv);
    const rows = await env.DB.prepare("SELECT phone FROM contacts_cache").all<{ phone: string }>();
    expect(rows.results.map((r) => r.phone)).toEqual(["+15555550142"]);
  });
});

// -- The summary email ----------------------------------------------------------------------------------------------

async function insight(summary: Record<string, unknown>, callerNumber = CALLER, lineId: string | null = null): Promise<SentEmail> {
  await env.DB.prepare(
    `INSERT OR REPLACE INTO calls (call_session_id, call_control_id, from_number, to_number, received_at, screening, route, status, conversation_id, updated_at, line_id)
     VALUES ('s-now', 'cc-now', ?1, '+15555550199', ?2, 'clear', 'assistant', 'completed', 'conv-1', ?2, ?3)`,
  )
    .bind(callerNumber, new Date(NOW - 60_000).toISOString(), lineId)
    .run();
  const raw = JSON.stringify({
    record_type: "event",
    event_type: "conversation_insight_result",
    payload: { conversation_id: "conv-1", status: "completed", insight_group_id: "g1", results: [{ insight_id: "i1", result: JSON.stringify(summary) }], metadata: {} },
  });
  const res = await worker.fetch(await signedRequest(keys, "/telnyx/insight", raw), testEnv);
  expect(await res.text()).toBe("emailed");
  return sent[0]!;
}

describe("summary email additions", () => {
  it("shows a Proposed time box with Confirm and Decline links for a pending hold", async () => {
    const id = await pendingBooking();
    const mail = await insight({ caller_name: "Sam Example", gist: "Wants a website quote.", caller_type: "client" });
    expect(mail.html).toContain("Proposed time");
    expect(mail.text).toContain("Proposed time:\nCall with Sam Example\nTue, Dec 8, 9:00 AM PST");
    expect(mail.text).toContain(`${ORIGIN}${GOOGLE_PATH}/confirm/${id}/`);
    expect(mail.text).toContain(`${ORIGIN}${GOOGLE_PATH}/decline/${id}/`);
    expect(mail.html).toContain(`${GOOGLE_PATH}/confirm/${id}/`);
    expect(mail.text.match(/\/confirm\//g)).toHaveLength(1);
  });

  it("flags an interview request instead of proposing a time", async () => {
    await tool("hold-time", { kind: "interview", caller_name: "Alex", reason: "Interview for a platform role" });
    const mail = await insight({ caller_name: "Alex", gist: "Recruiter.", caller_type: "recruiter" });
    expect(mail.text).toContain("Interview request:\nAlex asked about an interview");
    expect(mail.text).not.toContain("/confirm/");
  });

  it("keeps the call's own line on a contact to save when that line cannot be read", async () => {
    // The lines table is empty here, as it reads while the database cannot answer.
    await insight({ caller_name: "Robin New", organization: "New Co", gist: "Wants help." }, "+15555550177", "second");
    expect(await env.DB.prepare("SELECT line_id FROM contact_suggestions").all()).toMatchObject({ results: [{ line_id: "second" }] });
  });

  it("offers Save contact for a new caller, and saves with the My line label only after the POST", async () => {
    const mail = await insight({ caller_name: "Robin New", organization: "New Co", gist: "Wants help.", email_given: "robin@example.test" }, "+15555550177");
    const url = /https:\/\/hub\.example\.test\/google\/save-contact\/\S+/.exec(mail.text)?.[0];
    expect(url).toBeDefined();
    expect(url).not.toContain("robin");
    // The lines table is empty here: the stand-in line's id is never stored.
    expect(await env.DB.prepare("SELECT line_id FROM contact_suggestions").all()).toMatchObject({ results: [{ line_id: null }] });
    // A person with a plus on the link and on the page's button.
    expect(mail.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-contactadd-blue\.png"[^>]*><a [^>]*>Save contact \(/);
    const page = await getPage(new URL(url!));
    expect(page.status).toBe(200);
    expect(await page.clone().text()).toContain(`${svgIcon("contactadd")}Save contact</button>`);
    expect(google.createdContacts).toHaveLength(0);
    expect((await postPage(new URL(url!))).status).toBe(200);
    expect(google.createdContacts).toHaveLength(1);
    expect(google.createdContacts[0]).toMatchObject({
      names: [{ givenName: "Robin", familyName: "New" }],
      phoneNumbers: [{ value: "+15555550177" }],
      emailAddresses: [{ value: "robin@example.test" }],
      organizations: [{ name: "New Co" }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/main" } }],
    });
    expect(await (await postPage(new URL(url!))).text()).toContain("Already saved");
    expect(google.createdContacts).toHaveLength(1);
    // The new contact is known on the next call without waiting for a refresh.
    await env.DB.prepare("INSERT OR REPLACE INTO google_state (key, value) VALUES ('contacts_refreshed_at', ?1)").bind(new Date(NOW).toISOString()).run();
    expect((await variables("+15555550177")).first_name).toBe("Robin");
  });

  it("saves everything known: name, company, job title, the number, a different callback number and the email", async () => {
    const mail = await insight(
      { caller_name: "Robin New", organization: "New Co", caller_title: "Owner", gist: "Wants help.", callback: "(555) 555-0188 or robin@example.test" },
      "+15555550177",
    );
    const url = /https:\/\/hub\.example\.test\/google\/save-contact\/\S+/.exec(mail.text)?.[0];
    expect(url).toBeDefined();
    // The confirm page lists exactly what will be saved.
    const page = await (await getPage(new URL(url!))).text();
    for (const [label, value] of [
      ["Name", "Robin New"],
      ["Company", "New Co"],
      ["Job title", "Owner"],
      ["Phone", "(555) 555-0177"],
      ["Callback", "(555) 555-0188"],
      ["Email", "robin@example.test"],
      ["Label", "My line"],
    ]) {
      // The icons are left out here; the next test checks them.
      // An email may break only at the @ (<wbr>).
      expect(page.replace(/<svg\b[^]*?<\/svg>/g, "").replace(/<dt class="noi">/g, "<dt>").replace(/<wbr>/g, "")).toContain(`<dt>${label}</dt><dd>${value}</dd>`);
    }
    expect(google.createdContacts).toHaveLength(0);
    await postPage(new URL(url!));
    expect(google.createdContacts[0]).toMatchObject({
      names: [{ givenName: "Robin", familyName: "New" }],
      phoneNumbers: [{ value: "+15555550177" }, { value: "+15555550188", type: "Callback" }],
      emailAddresses: [{ value: "robin@example.test" }],
      organizations: [{ name: "New Co", title: "Owner" }],
    });
  });

  it("lists only what is known on the confirm page", async () => {
    const mail = await insight({ caller_name: "Pat Only", gist: "Hi." }, "+15555550166");
    const url = /https:\/\/hub\.example\.test\/google\/save-contact\/\S+/.exec(mail.text)?.[0];
    const page = await (await getPage(new URL(url!))).text();
    // Each field with its muted icon where one reads at a glance; "Label" has none and is indented.
    expect(page).toContain(
      `<dt>${svgIcon("contact", 16, "dico")}Name</dt><dd>Pat Only</dd><dt>${svgIcon("phone", 16, "dico")}Phone</dt><dd>(555) 555-0166</dd><dt class="noi">Label</dt><dd>My line</dd>`,
    );
    await postPage(new URL(url!));
    expect(google.createdContacts[0]).not.toHaveProperty("organizations");
    expect(google.createdContacts[0]?.phoneNumbers).toEqual([{ value: "+15555550166" }]);
  });

  it("offers Add this email to a known contact who gave a new address", async () => {
    google.people = [fakePerson("Sam Example", "555-555-0142", { resourceName: "people/c77", emailAddresses: [{ value: "old@example.test" }], metadata: { sources: [{ type: "CONTACT", id: "c77", etag: "src-etag" }] } })];
    await seedContact(CALLER, { email: "old@example.test" });
    const mail = await insight({ caller_name: "Sam Example", gist: "Quote.", email_given: "sam.new@example.test" });
    const url = /https:\/\/hub\.example\.test\/google\/add-email\/\S+/.exec(mail.text)?.[0];
    expect(url).toBeDefined();
    expect(mail.text).toContain("Add this email to Sam Example");
    await postPage(new URL(url!));
    expect(google.patchedContacts).toHaveLength(1);
    expect(google.patchedContacts[0]?.path).toContain("updatePersonFields=emailAddresses");
    expect(google.patchedContacts[0]?.body).toMatchObject({
      metadata: { sources: [{ etag: "src-etag" }] },
      emailAddresses: [{ value: "old@example.test" }, { value: "sam.new@example.test" }],
    });
  });

  it("offers nothing extra to a known caller who gave nothing new", async () => {
    await seedContact();
    const mail = await insight({ caller_name: "Sam Example", gist: "Quote." });
    expect(mail.text).not.toContain("/google/");
  });
});
