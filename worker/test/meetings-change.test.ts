// Cancel and reschedule a confirmed meeting from the owner API. Everything here is made up, and Google is
// the fake one: no real calendar, no email and no text to anyone.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { insertBooking, type Booking as StoredBooking } from "../src/google/bookings";
import { makeHarness, type ApiHarness } from "./api-helpers";
import { FakeGoogle } from "./googlefake";

let h: ApiHarness;
let google: FakeGoogle;

const HOUR = 3_600_000;
const at = (ms: number): string => new Date(ms).toISOString();
const NOTICE = "The caller is not told automatically. Call them back to let them know.";

function booking(over: Partial<StoredBooking> & { id: string }): Omit<StoredBooking, "decided_at" | "event_id"> & { event_id?: string | null } {
  const start = Date.now() + 48 * HOUR;
  return {
    status: "confirmed",
    kind: "call",
    starts_at: at(start),
    ends_at: at(start + HOUR / 2),
    caller_number: "+15555550142",
    call_control_id: null,
    guest_name: "Avery Sample",
    guest_email: "avery@example.test",
    email_is_new: 0,
    reason: "A contract role",
    created_at: at(Date.now() - HOUR),
    expires_at: null,
    event_id: "ev1",
    ...over,
  };
}

const post = (path: string, body?: unknown): Promise<Response> =>
  h.owner(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });

async function row(id: string): Promise<{ status: string; starts_at: string; ends_at: string; event_id: string | null; rescheduled_at: string | null }> {
  return (await env.DB.prepare("SELECT status, starts_at, ends_at, event_id, rescheduled_at FROM bookings WHERE id = ?1").bind(id).first())!;
}

const code = async (res: Response): Promise<string> => (await res.json<{ error: { code: string } }>()).error.code;

beforeEach(async () => {
  google = new FakeGoogle();
  google.events.set("ev1", { id: "ev1", body: {}, query: new URLSearchParams() });
  google.events.set("ev2", { id: "ev2", body: {}, query: new URLSearchParams() });
  h = await makeHarness({}, { google });
});

describe("auth", () => {
  it("answers 401 without sign-in, 403 from another site, and changes nothing", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    for (const action of ["cancel", "reschedule"]) {
      expect((await h.raw(`/api/bookings/bk1/${action}`, { method: "POST" })).status, action).toBe(401);
      const cross = await h.owner(`/api/bookings/bk1/${action}`, { method: "POST", headers: { "sec-fetch-site": "cross-site" } });
      expect(cross.status, action).toBe(403);
    }
    expect((await row("bk1")).status).toBe("confirmed");
    expect(google.deleted).toEqual([]);
    expect(google.patched).toEqual([]);
  });

  it("allows POST only and knows only its own actions", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    expect((await h.owner("/api/bookings/bk1/cancel")).status).toBe(405);
    expect((await h.owner("/api/bookings/bk1/reschedule")).status).toBe(405);
    expect((await post("/api/bookings/bk1/postpone")).status).toBe(404);
  });
});

describe("cancel", () => {
  it("deletes the event silently, marks the booking and says the caller is not told", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const res = await post("/api/bookings/bk1/cancel");
    expect(res.status).toBe(200);
    const body = await res.json<{ booking: { id: string; status: string }; callerNotice: string }>();
    expect(body.booking).toMatchObject({ id: "bk1", status: "cancelled" });
    expect(body.callerNotice).toBe(NOTICE);
    expect(google.deleted).toEqual(["ev1"]);
    expect(google.requests.filter((r) => r.startsWith("DELETE"))).toHaveLength(1);
    expect((await row("bk1")).status).toBe("cancelled");
    // No guest email is exposed.
    expect(JSON.stringify(body)).not.toContain("@example.test");
  });

  it("asks Google never to notify the guest", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    await post("/api/bookings/bk1/cancel");
    expect(google.deleteQueries.map((q) => q.get("sendUpdates"))).toEqual(["none"]);
  });

  it("is idempotent: a repeat answers 200 and does not ask Google again", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    await post("/api/bookings/bk1/cancel");
    const again = await post("/api/bookings/bk1/cancel");
    expect(again.status).toBe(200);
    expect((await again.json<{ booking: { status: string }; callerNotice: string }>()).booking.status).toBe("cancelled");
    expect(google.deleted).toEqual(["ev1"]);
  });

  it("refuses a booking that is not confirmed, and changes nothing", async () => {
    await insertBooking(env.DB, booking({ id: "p", status: "pending", expires_at: at(Date.now() + HOUR) }));
    await insertBooking(env.DB, booking({ id: "d", status: "declined", event_id: "ev2" }));
    await insertBooking(env.DB, booking({ id: "x", status: "expired", event_id: "ev2" }));
    for (const id of ["p", "d", "x"]) {
      const res = await post(`/api/bookings/${id}/cancel`);
      expect(res.status, id).toBe(409);
      expect(await code(res), id).toBe("not_confirmed");
    }
    expect((await row("p")).status).toBe("pending");
    expect(google.deleted).toEqual([]);
  });

  it("answers 404 for a booking that does not exist and for an interview request", async () => {
    await insertBooking(env.DB, booking({ id: "iv", status: "interview", starts_at: null, ends_at: null, event_id: null }));
    expect((await post("/api/bookings/nope/cancel")).status).toBe(404);
    expect((await post("/api/bookings/iv/cancel")).status).toBe(404);
  });

  it("refuses a meeting that is already over", async () => {
    await insertBooking(env.DB, booking({ id: "old", starts_at: at(Date.now() - 3 * HOUR), ends_at: at(Date.now() - 2 * HOUR) }));
    const res = await post("/api/bookings/old/cancel");
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("meeting_over");
    expect(google.deleted).toEqual([]);
  });

  it("keeps the meeting confirmed when Google refuses, and a retry works", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    google.deleteEventFails = true;
    const res = await post("/api/bookings/bk1/cancel");
    expect(res.status).toBe(502);
    expect(await code(res)).toBe("google_refused");
    expect((await row("bk1")).status).toBe("confirmed");
    google.deleteEventFails = false;
    expect((await post("/api/bookings/bk1/cancel")).status).toBe(200);
    expect((await row("bk1")).status).toBe("cancelled");
  });

  it("counts an event that is already gone as deleted", async () => {
    await insertBooking(env.DB, booking({ id: "bk1", event_id: "missing" }));
    expect((await post("/api/bookings/bk1/cancel")).status).toBe(200);
    expect((await row("bk1")).status).toBe("cancelled");
  });

  it("changes nothing while Google is not connected", async () => {
    h = await makeHarness();
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const res = await post("/api/bookings/bk1/cancel");
    expect(res.status).toBe(503);
    expect(await code(res)).toBe("google_not_connected");
    expect((await row("bk1")).status).toBe("confirmed");
  });

  it("leaves the cancelled meeting out of the upcoming list and frees its time", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    await post("/api/bookings/bk1/cancel");
    const { bookings } = await (await h.owner("/api/bookings?upcoming=1")).json<{ bookings: unknown[] }>();
    expect(bookings).toEqual([]);
    // Its email link no longer confirms it.
    const confirm = await post("/api/bookings/bk1/confirm");
    expect(confirm.status).toBe(409);
    expect(await code(confirm)).toBe("already_decided");
  });
});

describe("a booking keeps the calendar its event is on", () => {
  const BIZ = "biz-calendar-fake@example.test";

  beforeEach(async () => {
    google = new FakeGoogle();
    h = await makeHarness({ GOOGLE_CALENDAR_ID: BIZ }, { google });
  });

  it("moves and cancels an older booking on the main calendar, though the business calendar is configured", async () => {
    google.events.set("ev1", { id: "ev1", calendar: "primary", body: {}, query: new URLSearchParams() });
    await insertBooking(env.DB, booking({ id: "old" }));
    expect((await post("/api/bookings/old/reschedule", { startsAt: at(Date.now() + 72 * HOUR) })).status).toBe(200);
    expect((await post("/api/bookings/old/cancel")).status).toBe(200);
    expect(google.eventCalendars).toEqual(["PATCH primary", "DELETE primary"]);
  });

  it("uses the stored calendar of a newer booking", async () => {
    google.events.set("ev1", { id: "ev1", calendar: "stored-fake", body: {}, query: new URLSearchParams() });
    await insertBooking(env.DB, booking({ id: "new", calendar_id: "stored-fake" }));
    expect((await post("/api/bookings/new/reschedule", { startsAt: at(Date.now() + 72 * HOUR) })).status).toBe(200);
    expect((await post("/api/bookings/new/cancel")).status).toBe(200);
    expect(google.eventCalendars).toEqual(["PATCH stored-fake", "DELETE stored-fake"]);
  });
});

describe("reschedule", () => {
  const newStart = (): string => at(Date.now() + 72 * HOUR);

  it("moves the event and the booking, keeps the length, and sends nothing to the guest", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const start = Date.now() + 72 * HOUR;
    const res = await post("/api/bookings/bk1/reschedule", { startsAt: at(start) });
    expect(res.status).toBe(200);
    const body = await res.json<{ booking: { status: string; startsAt: string; endsAt: string }; callerNotice: string }>();
    expect(body.callerNotice).toBe(NOTICE);
    expect(body.booking).toMatchObject({ status: "confirmed", startsAt: at(start), endsAt: at(start + HOUR / 2) });
    const stored = await row("bk1");
    expect(stored).toMatchObject({ starts_at: at(start), ends_at: at(start + HOUR / 2) });
    expect(stored.rescheduled_at).not.toBeNull();
    expect(google.patched).toHaveLength(1);
    const sent = google.patched[0]!;
    expect(sent.query.get("sendUpdates")).toBe("none");
    expect(sent.body).toMatchObject({ start: { dateTime: at(start) }, end: { dateTime: at(start + HOUR / 2) } });
    expect(sent.body).not.toHaveProperty("attendees");
  });

  it("accepts a start with an offset and stores it as UTC", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const start = Math.ceil((Date.now() + 72 * HOUR) / 1000) * 1000;
    const local = new Date(start - 8 * HOUR).toISOString().replace("Z", "-08:00");
    const res = await post("/api/bookings/bk1/reschedule", { startsAt: local });
    expect(res.status).toBe(200);
    expect((await row("bk1")).starts_at).toBe(at(start));
  });

  it("is idempotent: the same request again answers 200 and does not touch Google again", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const startsAt = newStart();
    expect((await post("/api/bookings/bk1/reschedule", { startsAt })).status).toBe(200);
    const again = await post("/api/bookings/bk1/reschedule", { startsAt });
    expect(again.status).toBe(200);
    expect((await again.json<{ booking: { startsAt: string } }>()).booking.startsAt).toBe(startsAt);
    expect(google.patched).toHaveLength(1);
  });

  it("refuses a time in the past or now, and a bad or missing time", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const past = await post("/api/bookings/bk1/reschedule", { startsAt: at(Date.now() - HOUR) });
    expect(past.status).toBe(400);
    expect(await code(past)).toBe("time_in_past");
    for (const body of [{}, { startsAt: "tomorrow" }, { startsAt: 12345 }, { startsAt: "2030-13-45T99:00:00Z" }, { startsAt: "" }]) {
      const res = await post("/api/bookings/bk1/reschedule", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await code(res)).toBe("bad_time");
    }
    expect((await post("/api/bookings/bk1/reschedule")).status).toBe(400);
    expect(google.patched).toEqual([]);
  });

  it("refuses a time that overlaps another held or confirmed meeting, but not a cancelled or declined one", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const other = Date.now() + 96 * HOUR;
    await insertBooking(env.DB, booking({ id: "held", status: "pending", event_id: "ev2", starts_at: at(other), ends_at: at(other + HOUR / 2), expires_at: at(Date.now() + HOUR) }));
    // An overlap by a few minutes is a clash; so is the same moment.
    for (const start of [other, other + 10 * 60_000, other - 20 * 60_000]) {
      const res = await post("/api/bookings/bk1/reschedule", { startsAt: at(start) });
      expect(res.status, at(start)).toBe(409);
      expect(await code(res)).toBe("time_taken");
    }
    expect((await row("bk1")).starts_at).not.toBe(at(other));
    expect(google.patched).toEqual([]);
    // Back to back is fine.
    expect((await post("/api/bookings/bk1/reschedule", { startsAt: at(other + HOUR / 2) })).status).toBe(200);
    // A declined meeting no longer takes the time.
    await env.DB.prepare("UPDATE bookings SET status = 'declined' WHERE id = 'held'").run();
    expect((await post("/api/bookings/bk1/reschedule", { startsAt: at(other) })).status).toBe(200);
  });

  it("refuses a time that overlaps a confirmed meeting", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const other = Date.now() + 120 * HOUR;
    await insertBooking(env.DB, booking({ id: "bk2", event_id: "ev2", starts_at: at(other), ends_at: at(other + HOUR / 2) }));
    const res = await post("/api/bookings/bk1/reschedule", { startsAt: at(other) });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("time_taken");
  });

  it("refuses a booking that is not confirmed, an unknown one, and a meeting that is over", async () => {
    await insertBooking(env.DB, booking({ id: "p", status: "pending", expires_at: at(Date.now() + HOUR) }));
    await insertBooking(env.DB, booking({ id: "c", status: "cancelled", event_id: "ev2" }));
    await insertBooking(env.DB, booking({ id: "old", starts_at: at(Date.now() - 3 * HOUR), ends_at: at(Date.now() - 2 * HOUR) }));
    for (const [id, status, expected] of [["p", 409, "not_confirmed"], ["c", 409, "not_confirmed"], ["old", 409, "meeting_over"]] as const) {
      const res = await post(`/api/bookings/${id}/reschedule`, { startsAt: newStart() });
      expect([id, res.status]).toEqual([id, status]);
      expect(await code(res)).toBe(expected);
    }
    expect((await post("/api/bookings/nope/reschedule", { startsAt: newStart() })).status).toBe(404);
    expect(google.patched).toEqual([]);
  });

  it("puts the old time back when Google refuses, and a retry works", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const before = await row("bk1");
    google.patchEventFails = true;
    const res = await post("/api/bookings/bk1/reschedule", { startsAt: newStart() });
    expect(res.status).toBe(502);
    expect(await code(res)).toBe("google_refused");
    expect(await row("bk1")).toMatchObject({ starts_at: before.starts_at, ends_at: before.ends_at, status: "confirmed", rescheduled_at: null });
    google.patchEventFails = false;
    expect((await post("/api/bookings/bk1/reschedule", { startsAt: newStart() })).status).toBe(200);
  });

  it("puts the old time back and says so when the calendar event is gone", async () => {
    await insertBooking(env.DB, booking({ id: "bk1", event_id: "missing" }));
    const before = await row("bk1");
    const res = await post("/api/bookings/bk1/reschedule", { startsAt: newStart() });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("event_missing");
    expect((await row("bk1")).starts_at).toBe(before.starts_at);
  });

  it("changes nothing while Google is not connected", async () => {
    h = await makeHarness();
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const before = await row("bk1");
    const res = await post("/api/bookings/bk1/reschedule", { startsAt: newStart() });
    expect(res.status).toBe(503);
    expect(await code(res)).toBe("google_not_connected");
    expect((await row("bk1")).starts_at).toBe(before.starts_at);
  });

  it("shows the new time in the upcoming list", async () => {
    await insertBooking(env.DB, booking({ id: "bk1" }));
    const startsAt = newStart();
    await post("/api/bookings/bk1/reschedule", { startsAt });
    const { bookings } = await (await h.owner("/api/bookings?upcoming=1")).json<{ bookings: Array<{ startsAt: string }> }>();
    expect(bookings.map((b) => b.startsAt)).toEqual([startsAt]);
  });
});
