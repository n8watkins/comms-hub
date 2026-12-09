// Meetings for the owner API: the bookings the assistant proposed (google/bookings.ts), in the shape the
// Hub shows. Deciding on one goes through decideBooking, the same code as the Confirm and Decline links
// in the summary email, so both always agree. The guest's email address never leaves the server.

import { getBooking, type Booking as StoredBooking, type BookingStatus as StoredStatus } from "../google/bookings";

export type BookingStatus = "pending" | "confirmed" | "declined" | "expired" | "interview";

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
}

/** "confirming" is a confirmation in flight: to the owner it is still a hold until it is done. */
function statusOf(status: StoredStatus): BookingStatus {
  return status === "confirming" ? "pending" : status;
}

export function toApiBooking(b: StoredBooking, callId: string | null): Booking {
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
  };
}

const COLUMNS =
  "b.id, b.status, b.kind, b.starts_at, b.ends_at, b.caller_number, b.call_control_id, b.guest_name, b.guest_email, b.email_is_new, b.reason, b.event_id, b.created_at, b.expires_at, b.decided_at";

type Row = StoredBooking & { call_session_id: string | null };

/**
 * Holds still waiting for the owner's decision and confirmed meetings still to come, soonest first.
 * Interview requests are left out: nothing is on the calendar for them.
 */
export async function upcomingBookings(db: D1Database, now: Date = new Date()): Promise<Booking[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS}, c.call_session_id FROM bookings b
       LEFT JOIN calls c ON c.call_control_id = b.call_control_id AND b.call_control_id IS NOT NULL
       WHERE b.status IN ('pending', 'confirming') OR (b.status = 'confirmed' AND b.starts_at > ?1)
       ORDER BY b.starts_at, b.id LIMIT 100`,
    )
    .bind(now.toISOString())
    .all<Row>();
  return results.map((r) => toApiBooking(r, r.call_session_id));
}

/** One booking in the API's shape, with the call it came from. */
export async function apiBooking(db: D1Database, id: string): Promise<Booking | null> {
  const b = await getBooking(db, id);
  return b ? toApiBooking(b, await callIdFor(db, b.call_control_id)) : null;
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
export async function bookingsByCall(db: D1Database, calls: Array<{ id: string; controlId: string | null }>): Promise<Map<string, Booking>> {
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
    if (callId && !out.has(callId)) out.set(callId, toApiBooking(b, callId));
  }
  return out;
}
