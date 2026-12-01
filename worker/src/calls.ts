// Call history in D1. Every function is idempotent: Telnyx delivers webhooks at least once.

export type Route = "assistant" | "voicemail";
export type ScreeningLabel = "flagged" | "clear";

export interface InboundCall {
  callSid: string;
  from: string;
  to: string;
  screening: ScreeningLabel;
  route: Route;
  authMethod: string;
  paramNames: string[];
}

export const TERMINAL_STATUSES = ["completed", "busy", "no-answer", "canceled", "failed"] as const;

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Records an inbound call once. A duplicate delivery keeps the first row and returns the route
 * that was stored the first time, so the caller always gets the same instructions.
 */
export async function recordInboundCall(db: D1Database, call: InboundCall): Promise<Route> {
  const now = nowIso();
  await db
    .prepare(
      `INSERT OR IGNORE INTO calls
        (call_sid, from_number, to_number, received_at, screening, route, auth_method, param_names, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?4)`,
    )
    .bind(call.callSid, call.from, call.to, now, call.screening, call.route, call.authMethod, call.paramNames.join(","))
    .run();
  const row = await db.prepare("SELECT route FROM calls WHERE call_sid = ?1").bind(call.callSid).first<{ route: Route }>();
  return row?.route ?? call.route;
}

export interface StatusUpdate {
  callSid: string;
  status: string | null;
  durationSecs: number | null;
  callSessionId: string | null;
}

/** Updates the final status and duration. A terminal status is never overwritten by a later non-terminal one. */
export async function applyStatus(db: D1Database, update: StatusUpdate): Promise<boolean> {
  const terminal = TERMINAL_STATUSES.map((s) => `'${s}'`).join(",");
  const result = await db
    .prepare(
      `UPDATE calls SET
         status = CASE WHEN status IN (${terminal}) AND ?2 NOT IN (${terminal}) THEN status ELSE COALESCE(?2, status) END,
         duration_secs = COALESCE(?3, duration_secs),
         call_session_id = COALESCE(?4, call_session_id),
         updated_at = ?5
       WHERE call_sid = ?1`,
    )
    .bind(update.callSid, update.status, update.durationSecs, update.callSessionId, nowIso())
    .run();
  return result.meta.changes > 0;
}

export interface RecordingUpdate {
  callSid: string;
  recordingSid: string | null;
  recordingUrl: string | null;
  recordingSecs: number | null;
}

export async function applyRecording(db: D1Database, update: RecordingUpdate): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE calls SET
         recording_sid = COALESCE(?2, recording_sid),
         recording_url = COALESCE(?3, recording_url),
         recording_secs = COALESCE(?4, recording_secs),
         updated_at = ?5
       WHERE call_sid = ?1`,
    )
    .bind(update.callSid, update.recordingSid, update.recordingUrl, update.recordingSecs, nowIso())
    .run();
  return result.meta.changes > 0;
}

export async function applyEndReason(db: D1Database, callSid: string, reason: string | null): Promise<boolean> {
  const result = await db
    .prepare("UPDATE calls SET end_reason = COALESCE(?2, end_reason), updated_at = ?3 WHERE call_sid = ?1")
    .bind(callSid, reason, nowIso())
    .run();
  return result.meta.changes > 0;
}

export interface CallRow {
  call_sid: string;
  from_number: string;
  to_number: string;
  received_at: string;
  screening: ScreeningLabel;
  route: Route;
}

export type CallMatch = { call: CallRow; how: "id" | "recent" } | null;

const CALL_COLUMNS = "call_sid, from_number, to_number, received_at, screening, route";
export const RECENT_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * Finds the call an insight belongs to. First by any id the insight carries; failing that, the
 * most recent assistant call from the last three hours that has no insight yet (approximate).
 */
export async function findCallForInsight(db: D1Database, hints: string[]): Promise<CallMatch> {
  const ids = [...new Set(hints.filter((h) => h.length > 0))].slice(0, 10);
  if (ids.length > 0) {
    const marks = ids.map((_, i) => `?${i + 1}`).join(",");
    const byId = await db
      .prepare(`SELECT ${CALL_COLUMNS} FROM calls WHERE call_sid IN (${marks}) OR call_session_id IN (${marks}) LIMIT 1`)
      .bind(...ids)
      .first<CallRow>();
    if (byId) return { call: byId, how: "id" };
  }
  const since = new Date(Date.now() - RECENT_WINDOW_MS).toISOString();
  const recent = await db
    .prepare(
      `SELECT ${CALL_COLUMNS} FROM calls
       WHERE route = 'assistant' AND received_at >= ?1
         AND NOT EXISTS (SELECT 1 FROM insights i WHERE i.call_sid = calls.call_sid)
       ORDER BY received_at DESC LIMIT 1`,
    )
    .bind(since)
    .first<CallRow>();
  return recent ? { call: recent, how: "recent" } : null;
}

export async function getCall(db: D1Database, callSid: string): Promise<CallRow | null> {
  return db.prepare(`SELECT ${CALL_COLUMNS} FROM calls WHERE call_sid = ?1`).bind(callSid).first<CallRow>();
}
