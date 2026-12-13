// One search across the owner's calls for the Android app: GET /api/search?q=&limit=&cursor=.
//
// It looks in the caller's name and organization (the Google contact, the name the caller gave, the caller
// id name), the caller's number (digits in any format), the receptionist's summary, the conversation lines
// and the voicemail's words. The answer is one row per call, newest first, with where the first match was
// and a short snippet with the matched range as offsets (never HTML). Read-only; email addresses never
// leave: no email column is read, and an address spoken in a conversation is hidden in the snippet.
//
// How: LIKE with escaped wildcards, bounded by the query length, the row limit and a two character
// minimum. SQLite's LIKE is case-insensitive for ASCII letters only, so "cafe" does not find "Café".
// FTS5 is not used on purpose: it needs a migration, triggers and a backfill, and the nightly backup
// (backup.ts) dumps every table in sqlite_master, so an FTS table and its shadow tables would be dumped
// as rows that cannot be restored. Revisit when the call history is in the tens of thousands of calls or
// the conversation lines in the hundreds of thousands (a search then takes noticeably over 100 ms).

import { decodeCursor, encodeCursor } from "./history";
import { apiError, json, methodNotAllowed } from "./http";
import type { ApiLine } from "../lines";
import { callLine, defaultApiLine, type LineView } from "./lineview";
import { normalizeSummary, type SummaryFields } from "../summaryfields";
import { formatPhone } from "../phone";
import { clean } from "../summary";

export const MIN_QUERY = 2;
export const MAX_QUERY = 100;
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;
/** The fewest digits that search the numbers: "55" would match nearly every number. */
export const MIN_NUMBER_DIGITS = 3;

/** `text`: a text message (only while TEXTING is on); its `id` is the text's and `number` the conversation's. */
export type SearchKind = "receptionist" | "voicemail" | "answered" | "missed" | "outgoing" | "blocked" | "text";
export type SearchWhere = "name" | "number" | "summary" | "conversation" | "voicemail" | "text";

export interface SearchHit {
  id: string;
  /** Text hits only: the other party's number, which opens the conversation (GET /api/texts/conversations/:number). */
  number?: string;
  /** The contact's name, else the name the caller gave, else the caller id name, else the formatted number. */
  who: string;
  /** When the call started (UTC ISO-8601). */
  when: string;
  kind: SearchKind;
  matched: SearchWhere;
  /** The text around the first match; `start` and `end` are character offsets into `text` (end exclusive). */
  snippet: { text: string; start: number; end: number };
  /** The line of the call (lines.ts); a text is on the default line. Set on every hit the API answers with. */
  line?: ApiLine;
}

export interface SearchPage {
  results: SearchHit[];
  nextCursor: string | null;
}

export type ParsedQuery = { ok: true; text: string } | { ok: false; code: "query_too_short" | "query_too_long" | "bad_query" };

/** Trims and collapses spaces; refuses control characters and anything outside 2 to 100 characters. */
export function parseQuery(raw: string | null): ParsedQuery {
  // eslint-disable-next-line no-control-regex
  if (raw !== null && /[\u0000-\u0008\u000b-\u001f\u007f]/.test(raw)) return { ok: false, code: "bad_query" };
  const text = (raw ?? "").replace(/\s+/g, " ").trim();
  if ([...text].length < MIN_QUERY) return { ok: false, code: "query_too_short" };
  if ([...text].length > MAX_QUERY) return { ok: false, code: "query_too_long" };
  return { ok: true, text };
}

/** `%text%` for LIKE ... ESCAPE '\': the characters that mean something to LIKE are matched as themselves. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The digits of a query that looks like a phone number (digits and + - ( ) . spaces only), else "". */
export function numberDigits(text: string): string {
  if (!/^[\d+\-().\s]+$/.test(text)) return "";
  const digits = text.replace(/\D/g, "");
  return digits.length >= MIN_NUMBER_DIGITS ? digits : "";
}

/** Lowercases A-Z only, as LIKE does, so offsets stay the same length as the text. */
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

const EMAIL = /[^\s@<>()[\],;:"']+@[^\s@<>()[\],;:"']+\.[^\s@<>()[\],;:"']+/g;

/** Flat text for a snippet: one line, links and email addresses hidden. */
export function flat(value: string | null | undefined): string {
  return clean(value ?? "", 4000).replace(EMAIL, "[email hidden]");
}

const BEFORE = 40;
const AFTER = 70;

/** The first match of `needle` in `text` with some words around it, or null. Both are already flat. */
export function snippetAround(text: string, needle: string): SearchHit["snippet"] | null {
  const at = asciiLower(text).indexOf(asciiLower(needle));
  if (at < 0) return null;
  let from = Math.max(0, at - BEFORE);
  let to = Math.min(text.length, at + needle.length + AFTER);
  // Start and end on a word edge when we cut, so a snippet does not begin in the middle of a word.
  if (from > 0) {
    const space = text.indexOf(" ", from);
    if (space >= 0 && space < at) from = space + 1;
  }
  if (to < text.length) {
    const space = text.lastIndexOf(" ", to);
    if (space > at + needle.length) to = space;
  }
  const head = from > 0 ? "..." : "";
  const tail = to < text.length ? "..." : "";
  const body = text.slice(from, to);
  const start = head.length + (at - from);
  return { text: `${head}${body}${tail}`, start, end: start + needle.length };
}

/** The formatted number with the typed digits marked, or the whole number when they cannot be placed. */
function numberSnippet(number: string, digits: string): SearchHit["snippet"] {
  const shown = formatPhone(number);
  const positions: number[] = [];
  for (let i = 0; i < shown.length; i += 1) if (/\d/.test(shown[i] ?? "")) positions.push(i);
  const index = positions.map((p) => shown[p]).join("").indexOf(digits);
  const first = positions[index];
  const last = positions[index + digits.length - 1];
  if (index < 0 || first === undefined || last === undefined) return { text: shown, start: 0, end: 0 };
  return { text: shown, start: first, end: last + 1 };
}

interface Row {
  call_session_id: string;
  other_number: string | null;
  direction: string | null;
  caller_name: string | null;
  received_at: string;
  started_at: string | null;
  route: string | null;
  voicemail_transcript: string | null;
  voicemail_transcript_status: string | null;
  summary_json: string | null;
  rec_row: string | null;
  contact_name: string | null;
  contact_organization: string | null;
  from_number: string | null;
  to_number: string | null;
  line_id: string | null;
}

/** The latest summary of the call as text, one line per field the search reads; "" when there is none. */
const SUMMARY_TEXT = `CASE WHEN json_valid(s.summary_json) THEN
  COALESCE(json_extract(s.summary_json, '$.caller_name'), '') || char(10) ||
  COALESCE(json_extract(s.summary_json, '$.organization'), json_extract(s.summary_json, '$.company'), '') || char(10) ||
  COALESCE(json_extract(s.summary_json, '$.hiring_company'), '') || char(10) ||
  COALESCE(json_extract(s.summary_json, '$.role'), '') || char(10) ||
  COALESCE(json_extract(s.summary_json, '$.gist'), json_extract(s.summary_json, '$.reason'), '') || char(10) ||
  COALESCE(json_extract(s.summary_json, '$.wants'), '') || char(10) ||
  COALESCE(json_extract(s.summary_json, '$.suggested_next_step'), '')
ELSE '' END`;

const BASE = `
SELECT c.call_session_id, CASE WHEN c.direction = 'outgoing' THEN c.to_number ELSE c.from_number END AS other_number,
       c.direction, c.caller_name, c.received_at, c.started_at, c.route,
       c.voicemail_transcript, c.voicemail_transcript_status, s.summary_json, r.call_session_id AS rec_row,
       cc.display_name AS contact_name, cc.organization AS contact_organization, c.from_number, c.to_number, c.line_id
FROM calls c
LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id
LEFT JOIN contacts_cache cc ON cc.phone = CASE WHEN c.direction = 'outgoing' THEN c.to_number ELSE c.from_number END
LEFT JOIN insights s ON s.conversation_id = (SELECT i.conversation_id FROM insights i WHERE i.call_session_id = c.call_session_id ORDER BY i.received_at DESC LIMIT 1)`;

function parseSummary(raw: string | null): SummaryFields | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? normalizeSummary(value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function kindOf(row: Row): SearchKind {
  if (row.direction === "outgoing") return "outgoing";
  if (row.route === "assistant") return "receptionist";
  if (row.route === "human") return "answered";
  if (row.route === "blocked") return "blocked";
  return row.rec_row !== null ? "voicemail" : "missed";
}

interface ConversationLine {
  call_session_id: string;
  content: string;
}

/**
 * One row a search found, with the position it sorts by (newest first by `key`, then `id`); `hit` is null
 * when the row matched in SQL but no snippet could be cut. Another source (the texts) returns the same shape
 * so both merge into one page under one cursor.
 */
export interface SearchEntry {
  key: string;
  id: string;
  hit: SearchHit | null;
}

export type SearchOptions = { query: string; cursor: { receivedAt: string; id: string } | null; limit: number };
/** Another source of hits: at most `limit + 1` entries after the cursor, newest first. */
export type ExtraSearch = (db: D1Database, opts: SearchOptions) => Promise<SearchEntry[]>;

/** Looks up `text` and answers one page. The cursor is the one /api/calls uses (decodeCursor). */
export async function searchCalls(db: D1Database, opts: SearchOptions, view: LineView, extra?: ExtraSearch): Promise<SearchPage> {
  const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(opts.limit)));
  const entries = await callEntries(db, { ...opts, limit }, view);
  if (extra) entries.push(...(await extra(db, { ...opts, limit })));
  entries.sort((a, b) => (a.key === b.key ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.key < b.key ? 1 : -1));
  const page = entries.slice(0, limit);
  const last = page[page.length - 1];
  const fallback = defaultApiLine(view);
  return {
    results: page.flatMap((e): SearchHit[] => (e.hit ? [{ ...e.hit, line: e.hit.line ?? fallback }] : [])),
    nextCursor: entries.length > limit && last ? encodeCursor(last.key, last.id) : null,
  };
}

async function callEntries(db: D1Database, opts: SearchOptions, view: LineView): Promise<SearchEntry[]> {
  const limit = opts.limit;
  const query = opts.query;
  const pattern = likePattern(query);
  const digits = numberDigits(query);
  const binds: unknown[] = [pattern];
  const any = [
    "cc.display_name LIKE ?1 ESCAPE '\\'",
    "cc.organization LIKE ?1 ESCAPE '\\'",
    "c.caller_name LIKE ?1 ESCAPE '\\'",
    `(${SUMMARY_TEXT}) LIKE ?1 ESCAPE '\\'`,
    "(c.voicemail_transcript_status = 'ready' AND c.voicemail_transcript LIKE ?1 ESCAPE '\\')",
    `EXISTS (SELECT 1 FROM transcript_messages tm WHERE tm.call_session_id = c.call_session_id
             AND tm.role IN ('user', 'assistant') AND tm.content LIKE ?1 ESCAPE '\\')`,
  ];
  if (digits) {
    binds.push(`%${digits}%`);
    any.push(`replace(CASE WHEN c.direction = 'outgoing' THEN c.to_number ELSE c.from_number END, '+', '') LIKE ?${binds.length}`);
  }
  const where = [`(${any.join(" OR ")})`];
  if (opts.cursor) {
    binds.push(opts.cursor.receivedAt, opts.cursor.id);
    where.push(`(c.received_at < ?${binds.length - 1} OR (c.received_at = ?${binds.length - 1} AND c.call_session_id < ?${binds.length}))`);
  }
  const { results } = await db
    .prepare(`${BASE} WHERE ${where.join(" AND ")} ORDER BY c.received_at DESC, c.call_session_id DESC LIMIT ${limit + 1}`)
    .bind(...binds)
    .all<Row>();
  // Every row fetched, the one past the page too: the merge decides where the page ends.
  const page = results;

  // The first conversation line that holds the text, per call of the page.
  const lines = new Map<string, string>();
  if (page.length > 0) {
    const marks = page.map((_, i) => `?${i + 2}`).join(", ");
    const found = await db
      .prepare(
        `SELECT call_session_id, content FROM transcript_messages
         WHERE content LIKE ?1 ESCAPE '\\' AND role IN ('user', 'assistant') AND call_session_id IN (${marks})
         ORDER BY call_session_id, seq`,
      )
      .bind(pattern, ...page.map((row) => row.call_session_id))
      .all<ConversationLine>();
    for (const line of found.results) if (!lines.has(line.call_session_id)) lines.set(line.call_session_id, line.content);
  }

  return page.map((row) => {
    const hit = toHit(row, query, digits, lines.get(row.call_session_id) ?? null);
    return { key: row.received_at, id: row.call_session_id, hit: hit ? { ...hit, line: callLine(view, row) } : null };
  });
}

function toHit(row: Row, query: string, digits: string, line: string | null): SearchHit | null {
  const summary = parseSummary(row.summary_json);
  const contact = flat(row.contact_name);
  const contactOrg = flat(row.contact_organization);
  const callerId = flat(row.caller_name);
  const givenName = flat(summary?.callerName);
  const who = contact || givenName || callerId || formatPhone(row.other_number) || "Unknown caller";
  const base = { id: row.call_session_id, who, when: row.started_at ?? row.received_at, kind: kindOf(row) };

  // The first source that holds the text wins, in the order the owner thinks of them.
  const names = [contact, contactOrg, givenName, flat(summary?.organization), callerId];
  for (const name of names) {
    const snippet = name ? snippetAround(name, query) : null;
    if (snippet) return { ...base, matched: "name", snippet };
  }
  if (digits && row.other_number && row.other_number.replace(/\D/g, "").includes(digits)) {
    return { ...base, matched: "number", snippet: numberSnippet(row.other_number, digits) };
  }
  const summaryFields = [summary?.gist, summary?.wants, summary?.nextStep, summary?.role, summary?.hiringCompany];
  for (const field of summaryFields) {
    const snippet = field ? snippetAround(flat(field), query) : null;
    if (snippet) return { ...base, matched: "summary", snippet };
  }
  const spoken = line ? snippetAround(flat(line), query) : null;
  if (spoken) return { ...base, matched: "conversation", snippet: spoken };
  const voicemail = row.voicemail_transcript_status === "ready" ? snippetAround(flat(row.voicemail_transcript), query) : null;
  if (voicemail) return { ...base, matched: "voicemail", snippet: voicemail };
  return null;
}

/** GET /api/search?q=&limit=&cursor=. The router has already authenticated the request. */
export async function handleSearch(request: Request, db: D1Database, view: () => Promise<LineView>, extra?: ExtraSearch): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const url = new URL(request.url);
  const parsed = parseQuery(url.searchParams.get("q"));
  if (!parsed.ok) {
    const messages = {
      query_too_short: `Type at least ${MIN_QUERY} characters to search.`,
      query_too_long: `Search for at most ${MAX_QUERY} characters.`,
      bad_query: "The search text has a character that cannot be searched.",
    };
    return apiError(400, parsed.code, messages[parsed.code]);
  }
  const rawCursor = url.searchParams.get("cursor");
  const cursor = decodeCursor(rawCursor);
  if (rawCursor !== null && !cursor) return apiError(400, "bad_cursor", "The cursor is not valid.");
  const limitText = url.searchParams.get("limit");
  const limit = limitText === null ? DEFAULT_SEARCH_LIMIT : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SEARCH_LIMIT) {
    return apiError(400, "bad_limit", `The limit must be a whole number from 1 to ${MAX_SEARCH_LIMIT}.`);
  }
  return json(200, await searchCalls(db, { query: parsed.text, cursor, limit }, await view(), extra));
}
