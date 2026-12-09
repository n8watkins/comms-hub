// The owner API routes the Hub needs beyond the call history: seen marks, Save contact, meetings, the
// voicemail list and the Google status. Every number and name here is made up.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { insertBooking, type Booking as StoredBooking } from "../src/google/bookings";
import { makeHarness, seedCall, type ApiHarness } from "./api-helpers";
import { FakeGoogle } from "./googlefake";

let h: ApiHarness;

const HOUR = 3_600_000;
const at = (ms: number): string => new Date(ms).toISOString();

function booking(over: Partial<StoredBooking> & { id: string }): Omit<StoredBooking, "decided_at" | "event_id"> & { event_id?: string | null } {
  const start = Date.now() + 48 * HOUR;
  return {
    status: "pending",
    kind: "call",
    starts_at: at(start),
    ends_at: at(start + HOUR / 2),
    caller_number: "+15555550142",
    call_control_id: "v3:cc-owner-1",
    guest_name: "Avery Sample",
    guest_email: "avery@example.test",
    email_is_new: 1,
    reason: "A contract role",
    created_at: at(Date.now() - HOUR),
    expires_at: at(Date.now() + 20 * HOUR),
    event_id: "ev1",
    ...over,
  };
}

async function suggestion(id: string, phone: string, createdAt: string, status = "open"): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO contact_suggestions (id, kind, phone, name, organization, email, resource_name, status, created_at, job_title, callback_phone) VALUES (?1, 'new', ?2, 'Avery Sample', 'Example Staffing', 'avery@example.test', NULL, ?3, ?4, 'Recruiter', NULL)",
  )
    .bind(id, phone, status, createdAt)
    .run();
}

const post = (path: string, body?: unknown): Promise<Response> =>
  h.owner(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });

beforeEach(async () => {
  h = await makeHarness();
});

describe("sign-in", () => {
  it("answers 401 on every new route without one, and refuses a write from another site", async () => {
    for (const [path, method] of [
      ["/api/bookings?upcoming=1", "GET"],
      ["/api/bookings/b1/confirm", "POST"],
      ["/api/calls/c1/seen", "POST"],
      ["/api/calls/c1/contact", "POST"],
      ["/api/voicemail-list", "GET"],
      ["/api/voicemail-list", "POST"],
      ["/api/voicemail-list/+15555550100", "DELETE"],
    ] as const) {
      expect((await h.raw(path, { method })).status, `${method} ${path}`).toBe(401);
    }
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(Date.now() - HOUR) });
    for (const path of ["/api/calls/c1/seen", "/api/voicemail-list", "/api/bookings/b1/decline"]) {
      const res = await h.owner(path, { method: "POST", headers: { "sec-fetch-site": "cross-site" } });
      expect(res.status, path).toBe(403);
    }
    expect(await env.DB.prepare("SELECT seen_at FROM calls WHERE call_session_id = 'c1'").first("seen_at")).toBeNull();
  });
});

describe("call records", () => {
  it("carry the contact, the meeting, the seen mark, the carrier's verdict and the voicemail's words", async () => {
    const received = Date.now() - 2 * HOUR;
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(received), from: "+15555550142", controlId: "v3:cc-owner-1" });
    await seedCall({ id: "c2", route: "voicemail", receivedAt: at(received + 1000), from: "+15555550143", recording: "stored" });
    await seedCall({ id: "c3", route: "human", receivedAt: at(received + 2000), from: "+15555550144" });
    await env.DB.prepare(
      "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550142', 'people/c1', 'Avery Sample', 'Avery', 'Example Staffing', NULL, 0, ?1)",
    )
      .bind(at(received))
      .run();
    await env.DB.batch([
      env.DB.prepare("UPDATE calls SET caller_attestation = 'A', caller_attestation_validated = 1 WHERE call_session_id = 'c1'"),
      env.DB.prepare("UPDATE calls SET caller_attestation = 'Z', voicemail_transcript = 'Hi, call me back about the role.', voicemail_transcript_status = 'ready' WHERE call_session_id = 'c2'"),
      env.DB.prepare("UPDATE calls SET answered_by = 'app' WHERE call_session_id = 'c3'"),
    ]);
    await insertBooking(env.DB, booking({ id: "bk-old", created_at: at(received - 1000), status: "declined" }));
    await insertBooking(env.DB, booking({ id: "bk1" }));

    const { calls } = await (await h.owner("/api/calls")).json<{ calls: Array<Record<string, unknown>> }>();
    const byId = new Map(calls.map((c) => [c.id, c]));
    expect(byId.get("c1")).toMatchObject({
      contact: { name: "Avery Sample", organization: "Example Staffing", personal: false },
      booking: { id: "bk1", status: "pending", kind: "call", guestName: "Avery Sample", hasGuestEmail: true, emailIsNew: true, callId: "c1", callerNumber: "+15555550142" },
      seen: false,
      callerAttestation: "A",
      callerAttestationValidated: true,
      voicemailTranscript: null,
    });
    // Unknown verdicts are not passed on; the transcript is only shown once it is ready.
    expect(byId.get("c2")).toMatchObject({ contact: null, booking: null, seen: false, callerAttestation: null, callerAttestationValidated: null, voicemailTranscript: "Hi, call me back about the role." });
    // A call the owner answered himself is not new.
    expect(byId.get("c3")).toMatchObject({ seen: true });
    // The guest's email never leaves the server.
    expect(JSON.stringify(calls)).not.toContain("avery@example.test");

    await env.DB.prepare("UPDATE calls SET voicemail_transcript_status = 'pending' WHERE call_session_id = 'c2'").run();
    const c2 = (await (await h.owner("/api/calls/c2")).json<{ call: { voicemailTranscript: unknown } }>()).call;
    expect(c2.voicemailTranscript).toBeNull();
  });

  it("are marked seen once, by POST /api/calls/:id/seen", async () => {
    await seedCall({ id: "c1", route: "voicemail", receivedAt: at(Date.now() - HOUR) });
    expect((await h.owner("/api/calls/c1/seen")).status).toBe(405);
    expect((await post("/api/calls/c1/seen")).status).toBe(204);
    const first = await env.DB.prepare("SELECT seen_at FROM calls WHERE call_session_id = 'c1'").first<string>("seen_at");
    expect(first).not.toBeNull();
    expect((await post("/api/calls/c1/seen")).status).toBe(204);
    expect(await env.DB.prepare("SELECT seen_at FROM calls WHERE call_session_id = 'c1'").first<string>("seen_at")).toBe(first);
    const { call } = await (await h.owner("/api/calls/c1")).json<{ call: { seen: boolean } }>();
    expect(call.seen).toBe(true);
    expect((await post("/api/calls/nope/seen")).status).toBe(404);
  });
});

describe("Save contact", () => {
  it("shows the call's suggestion and saves it to Google once", async () => {
    const received = Date.now() - 2 * HOUR;
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(received), from: "+15555550142" });
    // Another call's suggestion (made before this call) is not this call's.
    await suggestion("sg-old", "+15555550142", at(received - 10 * HOUR));
    expect((await post("/api/calls/c1/contact")).status).toBe(409);

    await suggestion("sg1", "+15555550142", at(received + 60_000));
    const before = (await (await h.owner("/api/calls/c1")).json<{ call: Record<string, unknown> }>()).call;
    expect(before.contactSuggestion).toEqual({ kind: "new", name: "Avery Sample", organization: "Example Staffing", hasEmail: true, status: "open" });
    expect(before.contact).toBeNull();

    // Without Google nothing is saved.
    const off = await post("/api/calls/c1/contact");
    expect(off.status).toBe(503);
    expect((await off.json<{ error: { code: string } }>()).error.code).toBe("google_not_connected");

    const google = new FakeGoogle();
    h = await makeHarness({}, { google });
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(received), from: "+15555550142" });
    await suggestion("sg1", "+15555550142", at(received + 60_000));
    const saved = await post("/api/calls/c1/contact");
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ contact: { name: "Avery Sample", organization: "Example Staffing", personal: false } });
    expect(google.createdContacts).toHaveLength(1);

    const after = (await (await h.owner("/api/calls/c1")).json<{ call: Record<string, unknown> }>()).call;
    expect(after.contact).toEqual({ name: "Avery Sample", organization: "Example Staffing", personal: false });
    expect((after.contactSuggestion as { status: string }).status).toBe("done");
    // A second press does nothing more and says the same.
    expect((await post("/api/calls/c1/contact")).status).toBe(200);
    expect(google.createdContacts).toHaveLength(1);
  });

  it("says so when Google refuses, and leaves the suggestion open", async () => {
    const google = new FakeGoogle();
    google.refreshFails = 400;
    h = await makeHarness({}, { google });
    const received = Date.now() - HOUR;
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(received), from: "+15555550142" });
    await suggestion("sg1", "+15555550142", at(received + 1000));
    const res = await post("/api/calls/c1/contact");
    expect(res.status).toBe(502);
    expect(await env.DB.prepare("SELECT status FROM contact_suggestions WHERE id = 'sg1'").first("status")).toBe("open");
  });
});

describe("meetings", () => {
  it("lists holds and confirmed meetings still to come, soonest first", async () => {
    const now = Date.now();
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(now - HOUR), controlId: "v3:cc-owner-1" });
    await insertBooking(env.DB, booking({ id: "later", starts_at: at(now + 72 * HOUR), ends_at: at(now + 73 * HOUR) }));
    await insertBooking(env.DB, booking({ id: "sooner", status: "confirmed", starts_at: at(now + 24 * HOUR), ends_at: at(now + 25 * HOUR), call_control_id: null }));
    await insertBooking(env.DB, booking({ id: "past", status: "confirmed", starts_at: at(now - 24 * HOUR), ends_at: at(now - 23 * HOUR) }));
    await insertBooking(env.DB, booking({ id: "gone", status: "declined" }));
    await insertBooking(env.DB, booking({ id: "iv", status: "interview", starts_at: null, ends_at: null }));
    await insertBooking(env.DB, booking({ id: "busy", status: "confirming", starts_at: at(now + 48 * HOUR) }));

    expect((await h.owner("/api/bookings")).status).toBe(400);
    const res = await h.owner("/api/bookings?upcoming=1");
    expect(res.status).toBe(200);
    const { bookings } = await res.json<{ bookings: Array<Record<string, unknown>> }>();
    expect(bookings.map((b) => [b.id, b.status])).toEqual([
      ["sooner", "confirmed"],
      ["busy", "pending"],
      ["later", "pending"],
    ]);
    expect(bookings[0]).toMatchObject({ callId: null, expiresAt: null });
    expect(bookings[2]).toMatchObject({ callId: "c1", kind: "call" });
    expect(JSON.stringify(bookings)).not.toContain("@example.test");
  });

  it("confirms and declines through the same steps as the email's links", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    // Without Google nothing changes.
    const off = await post("/api/bookings/bk1/confirm");
    expect(off.status).toBe(503);
    expect(await env.DB.prepare("SELECT status FROM bookings WHERE id = 'bk1'").first("status")).toBe("pending");

    const google = new FakeGoogle();
    h = await makeHarness({}, { google });
    google.events.set("ev1", { id: "ev1", body: {}, query: new URLSearchParams() });
    google.events.set("ev2", { id: "ev2", body: {}, query: new URLSearchParams() });
    await insertBooking(env.DB, booking({ id: "bk1" }));
    await insertBooking(env.DB, booking({ id: "bk2", event_id: "ev2", guest_name: "Jordan Placeholder" }));
    await insertBooking(env.DB, booking({ id: "bk3", guest_email: null }));

    const ok = await post("/api/bookings/bk1/confirm");
    expect(ok.status).toBe(200);
    expect((await ok.json<{ booking: { status: string; id: string } }>()).booking).toMatchObject({ id: "bk1", status: "confirmed" });
    expect(google.patched).toHaveLength(1);
    // Asking again is answered with what happened, and Google is not asked twice.
    expect((await post("/api/bookings/bk1/confirm")).status).toBe(200);
    expect(google.patched).toHaveLength(1);
    const late = await post("/api/bookings/bk1/decline");
    expect(late.status).toBe(409);
    expect((await late.json<{ error: { code: string } }>()).error.code).toBe("already_decided");

    const declined = await post("/api/bookings/bk2/decline");
    expect(declined.status).toBe(200);
    expect((await declined.json<{ booking: { status: string } }>()).booking.status).toBe("declined");
    expect(google.deleted).toEqual(["ev2"]);

    const noEmail = await post("/api/bookings/bk3/confirm");
    expect(noEmail.status).toBe(409);
    expect((await noEmail.json<{ error: { code: string } }>()).error.code).toBe("cannot_confirm");

    const missing = await post("/api/bookings/nope/confirm");
    expect(missing.status).toBe(404);
    expect((await missing.json<{ error: { code: string } }>()).error.code).toBe("no_booking");
    expect((await h.owner("/api/bookings/bk1/confirm")).status).toBe(405);
    expect((await post("/api/bookings/bk1/maybe")).status).toBe(404);
  });

  it("keeps a hold when Google refuses the confirmation", async () => {
    const google = new FakeGoogle();
    google.patchEventFails = true;
    h = await makeHarness({}, { google });
    google.events.set("ev1", { id: "ev1", body: {}, query: new URLSearchParams() });
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const res = await post("/api/bookings/bk1/confirm");
    expect(res.status).toBe(502);
    expect(await env.DB.prepare("SELECT status FROM bookings WHERE id = 'bk1'").first("status")).toBe("pending");
  });
});

describe("the voicemail list", () => {
  it("adds, lists and removes numbers, and a number on it is off the block list", async () => {
    await seedCall({ id: "c1", route: "assistant", receivedAt: at(Date.now() - HOUR), from: "+15555550150" });
    await env.DB.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES ('+15555550150', NULL, ?1)").bind(at(Date.now())).run();

    expect((await post("/api/voicemail-list", { number: "not a number" })).status).toBe(400);
    expect((await post("/api/voicemail-list")).status).toBe(400);
    const added = await post("/api/voicemail-list", { number: "(555) 555-0150", note: "  Vendor\u0000 calls " });
    expect(added.status).toBe(201);
    expect((await added.json<{ number: Record<string, unknown> }>()).number).toMatchObject({ number: "+15555550150", note: "Vendor calls", calls: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM blocked_numbers").first("n")).toBe(0);
    expect((await post("/api/voicemail-list", { number: "+15555550150" })).status).toBe(200);

    const { numbers } = await (await h.owner("/api/voicemail-list")).json<{ numbers: Array<{ number: string }> }>();
    expect(numbers.map((n) => n.number)).toEqual(["+15555550150"]);

    expect((await h.owner("/api/voicemail-list/%2B15555550150", { method: "DELETE" })).status).toBe(204);
    expect((await h.owner("/api/voicemail-list/%2B15555550150", { method: "DELETE" })).status).toBe(204);
    expect((await h.owner("/api/voicemail-list/abc", { method: "DELETE" })).status).toBe(400);
    expect((await (await h.owner("/api/voicemail-list")).json<{ numbers: unknown[] }>()).numbers).toEqual([]);
    // Blocking takes it off the voicemail list again (the batch's own rule).
    await post("/api/voicemail-list", { number: "+15555550150" });
    await post("/api/blocked", { number: "+15555550150" });
    expect((await (await h.owner("/api/voicemail-list")).json<{ numbers: unknown[] }>()).numbers).toEqual([]);
  });
});

describe("the Google block on /api/status", () => {
  it("says not connected without the Google secrets", async () => {
    const { status } = await (await h.owner("/api/status")).json<{ status: { google: Record<string, unknown> } }>();
    expect(status.google).toMatchObject({ connected: false, contacts: null, calendar: null });
    expect(status.google.meetings).toEqual({ timeZone: "America/Los_Angeles", days: [1, 2, 3, 4, 5], callWindow: ["08:00", "12:00"], inPersonWindow: ["17:00", "20:00"], holdExpiryHours: 24 });
  });

  it("reports the contacts cache and the calendar once connected, without asking Google", async () => {
    h = await makeHarness({ GOOGLE_CLIENT_ID: "client-id", GOOGLE_CLIENT_SECRET: "client-secret", GOOGLE_REFRESH_TOKEN: "refresh-token" });
    let status = (await (await h.owner("/api/status")).json<{ status: { google: Record<string, unknown> } }>()).status;
    expect(status.google).toMatchObject({ connected: true, contacts: null, calendar: { name: "Your main calendar" } });

    const refreshed = at(Date.now() - HOUR);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO google_state (key, value) VALUES ('contacts_refreshed_at', ?1)").bind(refreshed),
      env.DB.prepare("INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550160', 'people/a', 'A', 'A', '', NULL, 0, ?1)").bind(refreshed),
      env.DB.prepare("INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550161', 'people/a', 'A', 'A', '', NULL, 0, ?1)").bind(refreshed),
      env.DB.prepare("INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550162', 'people/b', 'B', 'B', '', NULL, 1, ?1)").bind(refreshed),
    ]);
    status = (await (await h.owner("/api/status")).json<{ status: { google: Record<string, unknown> } }>()).status;
    expect(status.google.contacts).toEqual({ count: 2, refreshedAt: refreshed });
  });
});
