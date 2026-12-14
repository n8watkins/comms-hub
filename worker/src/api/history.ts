// Read-only queries over the call history for the owner API: the list and one call in full.
//
// The tables are written by the call flow (calls.ts, insights.ts, recordings.ts); this module only reads
// them, so it never changes what the emails and the call page show. Every text field from a caller or a
// model goes through the same cleaning as the emails (summaryfields.ts) and is sent as plain JSON text;
// clients must show it as text, never as HTML.

import { getTranscript } from "../calls";
import type { ApiLine } from "../lines";
import { callLine, lineFilterSql, type LineView } from "./lineview";
import { suggestionForCall } from "../google/contactactions";
import { isOutcome } from "../outbound";
import { formatPhone } from "../phone";
import { MAX_TRANSCRIPT_CHARS, voicemailTranscriptOf } from "../transcribe";
import { bookingsByCall, type Booking } from "./meetings";
import { clean } from "../summary";
import { PERIOD_LABELS, isPeriod } from "../retention";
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

export const CALL_FILTERS = ["all", "missed", "voicemail", "assistant", "human", "blocked", "flagged", "messages"] as const;
export type CallFilter = (typeof CALL_FILTERS)[number];

export function isCallFilter(value: string | null): value is CallFilter {
  return value !== null && (CALL_FILTERS as readonly string[]).includes(value);
}

/** `outgoing`: a call the owner placed from the app or the Hub (outbound.ts). Every other kind is incoming. */
export type CallKind = "assistant" | "human" | "voicemail" | "missed" | "blocked" | "outgoing";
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
  /** The caller's Google contact, matched by number (contacts_cache); null when they are not one. */
  contact: ContactInfo | null;
  /** The meeting the assistant proposed or held on this call (bookings), or null. */
  booking: Booking | null;
  /** False until the owner opens the call in the Hub. A call he answered himself counts as seen. */
  seen: boolean;
  /** The carrier's STIR/SHAKEN verdict on the caller's number: "A", "B" or "C", or null when none was sent. */
  callerAttestation: string | null;
  /** True when the carrier validated the signature, false when it did not, null when unknown. */
  callerAttestationValidated: boolean | null;
  /** The words of the voicemail (speech to text), or null until there are some. */
  voicemailTranscript: string | null;
  /** `outgoing` for a call the owner placed; `from` is then the business number and `to` the number called. */
  direction: "incoming" | "outgoing";
  /** The number called. For an incoming call, the business number. */
  to: string | null;
  /** How an outgoing call ended (outbound.ts, `Outcome`), or null for an incoming call or while it is on. */
  outgoingResult: string | null;
  /** Set when the retention cleanup removed the recording (audio is then "none"): "Recording removed after 90 days". */
  recordingRemoved: Removal | null;
  /** Set when the retention cleanup removed what was said (summary, conversation, voicemail words). */
  transcriptRemoved: Removal | null;
  /** The line the call came in on, or was placed from (lines.ts). */
  line: ApiLine;
}

/** What the retention cleanup removed and under which period (retention.ts). */
export interface Removal {
  removedAt: string;
  /** The period word, such as "90d". */
  period: string;
  /** Its words, such as "90 days". */
  periodLabel: string;
}

function removalOf(at: string | null, period: string | null): Removal | null {
  if (!at) return null;
  const known = isPeriod(period) ? period : null;
  return { removedAt: at, period: known ?? "", periodLabel: known ? PERIOD_LABELS[known] : "" };
}

/** A Google contact as the clients show it. The email address stays on the server. */
export interface ContactInfo {
  name: string;
  organization: string | null;
  /** In the owner's personal contact label, not a business contact. */
  personal: boolean;
}

/** "Save contact" (kind new) or "Add this email" (kind email) for one call (contact_suggestions). */
export interface ContactSuggestion {
  kind: "new" | "email";
  name: string;
  organization: string | null;
  /** True when the caller gave an email address on the call; the address itself stays on the server. */
  hasEmail: boolean;
  /** "open" until it is saved ("claimed", a save in flight, also reads "open"). */
  status: "open" | "done";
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
    /** The language the caller spoke when it was not English ("Spanish"): the summary is then a translation. Null for English. */
    spokenLanguage: string | null;
  } | null;
  transcript: Array<{ role: "assistant" | "caller" | "other"; text: string; at: string | null }>;
  blocked: boolean;
  /** The open (or done) contact suggestion for this call, or null. */
  contactSuggestion: ContactSuggestion | null;
}

interface Row {
  call_session_id: string;
  call_control_id: string | null;
  answered_by: string | null;
  caller_attestation: string | null;
  caller_attestation_validated: number | null;
  voicemail_transcript: string | null;
  voicemail_transcript_status: string | null;
  voicemail_transcript_at: string | null;
  seen_at: string | null;
  contact_name: string | null;
  contact_organization: string | null;
  contact_personal: number | null;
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
  direction: string | null;
  end_reason: string | null;
  rec_removed_at: string | null;
  rec_removed_after: string | null;
  transcript_removed_at: string | null;
  transcript_removed_after: string | null;
  line_id: string | null;
}

const SELECT = `
SELECT c.call_session_id, c.from_number, c.to_number, c.caller_name, c.received_at, c.started_at, c.answered_at,
       c.duration_secs, c.recording_secs, c.screening, c.route, c.fallback_reason,
       c.call_control_id, c.answered_by, c.caller_attestation, c.caller_attestation_validated,
       c.voicemail_transcript, c.voicemail_transcript_status, c.voicemail_transcript_at, c.seen_at,
       c.direction, c.end_reason, c.transcript_removed_at, c.transcript_removed_after, c.line_id,
       (SELECT i.summary_json FROM insights i WHERE i.call_session_id = c.call_session_id ORDER BY i.received_at DESC LIMIT 1) AS summary_json,
       r.call_session_id AS rec_row, r.stored_at AS rec_stored_at, r.removed_at AS rec_removed_at, r.removed_after AS rec_removed_after,
       cc.display_name AS contact_name, cc.organization AS contact_organization, cc.is_personal AS contact_personal
FROM calls c
LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id
LEFT JOIN contacts_cache cc ON cc.phone = CASE WHEN c.direction = 'outgoing' THEN c.to_number ELSE c.from_number END`;

/** Each filter as SQL over `calls c` with `call_recordings r` left-joined; the unread counts (api/counts.ts) reuse `messages`. */
export const FILTER_SQL: Record<CallFilter, string> = {
  all: "1 = 1",
  missed: "c.route = 'voicemail'",
  voicemail: "c.route = 'voicemail' AND r.call_session_id IS NOT NULL",
  assistant: "c.route = 'assistant'",
  // The Android app's Messages inbox: receptionist calls where the caller said something (a stored
  // transcript line with the "user" role; the primary key (call_session_id, seq) makes it an index
  // lookup), and voicemails that were recorded.
  messages: `((c.route = 'assistant' AND EXISTS (SELECT 1 FROM transcript_messages tm
                                                  WHERE tm.call_session_id = c.call_session_id AND tm.role = 'user'))
              OR (c.route = 'voicemail' AND r.call_session_id IS NOT NULL))`,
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

const ATTESTATIONS = new Set(["A", "B", "C"]);

/** The voicemail's words once they are ready (voicemailTranscriptOf, as the emails and call page read them). */
function transcriptText(row: Row): string | null {
  const transcript = voicemailTranscriptOf(row);
  return transcript?.status === "ready" ? orNull(clean(transcript.text, MAX_TRANSCRIPT_CHARS)) : null;
}

function contactOf(row: Row): ContactInfo | null {
  const name = orNull(clean(row.contact_name, 100));
  return name ? { name, organization: orNull(clean(row.contact_organization, 100)), personal: row.contact_personal === 1 } : null;
}

function toItem(row: Row, summary: SummaryFields | null, booking: Booking | null, view: LineView): CallListItem {
  const route = routeOf(row.route);
  const hasRecording = row.rec_row !== null;
  const outgoing = row.direction === "outgoing";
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
    kind: outgoing ? "outgoing" : kindOf(route, hasRecording),
    fallbackReason: row.fallback_reason,
    flags: (summary?.flags ?? []).map((code) => ({ code, label: FLAG_LABELS[code] })),
    isSpam: summary?.isSpam ?? false,
    audio: row.rec_removed_at ? "none" : row.rec_stored_at ? "ready" : hasRecording ? "saving" : "none",
    recordingSecs: row.recording_secs,
    contact: contactOf(row),
    booking,
    // A call the owner answered or placed himself is never news to him.
    seen: row.seen_at !== null || row.answered_by !== null || outgoing,
    callerAttestation: row.caller_attestation !== null && ATTESTATIONS.has(row.caller_attestation) ? row.caller_attestation : null,
    callerAttestationValidated: row.caller_attestation_validated === null ? null : row.caller_attestation_validated === 1,
    voicemailTranscript: transcriptText(row),
    direction: outgoing ? "outgoing" : "incoming",
    to: row.to_number,
    outgoingResult: outgoing && isOutcome(row.end_reason) ? row.end_reason : null,
    recordingRemoved: removalOf(row.rec_removed_at, row.rec_removed_after),
    transcriptRemoved: removalOf(row.transcript_removed_at, row.transcript_removed_after),
    line: callLine(view, row),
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
  opts: { filter: CallFilter; cursor: { receivedAt: string; id: string } | null; limit: number; lineId?: string | null },
  view: LineView,
): Promise<CallPage> {
  const limit = Math.max(1, Math.min(MAX_PAGE, Math.floor(opts.limit)));
  const where = [FILTER_SQL[opts.filter]];
  const binds: unknown[] = [];
  if (opts.cursor) {
    where.push("(c.received_at < ?1 OR (c.received_at = ?1 AND c.call_session_id < ?2))");
    binds.push(opts.cursor.receivedAt, opts.cursor.id);
  }
  if (opts.lineId) {
    binds.push(opts.lineId);
    where.push(lineFilterSql(view, opts.lineId, binds.length));
  }
  const sql = `${SELECT} WHERE ${where.join(" AND ")} ORDER BY c.received_at DESC, c.call_session_id DESC LIMIT ${limit + 1}`;
  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all<Row>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  const bookings = await bookingsByCall(
    db,
    page.map((row) => ({ id: row.call_session_id, controlId: row.call_control_id })),
    view,
  );
  return {
    calls: page.map((row) => toItem(row, parseSummary(row.summary_json), bookings.get(row.call_session_id) ?? null, view)),
    nextCursor: results.length > limit && last ? encodeCursor(last.received_at, last.call_session_id) : null,
  };
}

function roleOf(role: string): "assistant" | "caller" | "other" {
  if (role === "assistant") return "assistant";
  if (role === "user") return "caller";
  return "other";
}

/** One call with everything a client shows on its detail screen, or null when there is no such call. */
export async function getCallDetail(db: D1Database, id: string, view: LineView): Promise<CallDetail | null> {
  const row = await db.prepare(`${SELECT} WHERE c.call_session_id = ?1`).bind(id).first<Row>();
  if (!row) return null;
  const summary = parseSummary(row.summary_json);
  const [messages, blocked, bookings, suggestion] = await Promise.all([
    getTranscript(db, id),
    row.from_number
      ? db
          .prepare("SELECT 1 AS hit FROM blocked_numbers WHERE number = ?1")
          .bind(row.from_number)
          .first()
          .then((r) => r !== null)
      : Promise.resolve(false),
    bookingsByCall(db, [{ id, controlId: row.call_control_id }], view),
    suggestionForCall(db, row.from_number, row.received_at),
  ]);
  return {
    ...toItem(row, summary, bookings.get(id) ?? null, view),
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
          spokenLanguage: orNull(summary.spokenLanguage),
        }
      : null,
    transcript: messages
      .filter((m) => m.role !== "system" && m.role !== "tool")
      .map((m) => ({ role: roleOf(m.role), text: m.content, at: m.sentAt })),
    blocked,
    contactSuggestion: suggestion
      ? {
          kind: suggestion.kind,
          name: clean(suggestion.name, 100),
          organization: orNull(clean(suggestion.organization, 100)),
          hasEmail: suggestion.email !== null && suggestion.email !== "",
          status: suggestion.status === "done" ? "done" : "open",
        }
      : null,
  };
}
