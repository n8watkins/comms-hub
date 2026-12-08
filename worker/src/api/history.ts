// Read-only queries over the call history for the owner API: the list and one call in full.
//
// The tables are written by the call flow (calls.ts, insights.ts, recordings.ts); this module only reads
// them, so it never changes what the emails and the call page show. Every text field from a caller or a
// model goes through the same cleaning as the emails (summaryfields.ts) and is sent as plain JSON text;
// clients must show it as text, never as HTML.

import { getTranscript } from "../calls";
import { formatPhone } from "../phone";
import { clean } from "../summary";
import {
  FLAG_LABELS,
  TYPE_LABELS,
  factRows,
  givenCallback,
  givenEmail,
  isBlockFirst,
  nextStepFor,
  normalizeSummary,
  type CallerType,
  type EndedBy,
  type Flag,
  type SummaryFields,
} from "../summaryfields";

export const CALL_FILTERS = ["all", "missed", "voicemail", "assistant", "human", "blocked", "flagged"] as const;
export type CallFilter = (typeof CALL_FILTERS)[number];

export function isCallFilter(value: string | null): value is CallFilter {
  return value !== null && (CALL_FILTERS as readonly string[]).includes(value);
}

export type CallKind = "assistant" | "human" | "voicemail" | "missed" | "blocked";
export type AudioStatus = "ready" | "saving" | "none";

export interface FlagItem {
  code: Flag;
  label: string;
}

/** One row of the call list. */
export interface CallListItem {
  id: string;
  from: string | null;
  callerIdName: string | null;
  /** The best name: the one the caller gave, else the caller id name, else null. */
  name: string | null;
  organization: string | null;
  callerType: CallerType | null;
  callerTypeLabel: string | null;
  gist: string | null;
  startedAt: string;
  durationSecs: number | null;
  route: "assistant" | "voicemail" | "blocked" | "human" | null;
  kind: CallKind;
  fallbackReason: string | null;
  flags: FlagItem[];
  isSpam: boolean;
  audio: AudioStatus;
  recordingSecs: number | null;
}

export interface CallDetail extends CallListItem {
  to: string | null;
  answeredAt: string | null;
  screening: "flagged" | "clear" | null;
  endedBy: EndedBy | null;
  summary: {
    gist: string;
    nextStep: string;
    facts: Array<{ label: string; value: string }>;
    missing: string[];
    blockFirst: boolean;
  } | null;
  transcript: Array<{ role: "assistant" | "caller" | "other"; text: string; at: string | null }>;
  blocked: boolean;
}

interface Row {
  call_session_id: string;
  from_number: string | null;
  to_number: string | null;
  caller_name: string | null;
  received_at: string;
  started_at: string | null;
  answered_at: string | null;
  duration_secs: number | null;
  recording_secs: number | null;
  screening: "flagged" | "clear" | null;
  route: string | null;
  fallback_reason: string | null;
  summary_json: string | null;
  rec_row: string | null;
  rec_stored_at: string | null;
}

const SELECT = `
SELECT c.call_session_id, c.from_number, c.to_number, c.caller_name, c.received_at, c.started_at, c.answered_at,
       c.duration_secs, c.recording_secs, c.screening, c.route, c.fallback_reason,
       (SELECT i.summary_json FROM insights i WHERE i.call_session_id = c.call_session_id ORDER BY i.received_at DESC LIMIT 1) AS summary_json,
       r.call_session_id AS rec_row, r.stored_at AS rec_stored_at
FROM calls c
LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id`;

const FILTER_SQL: Record<CallFilter, string> = {
  all: "1 = 1",
  missed: "c.route = 'voicemail'",
  voicemail: "c.route = 'voicemail' AND r.call_session_id IS NOT NULL",
  assistant: "c.route = 'assistant'",
  human: "c.route = 'human'",
  blocked: "c.route = 'blocked'",
  flagged: `EXISTS (SELECT 1 FROM insights fi JOIN insight_flags ff ON ff.conversation_id = fi.conversation_id
                     WHERE fi.call_session_id = c.call_session_id)`,
};

function parseSummary(raw: string | null): SummaryFields | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? normalizeSummary(value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * How the caller asked to be reached, as the first facts: a callback number that differs from the number
 * they called from, and an email they gave. The emails show the same two (contactDetails in
 * summaryfields.ts); the number they called from is already on every call record as `from`.
 */
function givenContactFacts(summary: SummaryFields, from: string | null): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [];
  const callback = givenCallback(summary, from);
  if (callback) out.push({ label: "Callback", value: formatPhone(callback) });
  const email = givenEmail(summary);
  if (email) out.push({ label: "Email", value: email });
  return out;
}

function routeOf(value: string | null): CallListItem["route"] {
  return value === "assistant" || value === "voicemail" || value === "blocked" || value === "human" ? value : null;
}

function kindOf(route: CallListItem["route"], hasRecording: boolean): CallKind {
  if (route === "blocked" || route === "human" || route === "assistant") return route;
  return hasRecording ? "voicemail" : "missed";
}

const orNull = (value: string): string | null => (value === "" ? null : value);

function toItem(row: Row, summary: SummaryFields | null): CallListItem {
  const route = routeOf(row.route);
  const hasRecording = row.rec_row !== null;
  const callerIdName = orNull(clean(row.caller_name, 100));
  return {
    id: row.call_session_id,
    from: row.from_number,
    callerIdName,
    name: orNull(summary?.callerName ?? "") ?? callerIdName,
    organization: orNull(summary?.organization ?? ""),
    callerType: summary ? summary.callerType : null,
    callerTypeLabel: summary ? TYPE_LABELS[summary.callerType] : null,
    gist: orNull(summary?.gist ?? ""),
    startedAt: row.started_at ?? row.received_at,
    durationSecs: row.duration_secs,
    route,
    kind: kindOf(route, hasRecording),
    fallbackReason: row.fallback_reason,
    flags: (summary?.flags ?? []).map((code) => ({ code, label: FLAG_LABELS[code] })),
    isSpam: summary?.isSpam ?? false,
    audio: row.rec_stored_at ? "ready" : hasRecording ? "saving" : "none",
    recordingSecs: row.recording_secs,
  };
}

// -- Cursor -------------------------------------------------------------------------------------

/** The position after the last row of a page: its received_at and id, as base64url text. */
export function encodeCursor(receivedAt: string, id: string): string {
  return btoa(`${receivedAt}|${id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(value: string | null): { receivedAt: string; id: string } | null {
  if (!value || value.length > 300 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const text = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bar = text.indexOf("|");
    if (bar <= 0) return null;
    const receivedAt = text.slice(0, bar);
    const id = text.slice(bar + 1);
    if (Number.isNaN(Date.parse(receivedAt)) || id === "") return null;
    return { receivedAt, id };
  } catch {
    return null;
  }
}

// -- Queries ------------------------------------------------------------------------------------

export const DEFAULT_PAGE = 30;
export const MAX_PAGE = 100;

export interface CallPage {
  calls: CallListItem[];
  nextCursor: string | null;
}

/** Newest first, `limit` at a time. The cursor is the last row of the previous page. */
export async function listCalls(
  db: D1Database,
  opts: { filter: CallFilter; cursor: { receivedAt: string; id: string } | null; limit: number },
): Promise<CallPage> {
  const limit = Math.max(1, Math.min(MAX_PAGE, Math.floor(opts.limit)));
  const where = [FILTER_SQL[opts.filter]];
  const binds: unknown[] = [];
  if (opts.cursor) {
    where.push("(c.received_at < ?1 OR (c.received_at = ?1 AND c.call_session_id < ?2))");
    binds.push(opts.cursor.receivedAt, opts.cursor.id);
  }
  const sql = `${SELECT} WHERE ${where.join(" AND ")} ORDER BY c.received_at DESC, c.call_session_id DESC LIMIT ${limit + 1}`;
  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all<Row>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return {
    calls: page.map((row) => toItem(row, parseSummary(row.summary_json))),
    nextCursor: results.length > limit && last ? encodeCursor(last.received_at, last.call_session_id) : null,
  };
}

function roleOf(role: string): "assistant" | "caller" | "other" {
  if (role === "assistant") return "assistant";
  if (role === "user") return "caller";
  return "other";
}

/** One call with everything a client shows on its detail screen, or null when there is no such call. */
export async function getCallDetail(db: D1Database, id: string): Promise<CallDetail | null> {
  const row = await db.prepare(`${SELECT} WHERE c.call_session_id = ?1`).bind(id).first<Row>();
  if (!row) return null;
  const summary = parseSummary(row.summary_json);
  const [messages, blocked] = await Promise.all([
    getTranscript(db, id),
    row.from_number
      ? db
          .prepare("SELECT 1 AS hit FROM blocked_numbers WHERE number = ?1")
          .bind(row.from_number)
          .first()
          .then((r) => r !== null)
      : Promise.resolve(false),
  ]);
  return {
    ...toItem(row, summary),
    to: row.to_number,
    answeredAt: row.answered_at,
    screening: row.screening,
    endedBy: summary && summary.endedBy !== "" ? summary.endedBy : null,
    summary: summary
      ? {
          gist: summary.gist,
          nextStep: nextStepFor(summary),
          facts: [...givenContactFacts(summary, row.from_number), ...factRows(summary).map(([label, value]) => ({ label, value }))],
          missing: summary.missing,
          blockFirst: isBlockFirst(summary),
        }
      : null,
    transcript: messages
      .filter((m) => m.role !== "system" && m.role !== "tool")
      .map((m) => ({ role: roleOf(m.role), text: m.content, at: m.sentAt })),
    blocked,
  };
}
