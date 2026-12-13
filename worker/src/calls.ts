// Call history in D1, written from Call Control events.
//
// Events can arrive in any order and more than once, so every write is an upsert on the call
// session id and each column keeps its first value (identity, screening, route) or its latest
// non-empty value (status details, recording), with `status` only moving forward.

export type Route = "assistant" | "voicemail" | "blocked" | "human";
export type ScreeningLabel = "flagged" | "clear";
export type CallStatus = "initiated" | "answered" | "completed";
/** Which of the owner's phones took a call on the `human` route. */
export type HumanDevice = "app" | "cell";

export interface CallPatch {
  callControlId?: string | null;
  callLegId?: string | null;
  from?: string | null;
  to?: string | null;
  direction?: string | null;
  startedAt?: string | null;
  screening?: ScreeningLabel | null;
  screeningSignal?: string | null;
  route?: Route | null;
  status?: CallStatus | null;
  answeredAt?: string | null;
  endedAt?: string | null;
  durationSecs?: number | null;
  hangupCause?: string | null;
  hangupSource?: string | null;
  conversationId?: string | null;
  endReason?: string | null;
  recordingUrl?: string | null;
  recordingStartedAt?: string | null;
  recordingEndedAt?: string | null;
  recordingSecs?: number | null;
  callerName?: string | null;
  answeredBy?: HumanDevice | null;
  appRingSecs?: number | null;
  cellRingSecs?: number | null;
  humanLegControlId?: string | null;
  /** The carrier's STIR/SHAKEN attestation of the caller's number: "A", "B" or "C". */
  attestation?: Attestation | null;
  /** Whether Telnyx validated that attestation. */
  attestationValidated?: boolean | null;
  /** The line the call came in on or went out from (lines.ts, migration 0024). Set once. */
  lineId?: string | null;
}

export type Attestation = "A" | "B" | "C";

/** `shaken_stir_attestation` as Telnyx sends it ("A", or "a" in conversation metadata), or null for anything else. */
export function parseAttestation(value: unknown): Attestation | null {
  const v = typeof value === "string" ? value.trim().toUpperCase() : "";
  return v === "A" || v === "B" || v === "C" ? v : null;
}

/** `shaken_stir_validated` as a boolean, or null when it is missing or not a boolean. */
export function parseValidated(value: unknown): boolean | null {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
}

function nowIso(): string {
  return new Date().toISOString();
}

const rank = (column: string): string =>
  `CASE ${column} WHEN 'initiated' THEN 1 WHEN 'answered' THEN 2 WHEN 'completed' THEN 3 ELSE 0 END`;

// First value wins: set once, never changed by a later or duplicate event.
const keepFirst = (c: string): string => `${c} = COALESCE(calls.${c}, excluded.${c})`;
// Latest non-empty value wins.
const keepLatest = (c: string): string => `${c} = COALESCE(excluded.${c}, calls.${c})`;

const FIRST_COLUMNS = [
  "call_control_id",
  "call_leg_id",
  "from_number",
  "to_number",
  "direction",
  "started_at",
  "screening",
  "screening_signal",
  "route",
  "caller_name",
  "caller_attestation",
  "caller_attestation_validated",
  "line_id",
];
const LATEST_COLUMNS = [
  "answered_at",
  "ended_at",
  "duration_secs",
  "hangup_cause",
  "hangup_source",
  "conversation_id",
  "end_reason",
  "recording_url",
  "recording_started_at",
  "recording_ended_at",
  "recording_secs",
  "answered_by",
  "app_ring_secs",
  "cell_ring_secs",
  "human_leg_control_id",
];

const UPSERT = `
INSERT INTO calls (
  call_session_id, call_control_id, call_leg_id, from_number, to_number, direction, started_at, received_at,
  screening, screening_signal, route, status, answered_at, ended_at, duration_secs, hangup_cause, hangup_source,
  conversation_id, end_reason, recording_url, recording_started_at, recording_ended_at, recording_secs, updated_at, caller_name,
  answered_by, app_ring_secs, cell_ring_secs, human_leg_control_id, caller_attestation, caller_attestation_validated, line_id
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?8, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31)
ON CONFLICT(call_session_id) DO UPDATE SET
  ${FIRST_COLUMNS.map(keepFirst).join(",\n  ")},
  status = CASE WHEN ${rank("excluded.status")} > ${rank("calls.status")} THEN excluded.status ELSE calls.status END,
  ${LATEST_COLUMNS.map(keepLatest).join(",\n  ")},
  updated_at = excluded.updated_at`;

/** Creates the call row or merges the patch into it. Safe to repeat and to apply in any order. */
export async function upsertCall(db: D1Database, callSessionId: string, patch: CallPatch): Promise<void> {
  await db
    .prepare(UPSERT)
    .bind(
      callSessionId,
      patch.callControlId ?? null,
      patch.callLegId ?? null,
      patch.from ?? null,
      patch.to ?? null,
      patch.direction ?? null,
      patch.startedAt ?? null,
      nowIso(),
      patch.screening ?? null,
      patch.screeningSignal ?? null,
      patch.route ?? null,
      patch.status ?? null,
      patch.answeredAt ?? null,
      patch.endedAt ?? null,
      patch.durationSecs ?? null,
      patch.hangupCause ?? null,
      patch.hangupSource ?? null,
      patch.conversationId ?? null,
      patch.endReason ?? null,
      patch.recordingUrl ?? null,
      patch.recordingStartedAt ?? null,
      patch.recordingEndedAt ?? null,
      patch.recordingSecs ?? null,
      patch.callerName ?? null,
      patch.answeredBy ?? null,
      patch.appRingSecs ?? null,
      patch.cellRingSecs ?? null,
      patch.humanLegControlId ?? null,
      patch.attestation ?? null,
      patch.attestationValidated === undefined || patch.attestationValidated === null ? null : patch.attestationValidated ? 1 : 0,
      patch.lineId ?? null,
    )
    .run();
}

/** The assistant could not take the call, so it was moved to voicemail. Overrides the first route. */
export async function markVoicemailFallback(db: D1Database, callSessionId: string, reason: string): Promise<void> {
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO calls (call_session_id, received_at, route, fallback_reason, updated_at)
       VALUES (?1, ?2, 'voicemail', ?3, ?2)
       ON CONFLICT(call_session_id) DO UPDATE SET
         route = 'voicemail',
         fallback_reason = COALESCE(calls.fallback_reason, excluded.fallback_reason),
         updated_at = excluded.updated_at`,
    )
    .bind(callSessionId, now, reason)
    .run();
}

export async function hasSeenEvent(db: D1Database, eventId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 AS seen FROM events WHERE event_id = ?1").bind(eventId).first();
  return row !== null;
}

/** Marks an event as fully handled. Called after processing, so a failed attempt is retried. */
export async function markEventSeen(
  db: D1Database,
  event: { id: string; type: string; callSessionId: string | null; occurredAt: string | null; payloadKeys: string[] },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO events (event_id, event_type, call_session_id, occurred_at, received_at, payload_keys)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(event.id, event.type, event.callSessionId, event.occurredAt, nowIso(), event.payloadKeys.join(","))
    .run();
}

export interface CallRow {
  call_session_id: string;
  call_control_id: string | null;
  from_number: string | null;
  to_number: string | null;
  caller_name: string | null;
  received_at: string;
  started_at: string | null;
  answered_at: string | null;
  duration_secs: number | null;
  recording_secs: number | null;
  screening: ScreeningLabel | null;
  route: Route | null;
  fallback_reason: string | null;
  status: CallStatus | null;
  answered_by: HumanDevice | null;
  /** How long the owner's phone app and cell rang before someone answered or the call moved on; null if not rung. */
  app_ring_secs: number | null;
  cell_ring_secs: number | null;
  human_leg_control_id: string | null;
  /** The carrier's verdict on the caller's number (migration 0008); missing on rows read by older code. */
  caller_attestation?: string | null;
  caller_attestation_validated?: number | null;
  /** The voicemail's words and their state (migration 0009, transcribe.ts); missing on rows read by older code. */
  voicemail_transcript?: string | null;
  voicemail_transcript_status?: string | null;
  voicemail_transcript_at?: string | null;
  /** The line of the call (migration 0024); null or missing reads as the default line. */
  line_id?: string | null;
}

/** The columns of a CallRow, for a query of the calls table. */
export const CALL_COLUMNS =
  "call_session_id, call_control_id, from_number, to_number, caller_name, received_at, started_at, answered_at, duration_secs, recording_secs, screening, route, fallback_reason, status, answered_by, app_ring_secs, cell_ring_secs, human_leg_control_id, caller_attestation, caller_attestation_validated, voicemail_transcript, voicemail_transcript_status, voicemail_transcript_at, line_id";

export async function getCall(db: D1Database, callSessionId: string): Promise<CallRow | null> {
  return db.prepare(`SELECT ${CALL_COLUMNS} FROM calls WHERE call_session_id = ?1`).bind(callSessionId).first<CallRow>();
}

export type CallMatch = { call: CallRow; how: "id" | "recent" } | null;

export const RECENT_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * Finds the call an insight belongs to. First by any id the insight carries (call session id, call
 * control id or conversation id); failing that, the most recent assistant call from the last three
 * hours that has no insight yet (approximate, and the email says so).
 */
export async function findCallForInsight(db: D1Database, hints: string[]): Promise<CallMatch> {
  const ids = [...new Set(hints.filter((h) => h.length > 0))].slice(0, 10);
  if (ids.length > 0) {
    const marks = ids.map((_, i) => `?${i + 1}`).join(",");
    const byId = await db
      .prepare(
        `SELECT ${CALL_COLUMNS} FROM calls
         WHERE call_session_id IN (${marks}) OR call_control_id IN (${marks}) OR conversation_id IN (${marks})
         ORDER BY received_at DESC LIMIT 1`,
      )
      .bind(...ids)
      .first<CallRow>();
    if (byId) return { call: byId, how: "id" };
  }
  const since = new Date(Date.now() - RECENT_WINDOW_MS).toISOString();
  const recent = await db
    .prepare(
      `SELECT ${CALL_COLUMNS} FROM calls
       WHERE route = 'assistant' AND received_at >= ?1
         AND NOT EXISTS (SELECT 1 FROM insights i WHERE i.call_session_id = calls.call_session_id)
       ORDER BY received_at DESC LIMIT 1`,
    )
    .bind(since)
    .first<CallRow>();
  return recent ? { call: recent, how: "recent" } : null;
}

// -- Transcripts ------------------------------------------------------------------------------

export interface TranscriptMessage {
  role: string;
  content: string;
  /** UTC ISO-8601, or null when the message had no readable timestamp. */
  sentAt: string | null;
}

const MAX_MESSAGES = 1000;
const MAX_MESSAGE_CHARS = 8000;

function timestampIso(value: unknown): string | null {
  let ms: number;
  if (typeof value === "number" && Number.isFinite(value)) ms = value < 1e11 ? value * 1000 : value;
  else if (typeof value === "string" && value.trim() !== "") ms = Date.parse(value);
  else return null;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * Reads the `messages` of `call.conversation.ended` (each with role, content and timestamp).
 * Anything that is not a message with some text is skipped. The text is stored as it came; it is
 * untrusted and is escaped wherever it is shown.
 */
export function parseTranscript(value: unknown): TranscriptMessage[] {
  if (!Array.isArray(value)) return [];
  const out: TranscriptMessage[] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object") continue;
    const { role, content, timestamp } = item as Record<string, unknown>;
    if (typeof content !== "string" || content.trim() === "") continue;
    out.push({
      role: typeof role === "string" && role !== "" ? role.toLowerCase().slice(0, 32) : "unknown",
      content: content.slice(0, MAX_MESSAGE_CHARS),
      sentAt: timestampIso(timestamp),
    });
    if (out.length >= MAX_MESSAGES) break;
  }
  return out;
}

/** Stores the transcript. Safe to repeat: a message is identified by its position. */
export async function saveTranscript(db: D1Database, callSessionId: string, messages: TranscriptMessage[]): Promise<void> {
  if (messages.length === 0) return;
  const insert = db.prepare(
    "INSERT OR REPLACE INTO transcript_messages (call_session_id, seq, role, content, sent_at) VALUES (?1, ?2, ?3, ?4, ?5)",
  );
  await db.batch(messages.map((m, i) => insert.bind(callSessionId, i, m.role, m.content, m.sentAt)));
}

export async function getTranscript(db: D1Database, callSessionId: string): Promise<TranscriptMessage[]> {
  const { results } = await db
    .prepare("SELECT role, content, sent_at FROM transcript_messages WHERE call_session_id = ?1 ORDER BY seq")
    .bind(callSessionId)
    .all<{ role: string; content: string; sent_at: string | null }>();
  return results.map((r) => ({ role: r.role, content: r.content, sentAt: r.sent_at }));
}

// -- The voicemail email claim ----------------------------------------------------------------

/** A claim older than this is assumed abandoned (the Worker died mid-send) and may be retaken. */
export const VOICEMAIL_CLAIM_TTL_MS = 2 * 60 * 1000;

/** Claims the single voicemail email of a call. Exactly one caller gets true, even when events overlap. */
export async function claimVoicemailEmail(db: D1Database, callSessionId: string, now: Date = new Date()): Promise<boolean> {
  const stale = new Date(now.getTime() - VOICEMAIL_CLAIM_TTL_MS).toISOString();
  const claim = await db
    .prepare(
      `UPDATE calls SET voicemail_claimed_at = ?2
       WHERE call_session_id = ?1 AND voicemail_emailed_at IS NULL
         AND (voicemail_claimed_at IS NULL OR voicemail_claimed_at < ?3)`,
    )
    .bind(callSessionId, now.toISOString(), stale)
    .run();
  return claim.meta.changes === 1;
}

export async function releaseVoicemailEmail(db: D1Database, callSessionId: string): Promise<void> {
  await db
    .prepare("UPDATE calls SET voicemail_claimed_at = NULL WHERE call_session_id = ?1 AND voicemail_emailed_at IS NULL")
    .bind(callSessionId)
    .run();
}

export async function markVoicemailEmailed(db: D1Database, callSessionId: string): Promise<void> {
  await db
    .prepare("UPDATE calls SET voicemail_emailed_at = ?2 WHERE call_session_id = ?1")
    .bind(callSessionId, new Date().toISOString())
    .run();
}
