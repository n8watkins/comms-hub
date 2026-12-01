// Call history in D1, written from Call Control events.
//
// Events can arrive in any order and more than once, so every write is an upsert on the call
// session id and each column keeps its first value (identity, screening, route) or its latest
// non-empty value (status details, recording), with `status` only moving forward.

export type Route = "assistant" | "voicemail" | "blocked";
export type ScreeningLabel = "flagged" | "clear";
export type CallStatus = "initiated" | "answered" | "completed";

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
];

const UPSERT = `
INSERT INTO calls (
  call_session_id, call_control_id, call_leg_id, from_number, to_number, direction, started_at, received_at,
  screening, screening_signal, route, status, answered_at, ended_at, duration_secs, hangup_cause, hangup_source,
  conversation_id, end_reason, recording_url, recording_started_at, recording_ended_at, recording_secs, updated_at
) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?8)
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
  received_at: string;
  screening: ScreeningLabel | null;
  route: Route | null;
}

const CALL_COLUMNS = "call_session_id, call_control_id, from_number, to_number, received_at, screening, route";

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
