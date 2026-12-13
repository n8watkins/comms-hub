// Meetings for the owner API: the bookings the assistant proposed (google/bookings.ts), in the shape the
// Hub shows. Deciding on one goes through decideBooking, the same code as the Confirm and Decline links
// in the summary email, so both always agree. The guest's email address never leaves the server.

import {
  cancelBooking,
  getBooking,
  rescheduleBooking,
  type Booking as StoredBooking,
  type BookingChange,
  type BookingDeps,
  type BookingStatus as StoredStatus,
} from "../google/bookings";
import type { ApiLine } from "../lines";
import { apiError, json, readJsonObject } from "./http";
import { lineOf, type LineView } from "./lineview";

export type BookingStatus = "pending" | "confirmed" | "declined" | "expired" | "interview" | "cancelled";

export interface Booking {
  id: string;
  status: BookingStatus;
  kind: "call" | "in_person" | "interview";
  startsAt: string | null;
  endsAt: string | null;
  guestName: string;
  /** True when an invitation can go out (an address from the contacts or given on the call). */
  hasGuestEmail: boolean;
  emailIsNew: boolean;
  reason: string;
  /** The hold is released at this time unless the owner decides. */
  expiresAt: string | null;
  /** The call it came from (its session id), when known. */
  callId: string | null;
  callerNumber: string | null;
  /** The line of the call it came from (lines.ts). */
  line: ApiLine;
}

/** "confirming" is a confirmation in flight: to the owner it is still a hold until it is done. */
function statusOf(status: StoredStatus): BookingStatus {
  return status === "confirming" ? "pending" : status;
}

export function toApiBooking(b: StoredBooking, callId: string | null, view: LineView): Booking {
  return {
    id: b.id,
    status: statusOf(b.status),
    kind: b.status === "interview" ? "interview" : b.kind === "in_person" ? "in_person" : "call",
    startsAt: b.starts_at,
    endsAt: b.ends_at,
    guestName: b.guest_name,
    hasGuestEmail: b.guest_email !== null && b.guest_email !== "",
    emailIsNew: b.email_is_new === 1,
    reason: b.reason,
    expiresAt: b.status === "pending" || b.status === "confirming" ? b.expires_at : null,
    callId,
    callerNumber: b.caller_number,
    line: lineOf(view, b.line_id),
  };
}

const COLUMNS =
  "b.id, b.status, b.kind, b.starts_at, b.ends_at, b.caller_number, b.call_control_id, b.guest_name, b.guest_email, b.email_is_new, b.reason, b.event_id, b.created_at, b.expires_at, b.decided_at, b.line_id";

type Row = StoredBooking & { call_session_id: string | null };

/**
 * Holds still waiting for the owner's decision and confirmed meetings still to come, soonest first.
 * Interview requests are left out: nothing is on the calendar for them.
 */
export async function upcomingBookings(db: D1Database, view: LineView, now: Date = new Date()): Promise<Booking[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS}, c.call_session_id FROM bookings b
       LEFT JOIN calls c ON c.call_control_id = b.call_control_id AND b.call_control_id IS NOT NULL
       WHERE b.status IN ('pending', 'confirming') OR (b.status = 'confirmed' AND b.starts_at > ?1)
       ORDER BY b.starts_at, b.id LIMIT 100`,
    )
    .bind(now.toISOString())
    .all<Row>();
  return results.map((r) => toApiBooking(r, r.call_session_id, view));
}

/** One booking in the API's shape, with the call it came from. */
export async function apiBooking(db: D1Database, id: string, view: LineView): Promise<Booking | null> {
  const b = await getBooking(db, id);
  return b ? toApiBooking(b, await callIdFor(db, b.call_control_id), view) : null;
}

export async function callIdFor(db: D1Database, controlId: string | null): Promise<string | null> {
  if (!controlId) return null;
  const row = await db.prepare("SELECT call_session_id FROM calls WHERE call_control_id = ?1 LIMIT 1").bind(controlId).first<{ call_session_id: string }>();
  return row?.call_session_id ?? null;
}

/**
 * The meeting each call proposed or held, by call control id (the assistant's tools always record it):
 * the newest booking for each. Calls without one are not in the map.
 */
export async function bookingsByCall(db: D1Database, calls: Array<{ id: string; controlId: string | null }>, view: LineView): Promise<Map<string, Booking>> {
  const byControl = new Map(calls.filter((c) => c.controlId !== null).map((c) => [c.controlId as string, c.id] as const));
  const out = new Map<string, Booking>();
  if (byControl.size === 0) return out;
  const ids = [...byControl.keys()];
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM bookings b WHERE b.call_control_id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")}) ORDER BY b.created_at DESC`)
    .bind(...ids)
    .all<StoredBooking>();
  for (const b of results) {
    const callId = b.call_control_id ? byControl.get(b.call_control_id) : undefined;
    if (callId && !out.has(callId)) out.set(callId, toApiBooking(b, callId, view));
  }
  return out;
}

// -- Cancel and reschedule a confirmed meeting ---------------------------------------------------------------

/** Shown by the app after either change: nothing was sent to the caller or the guest. */
export const CALLER_NOTICE = "The caller is not told automatically. Call them back to let them know.";

/** POST /api/bookings/:id/cancel and /reschedule (body `{startsAt}`): the HTTP answer for each outcome. */
export async function handleBookingChange(request: Request, deps: BookingDeps, db: D1Database, view: LineView, action: "cancel" | "reschedule", id: string): Promise<Response> {
  let change: BookingChange;
  if (action === "cancel") {
    change = await cancelBooking(deps, id);
  } else {
    const body = await readJsonObject(request);
    if (!body) return apiError(400, "bad_body", "Send a JSON object with the new start time, such as {\"startsAt\": \"2030-01-15T17:00:00Z\"}.");
    change = await rescheduleBooking(deps, id, body.startsAt);
  }
  const verb = action === "cancel" ? "cancelled" : "moved";
  switch (change.outcome) {
    case "not_found":
      return apiError(404, "no_booking", "This meeting does not exist. Nothing was changed.");
    case "no_google":
      return apiError(503, "google_not_connected", "Google is not connected, so nothing was changed. Connect it first (Settings, Contacts and calendar).");
    case "bad_time":
      return apiError(400, "bad_time", "Send the new start time as a date and time, such as 2030-01-15T17:00:00Z. Nothing was changed.");
    case "not_confirmed":
      return apiError(409, "not_confirmed", change.booking.status === "pending" || change.booking.status === "confirming" ? "This meeting is not confirmed yet. Decline it instead. Nothing was changed." : "Only a confirmed meeting can be changed, and this one is not. Nothing was changed.");
    case "meeting_over":
      return apiError(409, "meeting_over", "This meeting is already over. Nothing was changed.");
    case "time_in_past":
      return apiError(400, "time_in_past", "Pick a time in the future. Nothing was changed.");
    case "time_taken":
      return apiError(409, "time_taken", "Another meeting or hold is already at that time. Pick another time. Nothing was changed.");
    case "changed":
      return apiError(409, "changed_meanwhile", "This meeting was changed a moment ago. Reload the list and try again. Nothing was changed.");
    case "event_missing":
      return apiError(409, "event_missing", "The calendar event is gone, so it cannot be moved. Nothing was changed.");
    case "google_failed":
      return apiError(502, "google_refused", `Google did not accept the change, so the meeting is not ${verb}. Try again in a minute.`);
    case "done":
    case "already":
      return json(200, { booking: toApiBooking(change.booking, await callIdFor(db, change.booking.call_control_id), view), callerNotice: CALLER_NOTICE });
  }
}
