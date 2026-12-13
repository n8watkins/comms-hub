// The Telnyx messaging webhook, POST /telnyx/messaging (worker/README.md, "Texting (built, switched off)").
//
// index.ts checks the Ed25519 signature first, exactly as for the call webhooks, then hands the body here
// only when TEXTING is "on"; while it is off the route answers 200 and stores nothing.
//
// Events (developers.telnyx.com/docs/messaging/messages/receiving-webhooks):
//   message.received   an incoming text. Stored once: Telnyx's message id is UNIQUE, so a redelivered
//                      webhook (Telnyx may send one twice) changes nothing. A STOP-type keyword records an
//                      opt-out for the number, START clears it, in the same transaction as the text.
//                      The owner's phone gets a push (type `text`, ids only), unless the number is blocked.
//   message.sent       Telnyx handed an outgoing text to the carrier.
//   message.finalized  the carrier's last word: delivered, failed or unconfirmed, with Telnyx's error code.
// Events may arrive out of order, so a status only replaces one of a lower rank, or of the same rank and an
// older `occurred_at`. A status for an outgoing text this Worker does not know (sent from the portal, or
// whose send answer was lost) is stored as an outgoing text when it was sent from the business number.
//
// Answers: 200 with a word for every event it understood or chose to ignore, 400 for a payload that is not
// a Telnyx event, 5xx (from index.ts) when D1 failed, so Telnyx tries again.

import { cleanBody, keywordOf, mapTelnyxStatus, newTextId, partyNumber } from "./store";

export interface WebhookDeps {
  db: D1Database;
  /** BUSINESS_NUMBER, or null when it is not set (then every number on the messaging profile counts). */
  businessNumber: string | null;
  /** Sends the owner's push for a new incoming text (push/notify.ts). Never throws. */
  notify: (textId: string) => Promise<unknown>;
  /** Runs work after the answer (waitUntil in the Worker). */
  background: (work: Promise<unknown>) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => Date;
}

export type WebhookOutcome = "stored" | "duplicate" | "not_ours" | "status_updated" | "status_stale" | "stored_outgoing" | "unknown_message" | "ignored" | "unrecognized";

type Json = Record<string, unknown>;

const obj = (value: unknown): Json | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null);
const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const iso = (value: unknown): string | null => {
  const text = str(value);
  return text && !Number.isNaN(Date.parse(text)) ? new Date(Date.parse(text)).toISOString() : null;
};

/** A MIME type as Telnyx reports it, or null for anything odd. */
const mediaType = (value: unknown): string | null => {
  const text = str(value)?.toLowerCase().split(";")[0]?.trim() ?? "";
  return /^[a-z]+\/[a-z0-9.+-]{1,60}$/.test(text) ? text : null;
};

export interface ParsedEvent {
  type: string;
  eventId: string;
  occurredAt: string | null;
  payload: Json;
}

export function parseMessagingEvent(body: unknown): ParsedEvent | null {
  const data = obj(obj(body)?.data);
  const payload = obj(data?.payload);
  const type = str(data?.event_type);
  const eventId = str(data?.id);
  if (!data || !payload || !type || !eventId) return null;
  return { type, eventId, occurredAt: iso(data.occurred_at), payload };
}

const toNumbers = (payload: Json): Array<{ number: string | null; status: unknown }> =>
  (Array.isArray(payload.to) ? payload.to : []).map((t) => {
    const entry = obj(t);
    return { number: partyNumber(entry?.phone_number), status: entry?.status };
  });

export async function handleMessagingEvent(deps: WebhookDeps, event: ParsedEvent): Promise<WebhookOutcome> {
  if (event.type === "message.received") return storeIncoming(deps, event);
  if (event.type.startsWith("message.") && str(event.payload.direction) === "outbound") return updateStatus(deps, event);
  return "ignored";
}

async function storeIncoming(deps: WebhookDeps, event: ParsedEvent): Promise<WebhookOutcome> {
  const p = event.payload;
  const telnyxId = str(p.id);
  const from = partyNumber(obj(p.from)?.phone_number);
  if (!telnyxId || !from) return "unrecognized";
  const to = toNumbers(p).map((t) => t.number);
  if (deps.businessNumber && !to.includes(deps.businessNumber)) return "not_ours";

  const now = (deps.now?.() ?? new Date()).toISOString();
  const createdAt = iso(p.received_at) ?? event.occurredAt ?? now;
  const body = cleanBody(p.text);
  const media = (Array.isArray(p.media) ? p.media : []).slice(0, 50);
  const types = [...new Set(media.map((m) => mediaType(obj(m)?.content_type)).filter((t): t is string => t !== null))].slice(0, 10);
  const parts = typeof p.parts === "number" && Number.isInteger(p.parts) && p.parts > 0 && p.parts < 100 ? p.parts : null;
  const blocked = (await deps.db.prepare("SELECT 1 AS hit FROM blocked_numbers WHERE number = ?1").bind(from).first()) !== null;
  const keyword = keywordOf(body, p.autoresponse_type);
  const id = newTextId();

  const statements = [
    deps.db
      .prepare(
        `INSERT INTO text_messages (id, telnyx_id, direction, other_number, business_number, body, media_count, media_types, parts,
                                    status, status_rank, status_at, created_at, read_at)
         VALUES (?1, ?2, 'incoming', ?3, ?4, ?5, ?6, ?7, ?8, 'received', 0, ?9, ?9, ?10)
         ON CONFLICT (telnyx_id) DO NOTHING`,
      )
      // A text from a blocked number is kept for the record but never counts as unread.
      .bind(id, telnyxId, from, deps.businessNumber ?? to[0] ?? null, body, media.length, types.join(",") || null, parts, createdAt, blocked ? now : null),
  ];
  // The keyword takes effect only when this delivery stored the text (changes() is the INSERT's), in the
  // same transaction, so a redelivered old STOP can never undo a later START.
  if (keyword?.kind === "stop") {
    statements.push(
      deps.db
        .prepare("INSERT INTO text_opt_outs (number, keyword, opted_out_at) SELECT ?1, ?2, ?3 WHERE changes() = 1 ON CONFLICT (number) DO UPDATE SET keyword = excluded.keyword, opted_out_at = excluded.opted_out_at")
        .bind(from, keyword.keyword, createdAt),
    );
  } else if (keyword?.kind === "start") {
    statements.push(deps.db.prepare("DELETE FROM text_opt_outs WHERE number = ?1 AND changes() = 1").bind(from));
  }
  const [inserted] = await deps.db.batch(statements);
  if (inserted?.meta.changes !== 1) return "duplicate";
  if (keyword) deps.log("text_keyword", { kind: keyword.kind });
  if (!blocked) deps.background(deps.notify(id));
  return "stored";
}

async function updateStatus(deps: WebhookDeps, event: ParsedEvent): Promise<WebhookOutcome> {
  const p = event.payload;
  const telnyxId = str(p.id);
  if (!telnyxId) return "unrecognized";
  const recipient = toNumbers(p)[0];
  const mapped = mapTelnyxStatus(recipient?.status);
  if (!mapped) return "ignored";
  const error = obj(Array.isArray(p.errors) ? p.errors[0] : null);
  const errorCode = error ? (str(error.code) ?? (typeof error.code === "number" ? String(error.code) : null)) : null;
  const errorTitle = error ? (str(error.detail) ?? str(error.title))?.slice(0, 300) ?? null : null;
  const parts = typeof p.parts === "number" && Number.isInteger(p.parts) && p.parts > 0 && p.parts < 100 ? p.parts : null;
  const at = event.occurredAt ?? (deps.now?.() ?? new Date()).toISOString();
  const sentAt = iso(p.sent_at);
  const completedAt = iso(p.completed_at);

  const result = await deps.db
    .prepare(
      `UPDATE text_messages SET status = ?2, status_rank = ?3, status_at = ?4,
              error_code = CASE WHEN ?2 = 'failed' OR ?2 = 'unconfirmed' THEN COALESCE(?5, error_code) ELSE NULL END,
              error_title = CASE WHEN ?2 = 'failed' OR ?2 = 'unconfirmed' THEN COALESCE(?6, error_title) ELSE NULL END,
              parts = COALESCE(?7, parts), sent_at = COALESCE(?8, sent_at), completed_at = COALESCE(?9, completed_at)
       WHERE telnyx_id = ?1 AND direction = 'outgoing'
         AND (status_rank < ?3 OR (status_rank = ?3 AND (status_at IS NULL OR status_at <= ?4)))`,
    )
    .bind(telnyxId, mapped.status, mapped.rank, at, errorCode, errorTitle, parts, sentAt, completedAt)
    .run();
  if (result.meta.changes === 1) return "status_updated";
  if ((await deps.db.prepare("SELECT 1 AS hit FROM text_messages WHERE telnyx_id = ?1").bind(telnyxId).first()) !== null) return "status_stale";

  // A text this Worker did not send (the portal, or a send whose answer was lost): kept when it came from
  // the business number, so the conversation shows everything that went out.
  const from = partyNumber(obj(p.from)?.phone_number);
  const to = recipient?.number ?? null;
  if (!to || !from || (deps.businessNumber !== null && from !== deps.businessNumber)) return "unknown_message";
  const media = Array.isArray(p.media) ? p.media.length : 0;
  const createdAt = iso(p.received_at) ?? at;
  await deps.db
    .prepare(
      `INSERT INTO text_messages (id, telnyx_id, direction, other_number, business_number, body, media_count, parts, status, status_rank,
                                  status_at, error_code, error_title, created_at, sent_at, completed_at)
       VALUES (?1, ?2, 'outgoing', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
       ON CONFLICT (telnyx_id) DO NOTHING`,
    )
    .bind(
      newTextId(),
      telnyxId,
      to,
      from,
      cleanBody(p.text),
      media,
      parts,
      mapped.status,
      mapped.rank,
      at,
      mapped.status === "failed" || mapped.status === "unconfirmed" ? errorCode : null,
      mapped.status === "failed" || mapped.status === "unconfirmed" ? errorTitle : null,
      createdAt,
      sentAt,
      completedAt,
    )
    .run();
  return "stored_outgoing";
}
