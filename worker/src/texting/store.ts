// Texts in D1 (migration 0021): the rows, the opt-out list, and the shapes the API sends.
//
// Every text field from a texter is sent as plain JSON text; clients must show it as text, never as HTML.

import { normalizeNumber } from "../api/blocks";
import type { ContactInfo } from "../api/history";
import { clean } from "../summary";

export type TextDirection = "incoming" | "outgoing";
export type TextStatus = "received" | "sending" | "queued" | "sent" | "delivered" | "failed" | "unconfirmed";

/** What the API shows in the text's place when a picture message came without words. */
export const PICTURE_TEXT = "Picture message";
/** The longest body stored, in characters: far above any real text, a guard against an odd payload. */
export const MAX_BODY_CHARS = 5000;

export interface TextRow {
  id: string;
  telnyx_id: string | null;
  direction: TextDirection;
  other_number: string;
  business_number: string | null;
  body: string;
  media_count: number;
  media_types: string | null;
  parts: number | null;
  status: TextStatus;
  status_rank: number;
  status_at: string | null;
  error_code: string | null;
  error_title: string | null;
  created_at: string;
  sent_at: string | null;
  completed_at: string | null;
  read_at: string | null;
  idempotency_key: string | null;
  request_hash: string | null;
}

/** One text as the clients get it. */
export interface TextMessage {
  id: string;
  direction: TextDirection;
  /** The other party's number, E.164 (or a short code's digits). */
  number: string;
  /** The words, or "Picture message" when pictures came without words. */
  text: string;
  /** Pictures that came with it (never stored, only counted), or null. */
  media: { count: number; types: string[] } | null;
  status: TextStatus;
  /** Why an outgoing text failed: Telnyx's error code and title, or null. */
  error: { code: string; message: string } | null;
  /** When it arrived, or when the owner sent it (UTC ISO-8601). */
  at: string;
  /** When Telnyx handed it to the carrier (outgoing), or null. */
  sentAt: string | null;
  /** When the carrier confirmed it (outgoing, status delivered), or null. */
  deliveredAt: string | null;
  /** SMS parts Telnyx billed, when known. */
  parts: number | null;
  /** False only for an incoming text the owner has not opened. */
  read: boolean;
}

export function toMessage(row: TextRow): TextMessage {
  const types = (row.media_types ?? "").split(",").filter((t) => t !== "");
  const words = cleanBody(row.body);
  return {
    id: row.id,
    direction: row.direction,
    number: row.other_number,
    text: words !== "" ? words : row.media_count > 0 ? PICTURE_TEXT : "",
    media: row.media_count > 0 ? { count: row.media_count, types } : null,
    status: row.status,
    error: row.error_code ? { code: row.error_code, message: row.error_title ?? "The text was not delivered." } : null,
    at: row.created_at,
    sentAt: row.sent_at,
    deliveredAt: row.status === "delivered" ? row.completed_at : null,
    parts: row.parts,
    read: row.direction === "outgoing" || row.read_at !== null,
  };
}

/**
 * A text's words as stored and shown: line breaks kept (they are part of a text), every other control
 * character dropped, trimmed, at most MAX_BODY_CHARS. Links stay: a text is the texter's own words, and
 * clients show it as plain text.
 */
export function cleanBody(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .trim();
  return text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS) : text;
}

/** The other party's number as stored: E.164, or a short code's 3 to 8 digits. */
export function partyNumber(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e164 = normalizeNumber(raw);
  if (e164) return e164;
  const digits = raw.trim();
  return /^\d{3,8}$/.test(digits) ? digits : null;
}

export const newTextId = (): string => `t_${crypto.randomUUID().replace(/-/g, "")}`;
export const isTextId = (value: string): boolean => /^t_[0-9a-f]{32}$/.test(value);

// -- Opt-outs ---------------------------------------------------------------------------------------

/** Telnyx's default opt-out keywords (developers.telnyx.com, "Advanced opt-in/out"). */
export const OPT_OUT_KEYWORDS = ["STOP", "STOPALL", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPT OUT", "OPTOUT", "OPT-OUT"];
/** Telnyx's default opt-in keywords. */
export const OPT_IN_KEYWORDS = ["START", "UNSTOP"];

/**
 * Whether an incoming text is an opt-out or opt-in keyword: the whole text, any case, spaces collapsed and
 * trailing punctuation ignored ("Stop." counts; "please stop calling" does not). Telnyx's own
 * `autoresponse_type` on the webhook, when present, counts too.
 */
export function keywordOf(text: string, autoresponseType: unknown): { kind: "stop" | "start"; keyword: string } | null {
  const word = text.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "").toUpperCase();
  if (OPT_OUT_KEYWORDS.includes(word)) return { kind: "stop", keyword: word };
  if (OPT_IN_KEYWORDS.includes(word)) return { kind: "start", keyword: word };
  const auto = typeof autoresponseType === "string" ? autoresponseType.trim().toUpperCase() : "";
  if (auto === "STOP") return { kind: "stop", keyword: word.slice(0, 20) || "STOP" };
  if (auto === "START") return { kind: "start", keyword: word.slice(0, 20) || "START" };
  return null;
}

export async function recordOptOut(db: D1Database, number: string, keyword: string, at: string): Promise<void> {
  await db
    .prepare("INSERT INTO text_opt_outs (number, keyword, opted_out_at) VALUES (?1, ?2, ?3) ON CONFLICT (number) DO UPDATE SET keyword = excluded.keyword, opted_out_at = excluded.opted_out_at")
    .bind(number, keyword, at)
    .run();
}

export async function clearOptOut(db: D1Database, number: string): Promise<void> {
  await db.prepare("DELETE FROM text_opt_outs WHERE number = ?1").bind(number).run();
}

export async function isOptedOut(db: D1Database, number: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 AS hit FROM text_opt_outs WHERE number = ?1").bind(number).first()) !== null;
}

// -- Statuses ---------------------------------------------------------------------------------------

/** Telnyx's per-recipient status as this Worker stores it, with its rank (higher is later in a text's life). */
export function mapTelnyxStatus(raw: unknown): { status: TextStatus; rank: number } | null {
  switch (typeof raw === "string" ? raw : "") {
    case "queued":
    case "sending":
      return { status: "queued", rank: 1 };
    case "sent":
      return { status: "sent", rank: 2 };
    case "delivered":
    case "read":
      return { status: "delivered", rank: 3 };
    case "sending_failed":
    case "delivery_failed":
    case "expired":
      return { status: "failed", rank: 3 };
    case "delivery_unconfirmed":
      return { status: "unconfirmed", rank: 3 };
    default:
      return null;
  }
}

// -- Reading ----------------------------------------------------------------------------------------

export interface Conversation {
  number: string;
  /** The Google contact's name when the number is one, else null (clients show the formatted number). */
  name: string | null;
  contact: ContactInfo | null;
  lastMessage: TextMessage;
  unread: number;
  optedOut: boolean;
  blocked: boolean;
}

interface ConversationRow extends TextRow {
  unread: number;
  contact_name: string | null;
  contact_organization: string | null;
  contact_personal: number | null;
  opted_out: number;
  blocked: number;
}

const orNull = (value: string): string | null => (value === "" ? null : value);

function contactOf(row: { contact_name: string | null; contact_organization: string | null; contact_personal: number | null }): ContactInfo | null {
  const name = orNull(clean(row.contact_name, 100));
  return name ? { name, organization: orNull(clean(row.contact_organization, 100)), personal: row.contact_personal === 1 } : null;
}

export interface Cursor {
  receivedAt: string;
  id: string;
}

/** One row per other party, newest conversation first, with its last text and its unread count. */
export async function listConversations(db: D1Database, opts: { cursor: Cursor | null; limit: number }): Promise<{ conversations: Conversation[]; last: Cursor | null; more: boolean }> {
  const binds: unknown[] = [];
  let after = "";
  if (opts.cursor) {
    binds.push(opts.cursor.receivedAt, opts.cursor.id);
    after = "AND (x.created_at < ?1 OR (x.created_at = ?1 AND x.id < ?2))";
  }
  const { results } = await db
    .prepare(
      `SELECT x.*, cc.display_name AS contact_name, cc.organization AS contact_organization, cc.is_personal AS contact_personal,
              EXISTS (SELECT 1 FROM text_opt_outs o WHERE o.number = x.other_number) AS opted_out,
              EXISTS (SELECT 1 FROM blocked_numbers b WHERE b.number = x.other_number) AS blocked
       FROM (SELECT m.*,
                    ROW_NUMBER() OVER (PARTITION BY m.other_number ORDER BY m.created_at DESC, m.id DESC) AS rn,
                    SUM(CASE WHEN m.direction = 'incoming' AND m.read_at IS NULL THEN 1 ELSE 0 END) OVER (PARTITION BY m.other_number) AS unread
             FROM text_messages m) x
       LEFT JOIN contacts_cache cc ON cc.phone = x.other_number
       WHERE x.rn = 1 ${after}
       ORDER BY x.created_at DESC, x.id DESC
       LIMIT ${opts.limit + 1}`,
    )
    .bind(...binds)
    .all<ConversationRow>();
  const page = results.slice(0, opts.limit);
  const lastRow = page[page.length - 1];
  return {
    conversations: page.map((row) => {
      const contact = contactOf(row);
      return {
        number: row.other_number,
        name: contact?.name ?? null,
        contact,
        lastMessage: toMessage(row),
        unread: row.unread,
        optedOut: row.opted_out === 1,
        blocked: row.blocked === 1,
      };
    }),
    last: lastRow ? { receivedAt: lastRow.created_at, id: lastRow.id } : null,
    more: results.length > opts.limit,
  };
}

/** One conversation's texts, newest first. */
export async function listMessages(db: D1Database, number: string, opts: { cursor: Cursor | null; limit: number }): Promise<{ rows: TextRow[]; more: boolean }> {
  const binds: unknown[] = [number];
  let after = "";
  if (opts.cursor) {
    binds.push(opts.cursor.receivedAt, opts.cursor.id);
    after = "AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))";
  }
  const { results } = await db
    .prepare(`SELECT * FROM text_messages WHERE other_number = ?1 ${after} ORDER BY created_at DESC, id DESC LIMIT ${opts.limit + 1}`)
    .bind(...binds)
    .all<TextRow>();
  return { rows: results.slice(0, opts.limit), more: results.length > opts.limit };
}

export async function conversationInfo(db: D1Database, number: string): Promise<{ name: string | null; contact: ContactInfo | null; optedOut: boolean; blocked: boolean; unread: number }> {
  const row = await db
    .prepare(
      `SELECT cc.display_name AS contact_name, cc.organization AS contact_organization, cc.is_personal AS contact_personal,
              EXISTS (SELECT 1 FROM text_opt_outs o WHERE o.number = ?1) AS opted_out,
              EXISTS (SELECT 1 FROM blocked_numbers b WHERE b.number = ?1) AS blocked,
              (SELECT COUNT(*) FROM text_messages m WHERE m.other_number = ?1 AND m.direction = 'incoming' AND m.read_at IS NULL) AS unread
       FROM (SELECT 1) LEFT JOIN contacts_cache cc ON cc.phone = ?1`,
    )
    .bind(number)
    .first<{ contact_name: string | null; contact_organization: string | null; contact_personal: number | null; opted_out: number; blocked: number; unread: number }>();
  const contact = row ? contactOf(row) : null;
  return { name: contact?.name ?? null, contact, optedOut: row?.opted_out === 1, blocked: row?.blocked === 1, unread: row?.unread ?? 0 };
}

/** Marks every incoming text from `number` read. Returns how many changed. */
export async function markRead(db: D1Database, number: string, at: string): Promise<number> {
  const result = await db.prepare("UPDATE text_messages SET read_at = ?2 WHERE other_number = ?1 AND direction = 'incoming' AND read_at IS NULL").bind(number, at).run();
  return result.meta.changes;
}

/** Incoming texts the owner has not opened (GET /api/counts, `texts`). */
export async function unreadTexts(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM text_messages WHERE direction = 'incoming' AND read_at IS NULL").first<number>("n")) ?? 0;
}
