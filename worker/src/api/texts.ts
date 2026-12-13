// The texting routes of the owner API (docs/texting-api.md). The router sends /api/texts/** here only while
// TEXTING is "on"; while it is off every one of them answers 404 texting_off.
//
// - POST /api/texts {to, text} with an Idempotency-Key header: send one text (texting/send.ts).
// - GET  /api/texts/:id: one text (a push carries only the id).
// - GET  /api/texts/conversations?cursor=&limit=: one row per other party, newest first.
// - GET  /api/texts/conversations/:number?cursor=&limit=: that conversation's texts, newest first.
// - POST /api/texts/conversations/:number/read: marks its incoming texts read.

import { businessNumber } from "./native";
import { decodeCursor, encodeCursor } from "./history";
import { apiError, API_SECURITY_HEADERS, json, methodNotAllowed, readJsonObject } from "./http";
import { messagingProfileId, readTextLimits, type TextingEnv } from "../texting/config";
import { sendText } from "../texting/send";
import { conversationInfo, isTextId, listConversations, listMessages, markRead, partyNumber, toMessage, type TextRow } from "../texting/store";

export const DEFAULT_TEXT_PAGE = 30;
export const MAX_TEXT_PAGE = 100;

export type TextsEnv = Pick<Env, "DB" | "TELNYX_API_KEY"> & TextingEnv;

export interface TextsDeps {
  fetch: typeof fetch;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => Date;
}

const notFound = (): Response => apiError(404, "not_found", "There is nothing here.");

export const textingOff = (): Response => apiError(404, "texting_off", "Texting is switched off.");

type Paging = { ok: true; cursor: { receivedAt: string; id: string } | null; limit: number } | { ok: false; response: Response };

export function readPaging(url: URL, fallback: number, max: number): Paging {
  const rawCursor = url.searchParams.get("cursor");
  const cursor = decodeCursor(rawCursor);
  if (rawCursor !== null && !cursor) return { ok: false, response: apiError(400, "bad_cursor", "The cursor is not valid.") };
  const limitText = url.searchParams.get("limit");
  const limit = limitText === null ? fallback : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > max) return { ok: false, response: apiError(400, "bad_limit", `The limit must be a whole number from 1 to ${max}.`) };
  return { ok: true, cursor, limit };
}

export async function handleTexts(request: Request, env: TextsEnv, deps: TextsDeps, parts: string[]): Promise<Response> {
  const url = new URL(request.url);
  if (parts.length === 0) {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return send(request, env, deps);
  }
  // GET /api/texts/:id: one text, for a push that carries only its id.
  if (parts.length === 1 && isTextId(parts[0] ?? "")) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const row = await env.DB.prepare("SELECT * FROM text_messages WHERE id = ?1").bind(parts[0]).first<TextRow>();
    return row ? json(200, { text: toMessage(row) }) : notFound();
  }
  if (parts[0] !== "conversations") return notFound();
  if (parts.length === 1) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const paging = readPaging(url, DEFAULT_TEXT_PAGE, MAX_TEXT_PAGE);
    if (!paging.ok) return paging.response;
    const page = await listConversations(env.DB, paging);
    return json(200, { conversations: page.conversations, nextCursor: page.more && page.last ? encodeCursor(page.last.receivedAt, page.last.id) : null });
  }
  const number = partyNumber(decodeURIComponent(parts[1] ?? ""));
  if (!number) return apiError(400, "bad_number", "That is not a phone number in international form.");
  if (parts.length === 2) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const paging = readPaging(url, DEFAULT_TEXT_PAGE, MAX_TEXT_PAGE);
    if (!paging.ok) return paging.response;
    const [info, page] = await Promise.all([conversationInfo(env.DB, number), listMessages(env.DB, number, paging)]);
    const last = page.rows[page.rows.length - 1];
    return json(200, {
      conversation: { number, ...info },
      messages: page.rows.map(toMessage),
      nextCursor: page.more && last ? encodeCursor(last.created_at, last.id) : null,
    });
  }
  if (parts.length === 3 && parts[2] === "read") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    await markRead(env.DB, number, (deps.now?.() ?? new Date()).toISOString());
    return new Response(null, { status: 204, headers: API_SECURITY_HEADERS });
  }
  return notFound();
}

async function send(request: Request, env: TextsEnv, deps: TextsDeps): Promise<Response> {
  const profileId = messagingProfileId(env);
  const from = businessNumber(env);
  const apiKey = (env.TELNYX_API_KEY ?? "").trim();
  if (!profileId || !from || apiKey === "") {
    return apiError(503, "texting_not_set_up", "Texting is not set up yet: the messaging profile or the business number is missing. Nothing was sent.");
  }
  const body = await readJsonObject(request);
  if (!body) return apiError(400, "bad_body", "Send a JSON object with the number to text (to) and the words (text).");
  const result = await sendText(
    { db: env.DB, fetch: deps.fetch, apiKey, profileId, businessNumber: from, limits: readTextLimits(env), log: deps.log, now: deps.now },
    { to: body.to, text: body.text, key: request.headers.get("idempotency-key") },
  );
  if (result.ok) return json(result.status, { text: result.message, replayed: result.replayed });
  return json(result.status, { error: { code: result.code, message: result.message }, ...(result.text ? { text: result.text } : {}) });
}
