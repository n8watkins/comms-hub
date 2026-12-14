// GET /api/people/:number/history?cursor=&limit=: everything with one person, newest first, as one feed
// (docs/texting-api.md). Calls are always in it, both directions; texts only while TEXTING is on. Read-only.
//
// Both lists are read `limit + 1` rows past the cursor and merged, so one cursor pages through both: calls
// sort by when they arrived, texts by when they arrived or were sent, ties by id.

import { encodeCursor, type CallKind, type ContactInfo } from "./history";
import type { ApiLine } from "../lines";
import { callLine, defaultApiLine, type LineView } from "./lineview";
import { apiError, json, methodNotAllowed, readJsonObject } from "./http";
import { deletePerson } from "../retention";
import { readPaging } from "./texts";
import { normalizeSummary } from "../summaryfields";
import { clean } from "../summary";
import { conversationInfo, partyNumber, toMessage, type TextMessage, type TextRow } from "../texting/store";

export const DEFAULT_HISTORY_PAGE = 30;
export const MAX_HISTORY_PAGE = 100;

export interface HistoryCall {
  id: string;
  kind: CallKind;
  direction: "incoming" | "outgoing";
  /** How long the call lasted, in seconds, when known. */
  durationSecs: number | null;
  /** The receptionist's one-line summary of the call, or null. */
  summary: string | null;
}

/**
 * One entry of the feed. `line` is the line the call came in on or went out from; a text is on the default line
 * (texting per line is not built yet).
 */
export type HistoryItem = { type: "call"; at: string; line: ApiLine; call: HistoryCall } | { type: "text"; at: string; line: ApiLine; text: TextMessage };

export interface PersonHistory {
  person: { number: string; name: string | null; contact: ContactInfo | null; blocked: boolean; optedOut: boolean | null };
  /** Whether texts are part of this feed (TEXTING on). */
  texting: boolean;
  items: HistoryItem[];
  nextCursor: string | null;
}

interface CallRow {
  call_session_id: string;
  direction: string | null;
  route: string | null;
  received_at: string;
  started_at: string | null;
  duration_secs: number | null;
  rec_row: string | null;
  summary_json: string | null;
  from_number: string | null;
  to_number: string | null;
  line_id: string | null;
}

function kindOf(row: CallRow): CallKind {
  if (row.direction === "outgoing") return "outgoing";
  if (row.route === "blocked" || row.route === "human" || row.route === "assistant") return row.route;
  return row.rec_row !== null ? "voicemail" : "missed";
}

function gistOf(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const gist = clean(normalizeSummary(value as Record<string, unknown>).gist, 300);
    return gist === "" ? null : gist;
  } catch {
    return null;
  }
}

/** The person's contact and block state without reading a texting table. */
async function callerInfo(db: D1Database, number: string): Promise<{ name: string | null; contact: ContactInfo | null; blocked: boolean; optedOut: boolean }> {
  const row = await db
    .prepare(
      `SELECT cc.display_name AS name, cc.organization AS organization, cc.is_personal AS personal,
              EXISTS (SELECT 1 FROM blocked_numbers b WHERE b.number = ?1) AS blocked
       FROM (SELECT 1) LEFT JOIN contacts_cache cc ON cc.phone = ?1`,
    )
    .bind(number)
    .first<{ name: string | null; organization: string | null; personal: number | null; blocked: number }>();
  const name = clean(row?.name, 100);
  const contact = name ? { name, organization: clean(row?.organization, 100) || null, personal: row?.personal === 1 } : null;
  return { name: contact?.name ?? null, contact, blocked: row?.blocked === 1, optedOut: false };
}

interface Entry {
  key: string;
  id: string;
  item: HistoryItem;
}

export async function personHistory(
  db: D1Database,
  number: string,
  opts: { cursor: { receivedAt: string; id: string } | null; limit: number; texts: boolean },
  view: LineView,
): Promise<PersonHistory> {
  const callBinds: unknown[] = [number];
  let callAfter = "";
  if (opts.cursor) {
    callBinds.push(opts.cursor.receivedAt, opts.cursor.id);
    callAfter = "AND (c.received_at < ?2 OR (c.received_at = ?2 AND c.call_session_id < ?3))";
  }
  const calls = db
    .prepare(
      `SELECT c.call_session_id, c.direction, c.route, c.received_at, c.started_at, c.duration_secs, r.call_session_id AS rec_row,
              c.from_number, c.to_number, c.line_id,
              (SELECT i.summary_json FROM insights i WHERE i.call_session_id = c.call_session_id ORDER BY i.received_at DESC LIMIT 1) AS summary_json
       FROM calls c LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id
       WHERE CASE WHEN c.direction = 'outgoing' THEN c.to_number ELSE c.from_number END = ?1 ${callAfter}
       ORDER BY c.received_at DESC, c.call_session_id DESC LIMIT ${opts.limit + 1}`,
    )
    .bind(...callBinds)
    .all<CallRow>();
  const texts = opts.texts
    ? db
        .prepare(
          `SELECT * FROM text_messages WHERE other_number = ?1 ${opts.cursor ? "AND (created_at < ?2 OR (created_at = ?2 AND id < ?3))" : ""}
           ORDER BY created_at DESC, id DESC LIMIT ${opts.limit + 1}`,
        )
        .bind(...callBinds)
        .all<TextRow>()
    : Promise.resolve({ results: [] as TextRow[] });
  // While texting is off the texting tables are never read: migration 0021 may not be applied yet.
  const [callRows, textRows, info] = await Promise.all([calls, texts, opts.texts ? conversationInfo(db, number) : callerInfo(db, number)]);
  const textLine = defaultApiLine(view);

  const entries: Entry[] = [
    ...callRows.results.map((row): Entry => ({
      key: row.received_at,
      id: row.call_session_id,
      item: {
        type: "call",
        at: row.started_at ?? row.received_at,
        line: callLine(view, row),
        call: {
          id: row.call_session_id,
          kind: kindOf(row),
          direction: row.direction === "outgoing" ? "outgoing" : "incoming",
          durationSecs: row.duration_secs,
          summary: gistOf(row.summary_json),
        },
      },
    })),
    ...textRows.results.map((row): Entry => ({ key: row.created_at, id: row.id, item: { type: "text", at: row.created_at, line: textLine, text: toMessage(row) } })),
  ];
  entries.sort((a, b) => (a.key === b.key ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.key < b.key ? 1 : -1));
  const page = entries.slice(0, opts.limit);
  const last = page[page.length - 1];
  return {
    person: { number, name: info.name, contact: info.contact, blocked: info.blocked, optedOut: opts.texts ? info.optedOut : null },
    texting: opts.texts,
    items: page.map((e) => e.item),
    nextCursor: entries.length > opts.limit && last ? encodeCursor(last.key, last.id) : null,
  };
}

/**
 * POST /api/people/:number/delete with `{confirm: "<the same number>"}`: removes everything stored about the
 * number (retention.ts, deletePerson). The confirm field is a second, typed statement of the number, so a
 * mistyped or replayed path alone can never delete. `texts` is whether TEXTING is on.
 */
export async function handlePersonDelete(
  request: Request,
  deps: { db: D1Database; bucket: R2Bucket; log: (event: string, data?: Record<string, unknown>) => void },
  rawNumber: string,
  texts: boolean,
): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const number = partyNumber(decodeURIComponent(rawNumber));
  if (!number) return apiError(400, "bad_number", "That is not a phone number in international form.");
  const body = await readJsonObject(request);
  if (!body || partyNumber(body.confirm) !== number) {
    return apiError(400, "not_confirmed", "Confirm by sending the same number as confirm. Nothing was deleted.");
  }
  const result = await deletePerson(deps, number, { texts });
  if (!result.ok) {
    return json(502, { error: { code: "storage_failed", message: "The recordings could not be deleted right now, so the rest was left as it was. Try again in a minute." }, deletion: result.partial });
  }
  return json(200, { deletion: result.value });
}

/** /api/people/:number/history. `texts` is whether TEXTING is on. */
export async function handlePeople(request: Request, db: D1Database, parts: string[], texts: boolean, view: () => Promise<LineView>): Promise<Response> {
  if (parts.length !== 2 || parts[1] !== "history") return apiError(404, "not_found", "There is nothing here.");
  if (request.method !== "GET") return methodNotAllowed("GET");
  const number = partyNumber(decodeURIComponent(parts[0] ?? ""));
  if (!number) return apiError(400, "bad_number", "That is not a phone number in international form.");
  const paging = readPaging(new URL(request.url), DEFAULT_HISTORY_PAGE, MAX_HISTORY_PAGE);
  if (!paging.ok) return paging.response;
  return json(200, await personHistory(db, number, { cursor: paging.cursor, limit: paging.limit, texts }, await view()));
}
