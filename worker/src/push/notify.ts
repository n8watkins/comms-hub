// Phone notifications for the owner (the Android app), sent where the owner's emails are sent:
// - a receptionist call where the caller spoke, when its summary arrives (index.ts, after handleInsight);
// - each meeting hold of that call still waiting for the owner, at the same moment (the summary email is
//   where the hold's Confirm and Decline live today);
// - a saved voicemail of two seconds or more (events.ts, beside emailVoicemail).
// They go out whatever CALL_EMAILS says: the daily list replaces emails, not the phone.
//
// Each event is claimed in D1 first (push_sends, migration 0017), like the emails, so a redelivered
// webhook notifies once. A send that reached no phone because FCM failed releases the claim, so a
// redelivery may try again; a claim older than CLAIM_TTL_MS is assumed abandoned.
//
// The payload carries a type and ids only, never a name, a number or words from the call: the app fetches
// what it shows over its authenticated API. Nothing is sent, and nothing is claimed, without the
// FCM_SERVICE_ACCOUNT secret.

import { FILTER_SQL } from "../api/history";
import { MIN_VOICEMAIL_SECONDS } from "../voicemail";
import { accessToken, parseServiceAccount, sendFcm, type SendOutcome, type ServiceAccount } from "./fcm";

export type PushType = "message" | "voicemail" | "meeting_hold" | "text";

/** `text`: an incoming text message (texting/webhook.ts), sent only while TEXTING is on. */
/**
 * `lineId`: the call's line (lines.ts), sent as `line_id` only while the account has more than one line, so the
 * app can show which line before it fetches the call. With one line the payload is as it was before lines.
 */
export type PushEvent =
  | { type: "message"; callId: string; lineId?: string | null }
  | { type: "voicemail"; callId: string; lineId?: string | null }
  | { type: "meeting_hold"; bookingId: string; callId: string | null; lineId?: string | null }
  | { type: "text"; textId: string };

/** A claim older than this is assumed abandoned (the Worker died mid-send) and may be retaken. */
export const CLAIM_TTL_MS = 2 * 60 * 1000;
/** Sent rows older than this are deleted when a new event is claimed; a webhook is never redelivered that late. */
export const KEEP_SENT_MS = 30 * 24 * 60 * 60 * 1000;
/** How long FCM keeps a notification for a phone that is off. */
export const PUSH_TTL_SECS = 24 * 60 * 60;

/** The data keys the app reads. `hub_event` sets these messages apart from Telnyx's call pushes (`message`, `metadata`). */
export const KEY_EVENT = "hub_event";
export const KEY_CALL = "call_id";
export const KEY_BOOKING = "booking_id";
export const KEY_TEXT = "text_id";
export const KEY_LINE = "line_id";

export function eventKey(event: PushEvent): string {
  if (event.type === "text") return `text:${event.textId}`;
  return event.type === "meeting_hold" ? `hold:${event.bookingId}` : `${event.type}:${event.callId}`;
}

/** The FCM data map: the type and ids, nothing else. */
export function pushData(event: PushEvent): Record<string, string> {
  const data: Record<string, string> = { [KEY_EVENT]: event.type };
  if (event.type === "text") {
    data[KEY_TEXT] = event.textId;
    return data;
  }
  if (event.callId) data[KEY_CALL] = event.callId;
  if (event.type === "meeting_hold") data[KEY_BOOKING] = event.bookingId;
  if (event.lineId) data[KEY_LINE] = event.lineId;
  return data;
}

/**
 * The line to name in a call's push: its line id while the account has more than one line, else null (the payload
 * stays as it was before lines). Never throws: a failed read leaves the line out.
 */
async function pushLine(db: D1Database, callId: string): Promise<string | null> {
  try {
    const row = await db
      .prepare("SELECT c.line_id AS line_id, (SELECT COUNT(*) FROM lines) AS lines FROM calls c WHERE c.call_session_id = ?1")
      .bind(callId)
      .first<{ line_id: string | null; lines: number }>();
    if (!row || row.lines < 2) return null;
    return row.line_id ?? (await db.prepare("SELECT id FROM lines WHERE is_default = 1").first<string>("id"));
  } catch {
    return null;
  }
}

/** A new incoming text (texting/webhook.ts). */
export async function notifyText(deps: PushDeps, textId: string): Promise<void> {
  await notifyOwner(deps, { type: "text", textId });
}

export interface PushDeps {
  db: D1Database;
  /** FCM_SERVICE_ACCOUNT as set (may be missing). */
  serviceAccount: string | undefined;
  fetch: typeof fetch;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => Date;
}

export type NotifyOutcome = "no_config" | "duplicate" | "no_devices" | "sent" | "failed";

async function claim(db: D1Database, key: string, now: Date): Promise<boolean> {
  const stale = new Date(now.getTime() - CLAIM_TTL_MS).toISOString();
  const result = await db
    .prepare(
      `INSERT INTO push_sends (event_key, claimed_at) VALUES (?1, ?2)
       ON CONFLICT (event_key) DO UPDATE SET claimed_at = excluded.claimed_at
       WHERE push_sends.sent_at IS NULL AND push_sends.claimed_at < ?3`,
    )
    .bind(key, now.toISOString(), stale)
    .run();
  return result.meta.changes === 1;
}

/** Sends one event to every phone that registered for notifications. Never throws. */
export async function notifyOwner(deps: PushDeps, event: PushEvent): Promise<NotifyOutcome> {
  const account = parseServiceAccount(deps.serviceAccount);
  if (!account) return "no_config";
  const now = deps.now?.() ?? new Date();
  const key = eventKey(event);
  let claimed = false;
  try {
    claimed = await claim(deps.db, key, now);
    if (!claimed) return "duplicate";
    await deps.db.prepare("DELETE FROM push_sends WHERE sent_at IS NOT NULL AND sent_at < ?1").bind(new Date(now.getTime() - KEEP_SENT_MS).toISOString()).run();
    const { results } = await deps.db
      .prepare("SELECT id, push_token FROM device_tokens WHERE push_token IS NOT NULL AND push_token <> ''")
      .all<{ id: string; push_token: string }>();
    // One access token for all phones: minted here once, then read from the cache by each send.
    if (results.length > 0) await accessToken(account, deps.fetch, now.getTime());
    const outcomes = await Promise.all(results.map((device) => sendOne(deps, account, device, event, now)));
    if (outcomes.length > 0 && outcomes.every((o) => o === "failed")) {
      await deps.db.prepare("DELETE FROM push_sends WHERE event_key = ?1 AND sent_at IS NULL").bind(key).run();
      deps.log("push_failed", { type: event.type, devices: outcomes.length });
      return "failed";
    }
    await deps.db.prepare("UPDATE push_sends SET sent_at = ?2 WHERE event_key = ?1").bind(key, new Date().toISOString()).run();
    const sent = outcomes.filter((o) => o === "sent").length;
    deps.log("push_sent", { type: event.type, devices: sent, removed: outcomes.filter((o) => o === "unregistered").length });
    return sent > 0 ? "sent" : "no_devices";
  } catch (error) {
    // The message only: it never holds the key or a token.
    deps.log("push_failed", { type: event.type, message: error instanceof Error ? error.message : "unknown" });
    if (claimed) await deps.db.prepare("DELETE FROM push_sends WHERE event_key = ?1 AND sent_at IS NULL").bind(key).run().catch(() => undefined);
    return "failed";
  }
}

async function sendOne(deps: PushDeps, account: ServiceAccount, device: { id: string; push_token: string }, event: PushEvent, now: Date): Promise<SendOutcome> {
  let outcome: SendOutcome;
  try {
    outcome = await sendFcm(account, { token: device.push_token, data: pushData(event), ttlSecs: PUSH_TTL_SECS }, deps.fetch, now.getTime());
  } catch (error) {
    deps.log("push_send_error", { device: device.id, message: error instanceof Error ? error.message : "unknown" });
    return "failed";
  }
  if (outcome === "unregistered") {
    // Only this id: the phone may have registered a new one in the meantime.
    await deps.db.prepare("UPDATE device_tokens SET push_token = NULL, push_token_at = NULL WHERE id = ?1 AND push_token = ?2").bind(device.id, device.push_token).run();
    deps.log("push_token_removed", { device: device.id });
  }
  return outcome;
}

/**
 * After a receptionist call's summary arrived: a "message" when the caller spoke and the owner has not
 * opened the call yet, then one "meeting_hold" per hold of that call still waiting for him.
 */
export async function notifyAfterInsight(deps: PushDeps, conversationId: string): Promise<void> {
  if (!parseServiceAccount(deps.serviceAccount)) return;
  try {
    const row = await deps.db
      .prepare(
        `SELECT c.call_session_id AS id, c.call_control_id AS control_id,
                (${FILTER_SQL.messages} AND c.seen_at IS NULL AND c.answered_by IS NULL) AS is_message
         FROM insights i
         JOIN calls c ON c.call_session_id = i.call_session_id
         LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id
         WHERE i.conversation_id = ?1`,
      )
      .bind(conversationId)
      .first<{ id: string; control_id: string | null; is_message: number }>();
    if (!row) return;
    const lineId = await pushLine(deps.db, row.id);
    if (row.is_message === 1) await notifyOwner(deps, { type: "message", callId: row.id, lineId });
    if (!row.control_id) return;
    const { results } = await deps.db
      .prepare("SELECT id FROM bookings WHERE call_control_id = ?1 AND status IN ('pending', 'confirming') ORDER BY created_at")
      .bind(row.control_id)
      .all<{ id: string }>();
    for (const booking of results) await notifyOwner(deps, { type: "meeting_hold", bookingId: booking.id, callId: row.id, lineId });
  } catch (error) {
    deps.log("push_failed", { type: "insight", message: error instanceof Error ? error.message : "unknown" });
  }
}

/** A saved voicemail: the same length rule as the voicemail email (two seconds or more, or unknown). */
export async function notifyVoicemail(deps: PushDeps, callId: string, recordingSecs: number | null): Promise<void> {
  if (recordingSecs !== null && recordingSecs < MIN_VOICEMAIL_SECONDS) return;
  if (!parseServiceAccount(deps.serviceAccount)) return;
  await notifyOwner(deps, { type: "voicemail", callId, lineId: await pushLine(deps.db, callId) });
}
