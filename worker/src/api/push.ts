// The Android app's notification routes (worker/README.md, "Phone notifications"):
// - PUT /api/push/token {"token"}: this phone's Firebase Cloud Messaging id, stored on its device row
//   (migration 0017). Only a device session may register, and only for itself.
// - DELETE /api/push/token: stop notifying this phone (the row stays, so calling keeps working).
// - GET /api/counts: the unread counts for the app's tab badges. Read-only.
//
// The id is never returned or logged. The same id registered by another device row (the app was signed
// in again) is moved to this one, so a phone never gets the same notification twice.

import type { Caller } from "./auth";
import { FILTER_SQL } from "./history";
import { apiError, API_SECURITY_HEADERS, json, methodNotAllowed, readJsonObject } from "./http";
import { unreadTexts } from "../texting/store";

/** FCM registration tokens and Firebase Installation IDs are URL-safe text; registration tokens can be long. */
const PUSH_TOKEN = /^[A-Za-z0-9:_.-]{20,4096}$/;

export function isPushToken(value: unknown): value is string {
  return typeof value === "string" && PUSH_TOKEN.test(value);
}

export async function handlePushToken(request: Request, db: D1Database, caller: Caller, parts: string[]): Promise<Response> {
  if (parts.length !== 1 || parts[0] !== "token") return apiError(404, "not_found", "There is nothing here.");
  if (caller.kind !== "device") return apiError(403, "device_required", "Only the phone app can register for notifications.");
  const id = caller.device.id;
  if (request.method === "DELETE") {
    await db.prepare("UPDATE device_tokens SET push_token = NULL, push_token_at = NULL WHERE id = ?1").bind(id).run();
    return new Response(null, { status: 204, headers: API_SECURITY_HEADERS });
  }
  if (request.method !== "PUT") return methodNotAllowed("PUT, DELETE");
  const body = await readJsonObject(request);
  if (!isPushToken(body?.token)) return apiError(400, "bad_token", "Send a JSON object with the phone's notification token.");
  const token = body.token;
  await db.batch([
    db.prepare("UPDATE device_tokens SET push_token = NULL, push_token_at = NULL WHERE push_token = ?1 AND id <> ?2").bind(token, id),
    db.prepare("UPDATE device_tokens SET push_token = ?2, push_token_at = ?3 WHERE id = ?1").bind(id, token, new Date().toISOString()),
  ]);
  return new Response(null, { status: 204, headers: API_SECURITY_HEADERS });
}

export interface Counts {
  /** Receptionist conversations and voicemails in Messages the owner has not opened. */
  messages: number;
  /** Meeting holds waiting for his Confirm or Decline. */
  meetings: number;
  /** Incoming texts he has not opened; always 0 while TEXTING is off. */
  texts: number;
}

export async function readCounts(db: D1Database, texting = false): Promise<Counts> {
  const [messages, meetings] = await db.batch<{ n: number }>([
    db.prepare(
      `SELECT COUNT(*) AS n FROM calls c LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id
       WHERE ${FILTER_SQL.messages} AND c.seen_at IS NULL AND c.answered_by IS NULL`,
    ),
    // The same holds as "Waiting for your OK" in GET /api/bookings?upcoming=1.
    db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status IN ('pending', 'confirming')"),
  ]);
  // The texting table is read only while texting is on (migration 0021 may not be applied before that).
  const texts = texting ? await unreadTexts(db) : 0;
  return { messages: messages?.results[0]?.n ?? 0, meetings: meetings?.results[0]?.n ?? 0, texts };
}

export async function handleCounts(request: Request, db: D1Database, parts: string[], texting = false): Promise<Response> {
  if (parts.length > 0) return apiError(404, "not_found", "There is nothing here.");
  if (request.method !== "GET") return methodNotAllowed("GET");
  return json(200, { counts: await readCounts(db, texting) });
}
