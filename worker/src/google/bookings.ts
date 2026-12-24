// Pending bookings: storage, the owner's Confirm and Decline pages, expiry, and the "Proposed time" box
// for the summary email.
//
// A booking is a tentative hold on the owner's calendar made by the assistant (see tools.ts). The owner
// decides from the summary email. Each link shows a page on GET and only a POST acts, so a mail scanner
// that opens links changes nothing. Every transition is a single atomic UPDATE, so a double tap, a
// second device or a repeated delivery acts once, and every repeat says plainly what already happened.

import { escapeHtml, formatLocalTime } from "../emailkit";
import { EMAIL_LINK_TTL_SECONDS, buildCallLink, buildGoogleLink, hubCallUrl } from "../links";
import { lineById, lineForNumber, loadLines, type Line } from "../lines";
import { formatPhone } from "../phone";
import type { ExtraPanel } from "../summaryemail";
import { confirmEvent, deleteEvent, moveEvent } from "./calendar";
import type { GoogleClient } from "./client";
import { GoogleError } from "./client";
import { LEGACY_CALENDAR_ID, type MeetingRules } from "./config";
import { composeHoldExpiredEmail, kindLabel, type HoldEmail } from "./holdemail";
import type { Tone } from "../emailkit";
import { detailsPanel, kicker, note, outcome, ownerPage, postButton, simplePage } from "./pages";

export type BookingStatus = "pending" | "confirming" | "confirmed" | "declined" | "expired" | "interview" | "cancelled";

export interface Booking {
  id: string;
  status: BookingStatus;
  kind: string;
  starts_at: string | null;
  ends_at: string | null;
  caller_number: string | null;
  call_control_id: string | null;
  guest_name: string;
  guest_email: string | null;
  email_is_new: number;
  reason: string;
  event_id: string | null;
  /** The calendar the event is on; null for a booking made before this was stored (see calendarOf). */
  calendar_id?: string | null;
  created_at: string;
  expires_at: string | null;
  decided_at: string | null;
  /** The line of the call that made it (migration 0024); null reads as the default line. */
  line_id?: string | null;
}

const COLUMNS =
  "id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, calendar_id, created_at, expires_at, decided_at, line_id";
/** A booking stuck in "confirming" longer than this is assumed abandoned and may be retaken. */
export const CONFIRM_CLAIM_TTL_MS = 2 * 60 * 1000;

export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(15));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_");
}

export async function getBooking(db: D1Database, id: string): Promise<Booking | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM bookings WHERE id = ?1`).bind(id).first<Booking>();
}

export async function insertBooking(db: D1Database, b: Omit<Booking, "decided_at" | "event_id"> & { event_id?: string | null }): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, calendar_id, created_at, expires_at, line_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
    )
    .bind(b.id, b.status, b.kind, b.starts_at, b.ends_at, b.caller_number, b.call_control_id, b.guest_name, b.guest_email, b.email_is_new, b.reason, b.event_id ?? null, b.calendar_id ?? null, b.created_at, b.expires_at, b.line_id ?? null)
    .run();
}

/**
 * Inserts a pending booking only while the limits hold, in one statement so two calls at the same moment
 * cannot both slip under a limit: at most "perNumber" pending holds for the caller's number and "total"
 * pending holds overall. Returns false when a limit stopped it.
 */
export async function insertPendingLimited(
  db: D1Database,
  b: Omit<Booking, "decided_at" | "event_id">,
  limits: { perNumber: number; total: number },
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, created_at, expires_at, line_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?16
       WHERE (SELECT COUNT(*) FROM bookings WHERE status IN ('pending', 'confirming')) < ?14
         AND (?6 IS NULL OR (SELECT COUNT(*) FROM bookings WHERE status IN ('pending', 'confirming') AND caller_number = ?6) < ?15)`,
    )
    .bind(b.id, b.status, b.kind, b.starts_at, b.ends_at, b.caller_number, b.call_control_id, b.guest_name, b.guest_email, b.email_is_new, b.reason, b.created_at, b.expires_at, limits.total, limits.perNumber, b.line_id ?? null)
    .run();
  return result.meta.changes === 1;
}

export async function setEventId(db: D1Database, id: string, eventId: string, calendarId: string): Promise<void> {
  await db.prepare("UPDATE bookings SET event_id = ?2, calendar_id = ?3 WHERE id = ?1").bind(id, eventId, calendarId).run();
}

/**
 * The calendar a booking's event is on: the one stored when the event was made. A row from before the id
 * was stored has null, and its event is on the calendar the Worker used then, "primary", whatever is
 * configured now.
 */
export function calendarOf(b: Pick<Booking, "calendar_id">): string {
  return b.calendar_id || LEGACY_CALENDAR_ID;
}

export async function deleteBooking(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM bookings WHERE id = ?1 AND status = 'pending' AND event_id IS NULL").bind(id).run();
}

/** Pending holds that still take time on the calendar, as busy ranges. */
export async function pendingBusy(db: D1Database): Promise<Array<{ start: number; end: number }>> {
  const rows = await db
    .prepare("SELECT starts_at, ends_at FROM bookings WHERE status IN ('pending', 'confirming') AND starts_at IS NOT NULL")
    .all<{ starts_at: string; ends_at: string }>();
  return rows.results.flatMap((r) => {
    const start = Date.parse(r.starts_at);
    const end = Date.parse(r.ends_at);
    return Number.isNaN(start) || Number.isNaN(end) ? [] : [{ start, end }];
  });
}

/** The bookings that belong to one call: by its call control id, else by number within three hours. */
export async function bookingsForCall(db: D1Database, controlId: string | null, number: string | null, sinceIso: string): Promise<Booking[]> {
  const rows = await db
    .prepare(
      `SELECT ${COLUMNS} FROM bookings
       WHERE (call_control_id IS NOT NULL AND call_control_id = ?1)
          OR (?1 IS NULL AND caller_number IS NOT NULL AND caller_number = ?2 AND created_at >= ?3)
       ORDER BY created_at DESC LIMIT 5`,
    )
    .bind(controlId, number, sinceIso)
    .all<Booking>();
  return rows.results;
}

// -- Dates ---------------------------------------------------------------------------------------------

function when(b: Booking): string {
  return b.starts_at ? formatLocalTime(b.starts_at) : "";
}


// -- The "Proposed time" panel in the summary email -------------------------------------------------------

/**
 * The panel for the pending (or interview) booking of this call, or null. A pending hold carries Confirm
 * (the email's main action) and Decline inside the panel; an interview request has no action.
 */
export async function proposedPanel(b: Booking, origin: string, secret: string): Promise<ExtraPanel | null> {
  if (b.status === "interview") {
    const reason = b.reason && b.reason.toLowerCase() !== "interview" ? `About: ${b.reason}` : "";
    return {
      title: "Interview request",
      lines: [`${b.guest_name} asked about an interview`, reason, "No time was offered or held. You arrange interviews yourself."].filter((l) => l !== ""),
      tone: "warn",
      actions: [],
    };
  }
  if (b.status !== "pending") return null;
  const confirm = await buildGoogleLink(origin, secret, "confirm", b.id, EMAIL_LINK_TTL_SECONDS);
  const decline = await buildGoogleLink(origin, secret, "decline", b.id, EMAIL_LINK_TTL_SECONDS);
  const guest = b.guest_email ? `Invitation to ${b.guest_email}${b.email_is_new ? " (new address given on the call)" : " (from your contacts)"}` : "No email address yet";
  const expiry = b.expires_at ? `Held until ${formatLocalTime(b.expires_at)} unless you decide` : "";
  return {
    title: "Proposed time",
    lines: [`${kindLabel(b.kind)} with ${b.guest_name}`, when(b), `About: ${b.reason}`, guest, expiry].filter((l) => l !== ""),
    tone: "neutral",
    actions: [
      ...(confirm ? [{ label: "Confirm", href: confirm, tone: "primary" as const }] : []),
      ...(decline ? [{ label: "Decline", href: decline, tone: "secondary" as const }] : []),
    ],
  };
}

// -- The owner's pages ------------------------------------------------------------------------------------

export interface BookingDeps {
  db: D1Database;
  google: GoogleClient | null;
  rules: MeetingRules;
  linkSecret: string;
  log: (event: string, data?: Record<string, unknown>) => void;
}

const PAGE_LABEL = "Proposed time";

/** What the owner needs to recognize the proposal, as plain lines for a details panel. */
function bookingLines(b: Booking): string[] {
  return [
    `${kindLabel(b.kind)} with ${b.guest_name}`,
    when(b),
    `About: ${b.reason}`,
    b.caller_number ? `Called from ${formatPhone(b.caller_number)}` : "",
    b.guest_email ? `Invitation to ${b.guest_email}` : "",
  ];
}

/** A result page about one booking: what happened, the booking, and a sentence. */
function bookingPage(line: Line, status: number, title: string, tone: Tone, b: Booking, message: string): Response {
  return ownerPage(status, { line, title, body: `${kicker(PAGE_LABEL)}${outcome(title, tone)}${detailsPanel(bookingLines(b))}${note(message)}` });
}

function alreadyPage(line: Line, b: Booking, asked: "confirm" | "decline"): Response | null {
  switch (b.status) {
    case "confirmed":
      return asked === "confirm"
        ? bookingPage(line, 200, "Already confirmed", "ok", b, "The invitation was sent. Nothing more was done.")
        : bookingPage(line, 200, "Already confirmed", "neutral", b, "The invitation was already sent. Nothing was changed. Delete the event in your calendar if you want it gone.");
    case "declined":
      return bookingPage(line, 200, "Already declined", "neutral", b, "The hold was removed. Nothing was changed.");
    case "cancelled":
      return bookingPage(line, 200, "Cancelled", "neutral", b, "You cancelled this meeting in the app. Nothing was changed.");
    case "expired":
      return bookingPage(line, 200, "Hold expired", "warn", b, "It was not decided in time, so the hold was removed. Nothing was changed.");
    case "confirming":
      return bookingPage(line, 200, "Being confirmed", "neutral", b, "This is being confirmed right now. Check your calendar in a minute.");
    default:
      return null;
  }
}

/** GET shows the proposal; POST acts. `action` is "confirm" or "decline". The pages show the booking's line, one of `lines`. */
export async function handleBookingLink(request: Request, deps: BookingDeps, lines: readonly Line[], action: "confirm" | "decline", id: string): Promise<Response> {
  const b = await getBooking(deps.db, id);
  const line = lineById(lines, b?.line_id);
  if (!b || b.status === "interview") return simplePage(line, 404, "Not found", "This proposal does not exist. Nothing was changed.");
  const path = new URL(request.url).pathname;
  if (request.method === "GET") {
    const done = alreadyPage(line, b, action);
    if (done) return done;
    const verb = action === "confirm" ? "Confirm" : "Decline";
    const detail =
      action === "confirm"
        ? `The hold becomes a real event and Google invites the guest${b.kind === "call" ? ", with a Google Meet link" : ""}.`
        : "The hold is deleted from your calendar. The caller is not told.";
    return ownerPage(200, {
      line,
      title: `${verb} this time?`,
      body: `${kicker(PAGE_LABEL)}<h1>${escapeHtml(verb)} this time?</h1>${detailsPanel(bookingLines(b))}${note(detail)}${postButton(path, verb)}`,
    });
  }
  const decision = await decideBooking(deps, action, id);
  switch (decision.outcome) {
    case "not_found":
      return simplePage(line, 404, "Not found", "This proposal does not exist. Nothing was changed.");
    case "no_google":
      return simplePage(line, 503, "Google is not connected", "Nothing was changed. Connect Google first (see the README).", undefined, PAGE_LABEL);
    case "already":
      return alreadyPage(line, decision.booking, action) ?? simplePage(line, 200, "Nothing to do", "Nothing was changed.", undefined, PAGE_LABEL);
    case "cannot_confirm":
      return simplePage(line, 409, "Cannot confirm", "This hold has no email address or calendar event, so no invitation can be sent. Nothing was changed.", undefined, PAGE_LABEL);
    case "hold_not_deleted":
      return bookingPage(line, 200, "Declined, but the hold is still on your calendar", "warn", b, `Google did not let the hold be deleted. Delete the event called "HOLD: ${b.guest_name}" yourself.`);
    case "google_failed":
      return bookingPage(line, 502, "Not confirmed", "warn", b, "Google did not accept the confirmation, so it is still a hold and no invitation was sent. Try the link again in a minute.");
    case "done":
      return action === "decline"
        ? bookingPage(line, 200, "Declined", "ok", b, "The hold was deleted from your calendar. The caller was not told.")
        : bookingPage(line, 200, "Confirmed", "ok", b, `Google sent the invitation${b.kind === "call" ? " with a Meet link" : ""}.`);
  }
}

/**
 * What deciding on a booking came to. The signed links (handleBookingLink) and the owner API
 * (api/owner.ts) both decide through decideBooking and only word the outcome differently.
 *   done              the decision was made now
 *   already           it was decided before (or is being confirmed right now); `booking` says how
 *   not_found         no such booking, or an interview request (nothing to decide)
 *   no_google         Google is not connected; nothing was changed
 *   cannot_confirm    the hold has no guest email or calendar event, so no invitation can be sent
 *   hold_not_deleted  declined, but Google did not delete the hold from the calendar
 *   google_failed     Google refused the confirmation; it is still a hold
 */
export type BookingDecision =
  | { outcome: "done"; booking: Booking }
  | { outcome: "already"; booking: Booking }
  | { outcome: "not_found" }
  | { outcome: "no_google" }
  | { outcome: "cannot_confirm"; booking: Booking }
  | { outcome: "hold_not_deleted"; booking: Booking }
  | { outcome: "google_failed"; booking: Booking };

/** Confirms or declines one booking. Every transition is one atomic UPDATE, so a repeat acts once. */
export async function decideBooking(deps: BookingDeps, action: "confirm" | "decline", id: string): Promise<BookingDecision> {
  const b = await getBooking(deps.db, id);
  if (!b || b.status === "interview") return { outcome: "not_found" };
  if (!deps.google) return { outcome: "no_google" };
  const latest = async (): Promise<Booking> => (await getBooking(deps.db, id)) ?? b;

  if (action === "decline") {
    const decidedAt = new Date().toISOString();
    const claim = await deps.db.prepare("UPDATE bookings SET status = 'declined', decided_at = ?2 WHERE id = ?1 AND status = 'pending'").bind(id, decidedAt).run();
    if (claim.meta.changes !== 1) return { outcome: "already", booking: await latest() };
    const declined: Booking = { ...b, status: "declined", decided_at: decidedAt };
    try {
      if (b.event_id) await deleteEvent(deps.google, deps.rules, calendarOf(b), b.event_id);
    } catch (error) {
      deps.log("hold_delete_failed", { id, message: String(error) });
      return { outcome: "hold_not_deleted", booking: declined };
    }
    return { outcome: "done", booking: declined };
  }

  // Confirm.
  if (!b.guest_email || !b.event_id || !b.starts_at || !b.ends_at) return { outcome: "cannot_confirm", booking: b };
  const nowIso = new Date().toISOString();
  const stale = new Date(Date.now() - CONFIRM_CLAIM_TTL_MS).toISOString();
  const claim = await deps.db
    .prepare(
      `UPDATE bookings SET status = 'confirming', decided_at = ?2
       WHERE id = ?1 AND (status = 'pending' OR (status = 'confirming' AND decided_at < ?3))`,
    )
    .bind(id, nowIso, stale)
    .run();
  if (claim.meta.changes !== 1) return { outcome: "already", booking: await latest() };
  try {
    await confirmEvent(deps.google, deps.rules, calendarOf(b), {
      bookingId: b.id,
      guestName: b.guest_name,
      kindLabel: kindLabel(b.kind),
      reason: b.reason,
      startMs: Date.parse(b.starts_at),
      endMs: Date.parse(b.ends_at),
      eventId: b.event_id,
      guestEmail: b.guest_email,
      kind: b.kind === "in_person" ? "in_person" : "call",
    });
  } catch (error) {
    await deps.db.prepare("UPDATE bookings SET status = 'pending', decided_at = NULL WHERE id = ?1 AND status = 'confirming'").bind(id).run();
    deps.log("confirm_failed", { id, message: error instanceof GoogleError ? error.message : String(error) });
    return { outcome: "google_failed", booking: b };
  }
  const confirmedAt = new Date().toISOString();
  await deps.db.prepare("UPDATE bookings SET status = 'confirmed', decided_at = ?2 WHERE id = ?1").bind(id, confirmedAt).run();
  return { outcome: "done", booking: { ...b, status: "confirmed", decided_at: confirmedAt } };
}

// -- Cancel and reschedule a confirmed meeting (owner API only) ---------------------------------------------

/**
 * What cancelling or moving a confirmed meeting came to. Neither tells the caller or the guest: Google is
 * asked with sendUpdates=none and no email or text goes out, so the owner calls them himself.
 *   done              it was changed now
 *   already           the same change was made before (a repeat); nothing else was done
 *   not_found         no such booking, or an interview request
 *   not_confirmed     only a confirmed meeting can be cancelled or moved; `booking` says what it is
 *   meeting_over      the meeting has already ended
 *   no_google         Google is not connected; nothing was changed
 *   google_failed     Google refused; nothing was changed
 *   event_missing     (move only) the calendar event is gone, so it cannot be moved
 *   bad_time          (move only) the new start is not a time
 *   time_in_past      (move only) the new start is not in the future
 *   time_taken        (move only) another held or confirmed meeting overlaps the new time
 *   changed           (move only) the meeting was changed by someone else at the same moment
 */
export type BookingChange =
  | { outcome: "done" | "already"; booking: Booking }
  | { outcome: "not_found" | "no_google" | "bad_time" }
  | { outcome: "not_confirmed" | "meeting_over" | "google_failed" | "event_missing" | "time_in_past" | "time_taken" | "changed"; booking: Booking };

/** Cancels a confirmed meeting: the calendar event is deleted (silently), then the booking is marked. */
export async function cancelBooking(deps: BookingDeps, id: string, nowMs = Date.now()): Promise<BookingChange> {
  const b = await getBooking(deps.db, id);
  if (!b || b.status === "interview") return { outcome: "not_found" };
  if (b.status === "cancelled") return { outcome: "already", booking: b };
  if (b.status !== "confirmed") return { outcome: "not_confirmed", booking: b };
  if (b.ends_at && Date.parse(b.ends_at) < nowMs) return { outcome: "meeting_over", booking: b };
  if (b.event_id) {
    if (!deps.google) return { outcome: "no_google" };
    try {
      await deleteEvent(deps.google, deps.rules, calendarOf(b), b.event_id);
    } catch (error) {
      deps.log("cancel_failed", { id, message: error instanceof GoogleError ? error.message : String(error) });
      return { outcome: "google_failed", booking: b };
    }
  }
  const decidedAt = new Date(nowMs).toISOString();
  const claim = await deps.db.prepare("UPDATE bookings SET status = 'cancelled', decided_at = ?2 WHERE id = ?1 AND status = 'confirmed'").bind(id, decidedAt).run();
  const latest = (await getBooking(deps.db, id)) ?? b;
  if (claim.meta.changes === 1) return { outcome: "done", booking: latest };
  return latest.status === "cancelled" ? { outcome: "already", booking: latest } : { outcome: "not_confirmed", booking: latest };
}

/**
 * Moves a confirmed meeting to a new start with the same length. The new time is claimed in one UPDATE that
 * also checks for a clash, then the calendar event is moved; if Google refuses, the old time is put back.
 */
export async function rescheduleBooking(deps: BookingDeps, id: string, startsAt: unknown, nowMs = Date.now()): Promise<BookingChange> {
  const b = await getBooking(deps.db, id);
  if (!b || b.status === "interview") return { outcome: "not_found" };
  const startMs = typeof startsAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(startsAt) ? Date.parse(startsAt) : Number.NaN;
  if (Number.isNaN(startMs)) return { outcome: "bad_time" };
  if (b.status !== "confirmed") return { outcome: "not_confirmed", booking: b };
  const oldStart = b.starts_at ? Date.parse(b.starts_at) : Number.NaN;
  const oldEnd = b.ends_at ? Date.parse(b.ends_at) : Number.NaN;
  if (Number.isNaN(oldStart) || Number.isNaN(oldEnd)) return { outcome: "not_confirmed", booking: b };
  // The same request again is answered with what it did, and Google is not asked a second time.
  if (startMs === oldStart) return { outcome: "already", booking: b };
  if (oldEnd < nowMs) return { outcome: "meeting_over", booking: b };
  if (startMs <= nowMs) return { outcome: "time_in_past", booking: b };
  if (!deps.google && b.event_id) return { outcome: "no_google" };

  const newStart = new Date(startMs).toISOString();
  const newEnd = new Date(startMs + (oldEnd - oldStart)).toISOString();
  const claim = await deps.db
    .prepare(
      `UPDATE bookings SET starts_at = ?2, ends_at = ?3, rescheduled_at = ?5
       WHERE id = ?1 AND status = 'confirmed' AND starts_at = ?4
         AND NOT EXISTS (
           SELECT 1 FROM bookings o
           WHERE o.id <> ?1 AND o.status IN ('pending', 'confirming', 'confirmed')
             AND o.starts_at IS NOT NULL AND o.ends_at IS NOT NULL AND o.starts_at < ?3 AND o.ends_at > ?2)`,
    )
    .bind(id, newStart, newEnd, b.starts_at, new Date(nowMs).toISOString())
    .run();
  if (claim.meta.changes !== 1) {
    const latest = (await getBooking(deps.db, id)) ?? b;
    if (latest.status === "confirmed" && latest.starts_at && Date.parse(latest.starts_at) === startMs) return { outcome: "already", booking: latest };
    if (latest.status !== "confirmed" || latest.starts_at !== b.starts_at) return { outcome: "changed", booking: latest };
    return { outcome: "time_taken", booking: latest };
  }
  const moved: Booking = { ...b, starts_at: newStart, ends_at: newEnd };
  if (b.event_id && deps.google) {
    const putBack = (): Promise<unknown> =>
      deps.db.prepare("UPDATE bookings SET starts_at = ?2, ends_at = ?3, rescheduled_at = NULL WHERE id = ?1 AND starts_at = ?4").bind(id, b.starts_at, b.ends_at, newStart).run();
    try {
      if (!(await moveEvent(deps.google, deps.rules, calendarOf(b), b.event_id, startMs, startMs + (oldEnd - oldStart)))) {
        await putBack();
        return { outcome: "event_missing", booking: b };
      }
    } catch (error) {
      await putBack();
      deps.log("reschedule_failed", { id, message: error instanceof GoogleError ? error.message : String(error) });
      return { outcome: "google_failed", booking: b };
    }
  }
  return { outcome: "done", booking: moved };
}

// -- Expiry (run by the cron trigger) -----------------------------------------------------------------------

export interface ExpiryDeps extends BookingDeps {
  sendMail: (email: HoldEmail) => Promise<void>;
  /** This Worker's address (WORKER_URL), for the brand icon and the call page link; the cron job has no request. */
  workerUrl?: string;
  /** The Hub's address (HUB_URL), for "Open in call history". */
  hubUrl?: string;
}

/** The call each hold was made on: the number that was called (for the brand) and its session id. */
async function heldCalls(db: D1Database, holds: Booking[]): Promise<Map<string, { to: string | null; session: string }>> {
  const ids = [...new Set(holds.map((b) => b.call_control_id).filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Map();
  const rows = await db
    .prepare(`SELECT call_control_id, to_number, call_session_id FROM calls WHERE call_control_id IN (${ids.map((_, i) => `?${i + 1}`).join(", ")})`)
    .bind(...ids)
    .all<{ call_control_id: string; to_number: string | null; call_session_id: string }>();
  return new Map(rows.results.map((r) => [r.call_control_id, { to: r.to_number, session: r.call_session_id }] as const));
}

/** WORKER_URL as an origin (https://host), or null when it is empty or not one. */
export function workerOrigin(value: string | null | undefined): string | null {
  try {
    const url = new URL((value ?? "").trim());
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Deletes holds the owner did not decide on in time, and tells him in one short email. */
export async function expireHolds(deps: ExpiryDeps, nowMs = Date.now()): Promise<number> {
  const now = new Date(nowMs).toISOString();
  const due = await deps.db
    .prepare(`SELECT ${COLUMNS} FROM bookings WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at < ?1 LIMIT 20`)
    .bind(now)
    .all<Booking>();
  const expired: Booking[] = [];
  for (const b of due.results) {
    const claim = await deps.db
      .prepare("UPDATE bookings SET status = 'expired', decided_at = ?2 WHERE id = ?1 AND status = 'pending'")
      .bind(b.id, now)
      .run();
    if (claim.meta.changes !== 1) continue;
    try {
      if (b.event_id && deps.google) await deleteEvent(deps.google, deps.rules, calendarOf(b), b.event_id);
    } catch (error) {
      deps.log("hold_expire_delete_failed", { id: b.id, message: String(error) });
    }
    expired.push(b);
  }
  if (expired.length > 0) {
    try {
      const calls = await heldCalls(deps.db, expired).catch(() => new Map<string, { to: string | null; session: string }>());
      const lines = await loadLines(deps.db, deps.log);
      const origin = workerOrigin(deps.workerUrl);
      const holds = [];
      for (const b of expired) {
        const call = b.call_control_id ? calls.get(b.call_control_id) : undefined;
        const historyUrl =
          hubCallUrl(deps.hubUrl, call?.session) ?? (origin && call ? await buildCallLink(origin, deps.linkSecret, "view", call.session, EMAIL_LINK_TTL_SECONDS) : null);
        holds.push({
          kind: b.kind,
          guestName: b.guest_name,
          startsAt: b.starts_at,
          reason: b.reason,
          callerNumber: b.caller_number,
          toNumber: call?.to ?? null,
          line: b.line_id ? lineById(lines, b.line_id) : lineForNumber(lines, call?.to),
          historyUrl,
        });
      }
      await deps.sendMail(composeHoldExpiredEmail(holds, new Date(nowMs), origin));
    } catch (error) {
      deps.log("hold_expire_email_failed", { message: String(error) });
    }
  }
  return expired.length;
}
