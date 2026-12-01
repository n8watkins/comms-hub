// Pending bookings: storage, the owner's Confirm and Decline pages, expiry, and the "Proposed time" box
// for the summary email.
//
// A booking is a tentative hold on the owner's calendar made by the assistant (see tools.ts). The owner
// decides from the summary email. Each link shows a page on GET and only a POST acts, so a mail scanner
// that opens links changes nothing. Every transition is a single atomic UPDATE, so a double tap, a
// second device or a repeated delivery acts once, and every repeat says plainly what already happened.

import { box, escapeHtml, formatLocalTime } from "../emailkit";
import { EMAIL_LINK_TTL_SECONDS, buildGoogleLink } from "../links";
import { formatPhone } from "../phone";
import { confirmEvent, deleteEvent } from "./calendar";
import type { GoogleClient } from "./client";
import { GoogleError } from "./client";
import type { MeetingRules } from "./config";
import { page, postForm, simplePage } from "./pages";

export type BookingStatus = "pending" | "confirming" | "confirmed" | "declined" | "expired" | "interview";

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
  created_at: string;
  expires_at: string | null;
  decided_at: string | null;
}

const COLUMNS =
  "id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, created_at, expires_at, decided_at";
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
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    )
    .bind(b.id, b.status, b.kind, b.starts_at, b.ends_at, b.caller_number, b.call_control_id, b.guest_name, b.guest_email, b.email_is_new, b.reason, b.event_id ?? null, b.created_at, b.expires_at)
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
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, created_at, expires_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13
       WHERE (SELECT COUNT(*) FROM bookings WHERE status IN ('pending', 'confirming')) < ?14
         AND (?6 IS NULL OR (SELECT COUNT(*) FROM bookings WHERE status IN ('pending', 'confirming') AND caller_number = ?6) < ?15)`,
    )
    .bind(b.id, b.status, b.kind, b.starts_at, b.ends_at, b.caller_number, b.call_control_id, b.guest_name, b.guest_email, b.email_is_new, b.reason, b.created_at, b.expires_at, limits.total, limits.perNumber)
    .run();
  return result.meta.changes === 1;
}

export async function setEventId(db: D1Database, id: string, eventId: string): Promise<void> {
  await db.prepare("UPDATE bookings SET event_id = ?2 WHERE id = ?1").bind(id, eventId).run();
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

const kindLabel = (kind: string): string => (kind === "in_person" ? "In person" : kind === "interview" ? "Interview" : "Call");

// -- The "Proposed time" box in the summary email ---------------------------------------------------------

export interface ProposedBox {
  /** A row for the HTML email (already escaped). */
  html: string;
  /** The same in plain text. */
  text: string;
  /** Links for the buttons: Confirm and Decline. */
  links: Array<{ label: string; href: string; tone: "primary" | "danger" }>;
}

/** The box for the pending (or interview) booking of this call, or null. */
export async function proposedBox(
  b: Booking,
  origin: string,
  secret: string,
  ownerFirstName: string,
): Promise<ProposedBox | null> {
  if (b.status === "interview") {
    const text = `${b.guest_name} asked about an interview: ${b.reason}. No time was offered or held. ${ownerFirstName} coordinates interviews himself.`;
    return { html: box("Interview request", escapeHtml(text), "missing"), text: `INTERVIEW REQUEST\n${text}`, links: [] };
  }
  if (b.status !== "pending") return null;
  const confirm = await buildGoogleLink(origin, secret, "confirm", b.id, EMAIL_LINK_TTL_SECONDS);
  const decline = await buildGoogleLink(origin, secret, "decline", b.id, EMAIL_LINK_TTL_SECONDS);
  const line = `${kindLabel(b.kind)} with ${b.guest_name}, ${when(b)}`;
  const guest = b.guest_email ? `Invitation goes to ${b.guest_email}${b.email_is_new ? " (new address given on the call)" : " (from your contacts)"}.` : "No email address yet.";
  const expiry = b.expires_at ? `The hold is released ${formatLocalTime(b.expires_at)} unless you decide.` : "";
  const inner = [`<strong>${escapeHtml(line)}</strong>`, escapeHtml(`Reason: ${b.reason}`), escapeHtml(guest), escapeHtml(expiry)].filter((s) => s !== "").join("<br>");
  const text = ["PROPOSED TIME", line, `Reason: ${b.reason}`, guest, expiry, confirm ? `Confirm: ${confirm}` : "", decline ? `Decline: ${decline}` : ""].filter((s) => s !== "").join("\n");
  return {
    html: box("Proposed time", inner, "next"),
    text,
    links: [
      ...(confirm ? [{ label: "Confirm", href: confirm, tone: "primary" as const }] : []),
      ...(decline ? [{ label: "Decline", href: decline, tone: "danger" as const }] : []),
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

function summaryBlock(b: Booking): string {
  const lines = [
    `<p class="strong">${escapeHtml(kindLabel(b.kind))} with ${escapeHtml(b.guest_name)}</p>`,
    `<p>${escapeHtml(when(b))}</p>`,
    `<p>${escapeHtml(`Reason: ${b.reason}`)}</p>`,
    b.caller_number ? `<p>${escapeHtml(`Calling from ${formatPhone(b.caller_number)}`)}</p>` : "",
    b.guest_email ? `<p>${escapeHtml(`Invitation goes to ${b.guest_email}`)}</p>` : "",
  ];
  return lines.join("");
}

function alreadyPage(b: Booking, asked: "confirm" | "decline"): Response | null {
  const what = `${kindLabel(b.kind)} with ${b.guest_name}, ${when(b)}`;
  switch (b.status) {
    case "confirmed":
      return simplePage(200, asked === "confirm" ? "Already confirmed" : "Already confirmed, not removed", `${what} is confirmed and the invitation was sent. ${asked === "decline" ? "Nothing was changed. Delete the event in your calendar if you want it gone." : "Nothing more was done."}`);
    case "declined":
      return simplePage(200, "Already declined", `${what} was declined and the hold was removed. Nothing was changed.`);
    case "expired":
      return simplePage(200, "Hold expired", `${what} was not decided in time, so the hold was removed. Nothing was changed.`);
    case "confirming":
      return simplePage(200, "Being confirmed", `${what} is being confirmed right now. Check your calendar in a minute.`);
    default:
      return null;
  }
}

/** GET shows the proposal; POST acts. `action` is "confirm" or "decline". */
export async function handleBookingLink(request: Request, deps: BookingDeps, action: "confirm" | "decline", id: string): Promise<Response> {
  const b = await getBooking(deps.db, id);
  if (!b || b.status === "interview") return simplePage(404, "Not found", "This proposal does not exist. Nothing was changed.");
  const path = new URL(request.url).pathname;
  if (request.method === "GET") {
    const done = alreadyPage(b, action);
    if (done) return done;
    const verb = action === "confirm" ? "Confirm" : "Decline";
    const detail =
      action === "confirm"
        ? `The hold becomes a real event, the guest is invited by Google${b.kind === "call" ? " and a Google Meet link is added" : ""}.`
        : "The hold is deleted from your calendar. The caller is not told.";
    return page(200, `${verb} meeting`, `<h1>${verb} this time?</h1>${summaryBlock(b)}<p>${escapeHtml(detail)}</p>${postForm(path, verb, action === "decline")}`);
  }
  if (!deps.google) return simplePage(503, "Google is not connected", "Nothing was changed. Connect Google first (see the README).");

  if (action === "decline") {
    const claim = await deps.db
      .prepare("UPDATE bookings SET status = 'declined', decided_at = ?2 WHERE id = ?1 AND status = 'pending'")
      .bind(id, new Date().toISOString())
      .run();
    if (claim.meta.changes !== 1) return alreadyPage((await getBooking(deps.db, id)) ?? b, "decline") ?? simplePage(200, "Nothing to do", "Nothing was changed.");
    try {
      if (b.event_id) await deleteEvent(deps.google, deps.rules, b.event_id);
    } catch (error) {
      deps.log("hold_delete_failed", { id, message: String(error) });
      return simplePage(200, "Declined, but the hold is still on your calendar", `${b.guest_name} is declined, but Google did not let the hold be deleted. Delete the event called "HOLD: ${b.guest_name}" yourself.`);
    }
    return simplePage(200, "Declined", `${kindLabel(b.kind)} with ${b.guest_name}, ${when(b)} is declined. The hold was deleted from your calendar. The caller was not told.`);
  }

  // Confirm.
  if (!b.guest_email || !b.event_id || !b.starts_at || !b.ends_at) {
    return simplePage(409, "Cannot confirm", "This hold has no email address or calendar event, so no invitation can be sent. Nothing was changed.");
  }
  const nowIso = new Date().toISOString();
  const stale = new Date(Date.now() - CONFIRM_CLAIM_TTL_MS).toISOString();
  const claim = await deps.db
    .prepare(
      `UPDATE bookings SET status = 'confirming', decided_at = ?2
       WHERE id = ?1 AND (status = 'pending' OR (status = 'confirming' AND decided_at < ?3))`,
    )
    .bind(id, nowIso, stale)
    .run();
  if (claim.meta.changes !== 1) return alreadyPage((await getBooking(deps.db, id)) ?? b, "confirm") ?? simplePage(200, "Nothing to do", "Nothing was changed.");
  try {
    await confirmEvent(deps.google, deps.rules, {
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
    return simplePage(502, "Not confirmed", "Google did not accept the confirmation, so the booking is still a hold and no invitation was sent. Try the link again in a minute.");
  }
  await deps.db.prepare("UPDATE bookings SET status = 'confirmed', decided_at = ?2 WHERE id = ?1").bind(id, new Date().toISOString()).run();
  return simplePage(
    200,
    "Confirmed",
    `${kindLabel(b.kind)} with ${b.guest_name}, ${when(b)} is confirmed. Google sent the invitation${b.kind === "call" ? " with a Meet link" : ""}.`,
  );
}

// -- Expiry (run by the cron trigger) -----------------------------------------------------------------------

export interface ExpiryDeps extends BookingDeps {
  sendMail: (email: { subject: string; text: string }) => Promise<void>;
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
      if (b.event_id && deps.google) await deleteEvent(deps.google, deps.rules, b.event_id);
    } catch (error) {
      deps.log("hold_expire_delete_failed", { id: b.id, message: String(error) });
    }
    expired.push(b);
  }
  if (expired.length > 0) {
    const lines = expired.map((b) => `- ${kindLabel(b.kind)} with ${b.guest_name}, ${when(b)} (${b.reason})`);
    const subject = expired.length === 1 ? `Hold expired: ${expired[0]?.guest_name ?? "caller"}` : `${expired.length} holds expired`;
    try {
      await deps.sendMail({
        subject,
        text: `You did not confirm or decline ${expired.length === 1 ? "this proposed time" : "these proposed times"} in time, so ${expired.length === 1 ? "the hold was" : "the holds were"} removed from your calendar:\n\n${lines.join("\n")}\n\nNobody was told. Reach out to them if you still want to meet.`,
      });
    } catch (error) {
      deps.log("hold_expire_email_failed", { message: String(error) });
    }
  }
  return expired.length;
}
