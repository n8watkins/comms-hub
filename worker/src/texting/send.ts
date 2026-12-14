// Sending a text: POST /api/texts {to, text} with an Idempotency-Key header (worker/README.md, "Texting").
//
// Only the owner sends, from the app or the Hub, one text at a time. Nothing else in this Worker sends a
// text: the receptionist has no texting tool and no job or schedule sends one.
//
// Guard rails, checked in this order, each with a plain reason:
//   - TEXTING must be "on" (the router answers 404 texting_off before this module is reached);
//   - the messaging profile (TELNYX_MESSAGING_PROFILE_ID) and BUSINESS_NUMBER must be set, else 503;
//   - US and Canada numbers only, with the outgoing-call rules (classifyDestination in outbound.ts):
//     no emergency, premium, Caribbean or international numbers;
//   - at most MAX_SEGMENTS SMS parts (612 plain characters, or 268 with an emoji or other non-GSM letter);
//   - not a number on the block list, and not a number that texted STOP;
//   - at most TEXT_DAILY_CAP texts in any 24 hours and TEXT_HOURLY_PER_NUMBER_CAP to one number in any hour,
//     enforced in the same SQL statement that claims the send, so two sends at once cannot both slip under.
//
// Once only: the client's Idempotency-Key is stored on the row (UNIQUE) with a hash of the request, and the
// same key is passed to Telnyx (`Idempotency-Key`, honored for 24 hours), so a retried send goes out once.
// A retry of a send whose Telnyx answer was lost (timeout, 5xx) asks Telnyx again with the same key: Telnyx
// replays its first answer instead of sending twice.

import { isBlocked } from "../blocklist";
import { classifyDestination, type RefusedReason } from "../outbound";
import type { TextLimits } from "./config";
import { countSegments, MAX_GSM_CHARS, MAX_SEGMENTS, MAX_UCS2_CHARS } from "./segments";
import { cleanBody, isOptedOut, mapTelnyxStatus, newTextId, recordOptOut, toMessage, type TextMessage, type TextRow } from "./store";

export const MESSAGES_URL = "https://api.telnyx.com/v2/messages";
const TIMEOUT_MS = 10_000;
/** A claimed send with no answer for this long is assumed abandoned (the Worker died) and may be retried. */
export const IN_FLIGHT_MS = 60_000;
/** Telnyx keeps an idempotency key for 24 hours; a retry later than this could send twice, so it is refused. */
export const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const KEY = /^[A-Za-z0-9_-]{8,64}$/;

export interface SendDeps {
  db: D1Database;
  fetch: typeof fetch;
  apiKey: string;
  profileId: string;
  businessNumber: string;
  limits: TextLimits;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => Date;
}

export type SendResult =
  | { ok: true; status: 200 | 201; message: TextMessage; replayed: boolean }
  | { ok: false; status: number; code: string; message: string; text?: TextMessage };

const refuse = (status: number, code: string, message: string, text?: TextMessage): SendResult => ({ ok: false, status, code, message, ...(text ? { text } : {}) });

const REFUSED_WORDS: Record<RefusedReason, string> = {
  emergency: "Emergency numbers cannot be texted from the business line. Use your phone's own messaging app.",
  invalid: "That is not a phone number that can be texted. Enter a 10-digit US or Canadian number.",
  international: "Only US and Canadian numbers can be texted from the business line.",
  premium: "Premium and special-rate numbers cannot be texted from the business line.",
  service_code: "Service codes such as 411 cannot be texted.",
  outside_us_ca: "Only US and Canadian numbers can be texted; Caribbean and US territory numbers are international.",
  // Never returned for a text (texts go out from the default line); here so every reason has its words.
  unknown_line: "That line is not one of your lines, so nothing was sent.",
};

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const byKey = (db: D1Database, key: string): Promise<TextRow | null> => db.prepare("SELECT * FROM text_messages WHERE idempotency_key = ?1").bind(key).first<TextRow>();
const byId = (db: D1Database, id: string): Promise<TextRow | null> => db.prepare("SELECT * FROM text_messages WHERE id = ?1").bind(id).first<TextRow>();

export async function sendText(deps: SendDeps, input: { to: unknown; text: unknown; key: string | null }): Promise<SendResult> {
  const now = deps.now?.() ?? new Date();
  if (!input.key || !KEY.test(input.key)) {
    return refuse(400, "bad_idempotency_key", "Send an Idempotency-Key header of 8 to 64 letters, digits, dashes or underscores, new for each text.");
  }
  if (typeof input.to !== "string") return refuse(400, "bad_number", REFUSED_WORDS.invalid);
  const destination = classifyDestination(input.to);
  if (destination.kind === "refused") return refuse(400, "number_not_allowed", REFUSED_WORDS[destination.reason]);
  const to = destination.e164;
  const text = cleanBody(input.text);
  if (text === "") return refuse(400, "empty_text", "Write something to send.");
  const count = countSegments(text);
  if (count.segments > MAX_SEGMENTS) {
    return refuse(
      400,
      "text_too_long",
      `A text can be at most ${MAX_SEGMENTS} parts: ${MAX_GSM_CHARS} plain characters, or ${MAX_UCS2_CHARS} when it has an emoji or other special character. This one is ${count.segments} parts.`,
    );
  }
  const hash = await sha256Hex(`${to}\n${text}`);

  const existing = await byKey(deps.db, input.key);
  if (existing) return resume(deps, existing, hash, now);

  if (await isBlocked(deps.db, to)) return refuse(403, "number_blocked", "This number is on your block list. Take it off the list to text it.");
  if (await isOptedOut(deps.db, to)) return refuse(403, "opted_out", "This number texted STOP, so it cannot be texted until it texts START.");

  const id = newTextId();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
  const claim = await deps.db
    .prepare(
      `INSERT INTO text_messages (id, direction, other_number, business_number, body, status, status_rank, status_at, created_at, idempotency_key, request_hash)
       SELECT ?1, 'outgoing', ?2, ?3, ?4, 'sending', 0, ?5, ?5, ?6, ?7
       WHERE (SELECT COUNT(*) FROM text_messages WHERE direction = 'outgoing' AND created_at > ?8) < ?9
         AND (SELECT COUNT(*) FROM text_messages WHERE direction = 'outgoing' AND other_number = ?2 AND created_at > ?10) < ?11
       ON CONFLICT (idempotency_key) DO NOTHING`,
    )
    .bind(id, to, deps.businessNumber, text, now.toISOString(), input.key, hash, dayAgo, deps.limits.dailyCap, hourAgo, deps.limits.hourlyPerNumberCap)
    .run();
  if (claim.meta.changes !== 1) {
    // Either the same key arrived at the same moment, or a cap is reached.
    const raced = await byKey(deps.db, input.key);
    if (raced) return resume(deps, raced, hash, now);
    const day = await deps.db.prepare("SELECT COUNT(*) AS n FROM text_messages WHERE direction = 'outgoing' AND created_at > ?1").bind(dayAgo).first<number>("n");
    if ((day ?? 0) >= deps.limits.dailyCap) {
      return refuse(429, "daily_cap_reached", `You have sent ${deps.limits.dailyCap} texts in the last 24 hours, the most allowed. Try again later.`);
    }
    return refuse(429, "number_cap_reached", `You have sent ${deps.limits.hourlyPerNumberCap} texts to this number in the last hour, the most allowed. Try again later.`);
  }
  deps.log("text_send", { segments: count.segments });
  return callTelnyx(deps, id, to, text, input.key);
}

/** A send whose key was seen before: the same answer again, or a retry of one whose outcome is unknown. */
async function resume(deps: SendDeps, row: TextRow, hash: string, now: Date): Promise<SendResult> {
  if (row.request_hash !== hash) {
    return refuse(422, "idempotency_key_reused", "This Idempotency-Key was used for a different text. Use a new key for each text.");
  }
  if (row.status !== "sending") return { ok: true, status: 200, message: toMessage(row), replayed: true };
  const age = now.getTime() - Date.parse(row.created_at);
  if (row.error_code === null && age < IN_FLIGHT_MS) {
    return refuse(409, "send_in_progress", "This text is being sent right now. Check the conversation in a moment.");
  }
  if (age > RETRY_WINDOW_MS) {
    await deps.db
      .prepare("UPDATE text_messages SET status = 'failed', status_rank = 3, error_code = 'unconfirmed_send', error_title = ?2 WHERE id = ?1 AND status = 'sending'")
      .bind(row.id, "Telnyx never confirmed this text, and it is too late to retry it safely. It may not have gone out.")
      .run();
    const updated = await byId(deps.db, row.id);
    return { ok: true, status: 200, message: toMessage(updated ?? row), replayed: true };
  }
  if (!row.idempotency_key) return { ok: true, status: 200, message: toMessage(row), replayed: true };
  return callTelnyx(deps, row.id, row.other_number, row.body, row.idempotency_key);
}

interface TelnyxAnswer {
  kind: "accepted" | "refused" | "unknown";
  telnyxId?: string;
  toStatus?: unknown;
  parts?: number | null;
  code?: string;
  title?: string;
}

async function postMessage(deps: SendDeps, to: string, text: string, key: string): Promise<TelnyxAnswer> {
  let response: Response;
  try {
    response = await deps.fetch(MESSAGES_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.apiKey}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ from: deps.businessNumber, to, text, messaging_profile_id: deps.profileId, type: "SMS", use_profile_webhooks: true }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { kind: "unknown", code: "no_answer", title: "Telnyx did not answer." };
  }
  let body: { data?: { id?: unknown; parts?: unknown; to?: Array<{ status?: unknown }> }; errors?: Array<{ code?: unknown; title?: unknown; detail?: unknown }> } = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  if (response.ok) {
    const telnyxId = typeof body.data?.id === "string" && body.data.id !== "" ? body.data.id : null;
    if (!telnyxId) return { kind: "unknown", code: "no_answer", title: "Telnyx answered without a message id." };
    const parts = typeof body.data?.parts === "number" ? body.data.parts : null;
    return { kind: "accepted", telnyxId, toStatus: body.data?.to?.[0]?.status, parts };
  }
  const first = body.errors?.[0];
  const code = typeof first?.code === "string" || typeof first?.code === "number" ? String(first.code) : `http_${response.status}`;
  const title = [first?.title, first?.detail].filter((v): v is string => typeof v === "string" && v !== "").join(": ").slice(0, 300) || `HTTP ${response.status}`;
  // 409 is "a request with this key is still in progress"; 429 and 5xx may or may not have sent.
  if (response.status === 409 || response.status === 429 || response.status >= 500) return { kind: "unknown", code: "no_answer", title };
  return { kind: "refused", code, title };
}

async function callTelnyx(deps: SendDeps, id: string, to: string, text: string, key: string): Promise<SendResult> {
  const answer = await postMessage(deps, to, text, key);
  if (answer.kind === "accepted" && answer.telnyxId) {
    const mapped = mapTelnyxStatus(answer.toStatus) ?? { status: "queued" as const, rank: 1 };
    const tid = answer.telnyxId;
    // A status webhook may have come first and stored the text on a row of its own (webhook.ts): its
    // status is kept when it is further along, and that row is removed so the id stays unique.
    await deps.db.batch([
      deps.db
        .prepare(
          `UPDATE text_messages SET
             status = COALESCE((SELECT o.status FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1 AND o.status_rank > ?4), ?3),
             status_rank = MAX(?4, COALESCE((SELECT o.status_rank FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1), 0)),
             status_at = COALESCE((SELECT o.status_at FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1 AND o.status_rank > ?4), status_at),
             error_code = (SELECT o.error_code FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1 AND o.status_rank > ?4),
             error_title = (SELECT o.error_title FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1 AND o.status_rank > ?4),
             sent_at = (SELECT o.sent_at FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1),
             completed_at = (SELECT o.completed_at FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1),
             parts = COALESCE(?5, (SELECT o.parts FROM text_messages o WHERE o.telnyx_id = ?2 AND o.id <> ?1))
           WHERE id = ?1`,
        )
        .bind(id, tid, mapped.status, mapped.rank, answer.parts ?? null),
      deps.db.prepare("DELETE FROM text_messages WHERE telnyx_id = ?2 AND id <> ?1 AND idempotency_key IS NULL").bind(id, tid),
      deps.db.prepare("UPDATE text_messages SET telnyx_id = ?2 WHERE id = ?1").bind(id, tid),
    ]);
    const row = await byId(deps.db, id);
    if (!row) throw new Error("sent text row vanished");
    return { ok: true, status: 201, message: toMessage(row), replayed: false };
  }
  if (answer.kind === "unknown") {
    await deps.db.prepare("UPDATE text_messages SET error_code = ?2, error_title = ?3 WHERE id = ?1 AND status = 'sending'").bind(id, answer.code ?? "no_answer", answer.title ?? null).run();
    deps.log("text_send_unconfirmed", {});
    const row = await byId(deps.db, id);
    return refuse(
      502,
      "send_unconfirmed",
      "Telnyx did not confirm the text, so it may or may not have gone out. Retry with the same Idempotency-Key: it goes out at most once.",
      row ? toMessage(row) : undefined,
    );
  }
  // Telnyx refused it: nothing went out. 40300 is Telnyx's own STOP block rule for this number.
  const statements = [
    deps.db
      .prepare("UPDATE text_messages SET status = 'failed', status_rank = 3, status_at = ?4, error_code = ?2, error_title = ?3 WHERE id = ?1")
      .bind(id, answer.code ?? "refused", answer.title ?? null, (deps.now?.() ?? new Date()).toISOString()),
  ];
  await deps.db.batch(statements);
  deps.log("text_send_refused", { code: answer.code ?? null });
  const row = await byId(deps.db, id);
  const message = row ? toMessage(row) : undefined;
  if (answer.code === "40300") {
    await recordOptOut(deps.db, to, "STOP", (deps.now?.() ?? new Date()).toISOString());
    return refuse(403, "opted_out", "Telnyx says this number texted STOP, so it cannot be texted until it texts START. Nothing was sent.", message);
  }
  return refuse(502, "telnyx_refused", `Telnyx refused the text, so nothing was sent (${answer.code ?? "error"}: ${answer.title ?? "no reason given"}).`, message);
}
