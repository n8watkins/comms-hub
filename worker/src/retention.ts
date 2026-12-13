// Retention: how long recordings and what was said are kept, the cleanup that enforces it, deleting one
// person's data on request, and how much space everything takes (worker/README.md, "Retention and storage").
//
// What lives where:
//   recordings   the audio in R2 (RECORDINGS, `recordings/<call session id>.mp3|.wav`, call_recordings.r2_key)
//                and Telnyx's own copy (call_recordings.recording_id; DELETE /v2/recordings/{id})
//   transcripts  transcript_messages (the conversation), insights.summary_json and insight_flags (the
//                receptionist's summary), calls.voicemail_transcript (the voicemail's words), and the
//                "Save contact" suggestions made from what the caller said (contact_suggestions)
//   call log     the calls row itself: who, when, how long. Never removed by retention; only by deletePerson.
//   debug logs   events, push_sends, call_tool_state: always pruned after LOG_KEEP_DAYS, not an owner setting.
//
// SAFETY. Deleting cannot be undone, so:
// - No saved choice (no retention_settings row) reads as "forever" for both, and the cleanup then removes nothing
//   the owner can see. Only the owner's own PUT /api/settings/retention can change that.
// - A period is counted in whole America/Los_Angeles days: the cutoff is local midnight at the start of the day
//   the period reaches back to, so nothing newer than the period is ever touched, on any clock change.
// - The preview (dry run) and the cleanup use the same SQL (RECORDING_CANDIDATES, TRANSCRIPT_CANDIDATES), so the
//   number the owner confirms is the number that goes.
// - A call whose meeting is still to come (a hold waiting for a decision, or a confirmed meeting not yet over)
//   keeps its recording and transcript until the meeting is past.
// - The cleanup is bounded per cron run and every step is safe to repeat: a removed item is marked and never
//   selected again, and a failed R2 delete leaves its rows untouched for the next run.
// - Logs carry counts and fixed step words only: never a number, a name, an id or what was said.

import { addDays, dayOf, zonedTimeToUtc, type CalendarDay } from "./google/time";
import { TIME_ZONE, localClock } from "./limits";
import { RECORDING_PREFIX, recordingKey } from "./recordings";
import type { TelnyxClient } from "./telnyx";

type Log = (event: string, data?: Record<string, unknown>) => void;

// -- Settings ---------------------------------------------------------------------------------------

export const PERIODS = ["30d", "90d", "6m", "1y", "2y", "forever"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABELS: Record<Period, string> = {
  "30d": "30 days",
  "90d": "90 days",
  "6m": "6 months",
  "1y": "1 year",
  "2y": "2 years",
  forever: "Keep forever",
};

/** Shown as the suggestion until the owner saves a choice; never applied on its own. */
export const RECOMMENDED: { recordings: Period; transcripts: Period } = { recordings: "90d", transcripts: "1y" };

/** Internal logs (events, push_sends, call_tool_state) are kept this long, always. */
export const LOG_KEEP_DAYS = 30;

export function isPeriod(value: unknown): value is Period {
  return typeof value === "string" && (PERIODS as readonly string[]).includes(value);
}

export interface RetentionSettings {
  recordings: Period;
  transcripts: Period;
  /** False until the owner saved a choice; while false nothing the owner can see is deleted. */
  chosen: boolean;
  updatedAt: string | null;
}

export async function readRetention(db: D1Database): Promise<RetentionSettings> {
  const row = await db
    .prepare("SELECT recordings, transcripts, updated_at FROM retention_settings WHERE id = 1")
    .first<{ recordings: string; transcripts: string; updated_at: string }>();
  if (!row) return { recordings: "forever", transcripts: "forever", chosen: false, updatedAt: null };
  // A value the code does not know (never written by this code) is read as the safe one.
  return {
    recordings: isPeriod(row.recordings) ? row.recordings : "forever",
    transcripts: isPeriod(row.transcripts) ? row.transcripts : "forever",
    chosen: true,
    updatedAt: row.updated_at,
  };
}

export async function writeRetention(db: D1Database, value: { recordings: Period; transcripts: Period }, now: Date = new Date()): Promise<RetentionSettings> {
  await db
    .prepare(
      `INSERT INTO retention_settings (id, recordings, transcripts, updated_at) VALUES (1, ?1, ?2, ?3)
       ON CONFLICT(id) DO UPDATE SET recordings = excluded.recordings, transcripts = excluded.transcripts, updated_at = excluded.updated_at`,
    )
    .bind(value.recordings, value.transcripts, now.toISOString())
    .run();
  return readRetention(db);
}

export type ParsedRetention = { ok: true; value: { recordings: Period; transcripts: Period } } | { ok: false; message: string };

/** The body of PUT /api/settings/retention: both periods, each one of PERIODS. Nothing else is accepted. */
export function parseRetention(body: Record<string, unknown> | null): ParsedRetention {
  if (!body) return { ok: false, message: "Send a JSON object with recordings and transcripts." };
  const extra = Object.keys(body).filter((k) => k !== "recordings" && k !== "transcripts");
  if (extra.length > 0) return { ok: false, message: "Only recordings and transcripts can be set." };
  const { recordings, transcripts } = body;
  if (!isPeriod(recordings) || !isPeriod(transcripts)) {
    return { ok: false, message: `Each period must be one of: ${PERIODS.join(", ")}.` };
  }
  return { ok: true, value: { recordings, transcripts } };
}

// -- The cutoff -------------------------------------------------------------------------------------

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addMonths(from: CalendarDay, months: number): CalendarDay {
  const total = from.year * 12 + (from.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return { year, month, day: Math.min(from.day, daysInMonth(year, month)) };
}

/**
 * The instant before which an item is older than the period: local midnight (America/Los_Angeles) at the start
 * of the day the period reaches back to. Null for "forever". An item at exactly the cutoff is kept.
 */
export function cutoffFor(period: Period, now: Date): Date | null {
  const today = dayOf(now.getTime(), TIME_ZONE);
  let day: CalendarDay;
  switch (period) {
    case "forever":
      return null;
    case "30d":
      day = addDays(today, -30);
      break;
    case "90d":
      day = addDays(today, -90);
      break;
    case "6m":
      day = addMonths(today, -6);
      break;
    case "1y":
      day = addMonths(today, -12);
      break;
    case "2y":
      day = addMonths(today, -24);
      break;
  }
  return new Date(zonedTimeToUtc(day.year, day.month, day.day, 0, 0, TIME_ZONE));
}

// -- What a period would remove ---------------------------------------------------------------------

/** A call whose meeting is still to come keeps everything; ?2 is now. */
const MEETING_AHEAD = `EXISTS (SELECT 1 FROM bookings b WHERE c.call_control_id IS NOT NULL AND b.call_control_id = c.call_control_id
  AND (b.status IN ('pending', 'confirming') OR (b.status = 'confirmed' AND (b.ends_at IS NULL OR b.ends_at >= ?2))))`;

/** A call with something said on it still stored. */
const HAS_TRANSCRIPT = `(c.voicemail_transcript IS NOT NULL
  OR EXISTS (SELECT 1 FROM transcript_messages t WHERE t.call_session_id = c.call_session_id)
  OR EXISTS (SELECT 1 FROM insights i WHERE i.call_session_id = c.call_session_id AND i.summary_json <> 'null'))`;

/** Recordings older than ?1 (the cutoff) that are still stored somewhere (R2 or Telnyx). */
const RECORDING_CANDIDATES = `FROM call_recordings r JOIN calls c ON c.call_session_id = r.call_session_id
  WHERE r.removed_at IS NULL AND (r.stored_at IS NOT NULL OR r.recording_id IS NOT NULL)
    AND c.received_at < ?1 AND NOT ${MEETING_AHEAD}`;

/** Calls older than ?1 (the cutoff) with something said still stored. */
const TRANSCRIPT_CANDIDATES = `FROM calls c WHERE c.transcript_removed_at IS NULL AND c.received_at < ?1 AND NOT ${MEETING_AHEAD} AND ${HAS_TRANSCRIPT}`;

export interface RetentionPreview {
  recordings: { period: Period; cutoff: string | null; count: number; bytes: number };
  transcripts: { period: Period; cutoff: string | null; count: number };
}

/** What the cleanup would remove under these periods, counted with the cleanup's own SQL. Changes nothing. */
export async function previewRetention(db: D1Database, periods: { recordings: Period; transcripts: Period }, now: Date = new Date()): Promise<RetentionPreview> {
  const recCut = cutoffFor(periods.recordings, now);
  const txCut = cutoffFor(periods.transcripts, now);
  const nowIso = now.toISOString();
  const [rec, tx] = await Promise.all([
    recCut
      ? db
          .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN r.stored_at IS NOT NULL THEN r.size_bytes ELSE 0 END), 0) AS bytes ${RECORDING_CANDIDATES}`)
          .bind(recCut.toISOString(), nowIso)
          .first<{ n: number; bytes: number }>()
      : Promise.resolve(null),
    txCut ? db.prepare(`SELECT COUNT(*) AS n ${TRANSCRIPT_CANDIDATES}`).bind(txCut.toISOString(), nowIso).first<{ n: number }>() : Promise.resolve(null),
  ]);
  return {
    recordings: { period: periods.recordings, cutoff: recCut?.toISOString() ?? null, count: rec?.n ?? 0, bytes: rec?.bytes ?? 0 },
    transcripts: { period: periods.transcripts, cutoff: txCut?.toISOString() ?? null, count: tx?.n ?? 0 },
  };
}

// -- Removing ---------------------------------------------------------------------------------------

/** Per cron run: at most this many recordings (R2 and D1 work) and this many calls' transcripts. */
export const RECORDINGS_PER_RUN = 50;
export const TRANSCRIPTS_PER_BATCH = 100;
export const TRANSCRIPT_BATCHES_PER_RUN = 2;
/** Telnyx copies deleted per run, how often one is retried, and when it is given up (logged, left in the table). */
export const TELNYX_DELETES_PER_RUN = 20;
export const TELNYX_RETRY_AFTER_MS = 60 * 60 * 1000;
export const TELNYX_MAX_ATTEMPTS = 20;
/** Rows of each log table pruned per run. */
export const LOG_ROWS_PER_RUN = 1000;

const ids = (list: string[]): string => JSON.stringify(list);
const IN_IDS = "(SELECT value FROM json_each(?1))";

/** Every R2 key a call's audio can have: the stored key and both derived ones, all under RECORDING_PREFIX. */
function audioKeys(rows: Array<{ call_session_id: string; r2_key: string | null }>): string[] {
  const keys = new Set<string>();
  for (const r of rows) {
    if (r.r2_key?.startsWith(RECORDING_PREFIX)) keys.add(r.r2_key);
    keys.add(recordingKey(r.call_session_id, "audio/mpeg"));
    keys.add(recordingKey(r.call_session_id, "audio/wav"));
  }
  return [...keys];
}

/** Queues Telnyx's copies for deletion (drained by drainTelnyxDeletes). */
function queueTelnyx(db: D1Database, recordingIds: string[], now: Date): D1PreparedStatement[] {
  return recordingIds.map((id) => db.prepare("INSERT OR IGNORE INTO recording_deletes (recording_id, queued_at) VALUES (?1, ?2)").bind(id, now.toISOString()));
}

class StepError extends Error {
  constructor(readonly step: string) {
    super(step);
  }
}

/** Removes up to `limit` recordings older than the cutoff. Throws StepError("r2") when R2 refuses; nothing is marked then. */
export async function removeRecordings(db: D1Database, bucket: R2Bucket, period: Period, cutoff: Date, now: Date, limit = RECORDINGS_PER_RUN): Promise<number> {
  const { results } = await db
    .prepare(`SELECT r.call_session_id, r.r2_key, r.recording_id ${RECORDING_CANDIDATES} ORDER BY c.received_at, r.call_session_id LIMIT ${limit}`)
    .bind(cutoff.toISOString(), now.toISOString())
    .all<{ call_session_id: string; r2_key: string | null; recording_id: string | null }>();
  if (results.length === 0) return 0;
  try {
    await bucket.delete(audioKeys(results));
  } catch {
    throw new StepError("r2");
  }
  const list = ids(results.map((r) => r.call_session_id));
  await db.batch([
    ...queueTelnyx(
      db,
      results.flatMap((r) => (r.recording_id ? [r.recording_id] : [])),
      now,
    ),
    db.prepare(`UPDATE call_recordings SET removed_at = ?2, removed_after = ?3 WHERE call_session_id IN ${IN_IDS} AND removed_at IS NULL`).bind(list, now.toISOString(), period),
    // Telnyx's own short-lived link to the audio goes too.
    db.prepare(`UPDATE calls SET recording_url = NULL WHERE call_session_id IN ${IN_IDS}`).bind(list),
  ]);
  return results.length;
}

/** The statements that clear what was said on the given calls (ids as JSON in ?1). */
function clearTranscriptStatements(db: D1Database, list: string): D1PreparedStatement[] {
  return [
    db.prepare(`DELETE FROM insight_flags WHERE conversation_id IN (SELECT conversation_id FROM insights WHERE call_session_id IN ${IN_IDS})`).bind(list),
    db.prepare(`UPDATE insights SET summary_json = 'null' WHERE call_session_id IN ${IN_IDS}`).bind(list),
    db.prepare(`DELETE FROM transcript_messages WHERE call_session_id IN ${IN_IDS}`).bind(list),
  ];
}

/** Clears what was said on up to `limit` calls older than the cutoff. The call rows stay, marked. */
export async function removeTranscripts(db: D1Database, period: Period, cutoff: Date, now: Date, limit = TRANSCRIPTS_PER_BATCH): Promise<number> {
  const { results } = await db
    .prepare(`SELECT c.call_session_id ${TRANSCRIPT_CANDIDATES} ORDER BY c.received_at, c.call_session_id LIMIT ${limit}`)
    .bind(cutoff.toISOString(), now.toISOString())
    .all<{ call_session_id: string }>();
  if (results.length === 0) return 0;
  const list = ids(results.map((r) => r.call_session_id));
  await db.batch([
    ...clearTranscriptStatements(db, list),
    db
      .prepare(`UPDATE calls SET voicemail_transcript = NULL, transcript_removed_at = ?2, transcript_removed_after = ?3 WHERE call_session_id IN ${IN_IDS}`)
      .bind(list, now.toISOString(), period),
  ]);
  return results.length;
}

/** "Save contact" suggestions hold the name and email a caller gave: they go with the transcripts. */
async function removeOldSuggestions(db: D1Database, cutoff: Date): Promise<number> {
  const result = await db
    .prepare(`DELETE FROM contact_suggestions WHERE rowid IN (SELECT rowid FROM contact_suggestions WHERE created_at < ?1 LIMIT ${LOG_ROWS_PER_RUN})`)
    .bind(cutoff.toISOString())
    .run();
  return result.meta.changes ?? 0;
}

/** Deletes queued Telnyx copies. Returns how many are gone; a failure stays queued for a later run. */
export async function drainTelnyxDeletes(db: D1Database, client: TelnyxClient, now: Date, log: Log): Promise<{ deleted: number; failed: number }> {
  const retryBefore = new Date(now.getTime() - TELNYX_RETRY_AFTER_MS).toISOString();
  const { results } = await db
    .prepare(
      `SELECT recording_id FROM recording_deletes WHERE attempts < ?1 AND (last_attempt_at IS NULL OR last_attempt_at < ?2)
       ORDER BY queued_at, recording_id LIMIT ${TELNYX_DELETES_PER_RUN}`,
    )
    .bind(TELNYX_MAX_ATTEMPTS, retryBefore)
    .all<{ recording_id: string }>();
  let deleted = 0;
  let failed = 0;
  for (const { recording_id: id } of results) {
    try {
      await client.deleteRecording(id);
      await db.prepare("DELETE FROM recording_deletes WHERE recording_id = ?1").bind(id).run();
      deleted += 1;
    } catch (error) {
      failed += 1;
      const status = (error as { status?: unknown }).status;
      const word = typeof status === "number" ? `http_${status}` : "network";
      await db
        .prepare("UPDATE recording_deletes SET attempts = attempts + 1, last_attempt_at = ?2, last_error = ?3 WHERE recording_id = ?1")
        .bind(id, now.toISOString(), word)
        .run();
    }
  }
  if (failed > 0) log("telnyx_recording_delete_failed", { failed });
  return { deleted, failed };
}

/** Prunes the internal logs older than LOG_KEEP_DAYS. Not an owner setting: nothing in them is shown to him. */
export async function pruneLogs(db: D1Database, now: Date): Promise<number> {
  const before = new Date(now.getTime() - LOG_KEEP_DAYS * 86_400_000).toISOString();
  const results = await db.batch([
    db.prepare(`DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE received_at < ?1 LIMIT ${LOG_ROWS_PER_RUN})`).bind(before),
    db.prepare(`DELETE FROM push_sends WHERE rowid IN (SELECT rowid FROM push_sends WHERE claimed_at < ?1 LIMIT ${LOG_ROWS_PER_RUN})`).bind(before),
    db.prepare(`DELETE FROM call_tool_state WHERE rowid IN (SELECT rowid FROM call_tool_state WHERE created_at < ?1 LIMIT ${LOG_ROWS_PER_RUN})`).bind(before),
  ]);
  return results.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

// -- The cron job -----------------------------------------------------------------------------------

export interface RetentionReport {
  recordings: number;
  transcripts: number;
  telnyxDeleted: number;
  logRows: number;
  failures: number;
  lastError: string | null;
}

export interface RetentionDeps {
  db: D1Database;
  bucket: R2Bucket;
  client: TelnyxClient;
  log: Log;
}

/** Adds a run's counts to the day's row of the report (retention_days). */
export async function recordDay(db: D1Database, now: Date, counts: Partial<Record<"recordings" | "transcripts" | "telnyx" | "logs" | "people" | "failures", number>>, lastError: string | null): Promise<void> {
  const { dayKey } = localClock(now);
  await db
    .prepare(
      `INSERT INTO retention_days (day_key, runs, recordings_removed, transcripts_removed, telnyx_deleted, log_rows_pruned, people_deleted, failures, last_error, last_run_at)
       VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(day_key) DO UPDATE SET runs = runs + 1,
         recordings_removed = recordings_removed + excluded.recordings_removed,
         transcripts_removed = transcripts_removed + excluded.transcripts_removed,
         telnyx_deleted = telnyx_deleted + excluded.telnyx_deleted,
         log_rows_pruned = log_rows_pruned + excluded.log_rows_pruned,
         people_deleted = people_deleted + excluded.people_deleted,
         failures = failures + excluded.failures,
         last_error = COALESCE(excluded.last_error, last_error),
         last_run_at = excluded.last_run_at`,
    )
    .bind(dayKey, counts.recordings ?? 0, counts.transcripts ?? 0, counts.telnyx ?? 0, counts.logs ?? 0, counts.people ?? 0, counts.failures ?? 0, lastError, now.toISOString())
    .run();
}

/**
 * One cleanup run (cron job "retention", every 15 minutes). Each step runs on its own; a failing step is counted
 * and logged as a fixed word, and the others still run. With no saved choice it only prunes the internal logs
 * and drains Telnyx deletes queued by "delete this person's data".
 */
export async function runRetention(deps: RetentionDeps, now: Date = new Date()): Promise<RetentionReport> {
  const report: RetentionReport = { recordings: 0, transcripts: 0, telnyxDeleted: 0, logRows: 0, failures: 0, lastError: null };
  const fail = (step: string): void => {
    report.failures += 1;
    report.lastError = step;
    deps.log("retention_step_failed", { step });
  };

  const settings = await readRetention(deps.db);
  const recCut = cutoffFor(settings.recordings, now);
  const txCut = cutoffFor(settings.transcripts, now);

  if (recCut) {
    try {
      report.recordings = await removeRecordings(deps.db, deps.bucket, settings.recordings, recCut, now);
    } catch (error) {
      fail(error instanceof StepError ? error.step : "recordings");
    }
  }
  if (txCut) {
    try {
      for (let i = 0; i < TRANSCRIPT_BATCHES_PER_RUN; i++) {
        const n = await removeTranscripts(deps.db, settings.transcripts, txCut, now);
        report.transcripts += n;
        if (n < TRANSCRIPTS_PER_BATCH) break;
      }
      await removeOldSuggestions(deps.db, txCut);
    } catch {
      fail("transcripts");
    }
  }
  try {
    report.telnyxDeleted = (await drainTelnyxDeletes(deps.db, deps.client, now, deps.log)).deleted;
  } catch {
    fail("telnyx");
  }
  try {
    report.logRows = await pruneLogs(deps.db, now);
  } catch {
    fail("logs");
  }

  const did = report.recordings + report.transcripts + report.telnyxDeleted + report.logRows + report.failures;
  if (did > 0) {
    deps.log("retention", { recordings: report.recordings, transcripts: report.transcripts, telnyx: report.telnyxDeleted, logRows: report.logRows, failures: report.failures });
    try {
      await recordDay(deps.db, now, { recordings: report.recordings, transcripts: report.transcripts, telnyx: report.telnyxDeleted, logs: report.logRows, failures: report.failures }, report.lastError);
    } catch {
      deps.log("retention_report_failed", {});
    }
  }
  return report;
}

// -- One person's data ------------------------------------------------------------------------------

export const PERSON_CALLS_PER_BATCH = 100;
export const PERSON_BATCHES_PER_REQUEST = 5;

const PARTY = "CASE WHEN c.direction = 'outgoing' THEN c.to_number ELSE c.from_number END";
/** A meeting still to come: kept, so a calendar event is never left without its booking. ?2 is now. */
const UPCOMING = "(status IN ('pending', 'confirming') OR (status = 'confirmed' AND (ends_at IS NULL OR ends_at >= ?2)))";

export interface PersonDeletion {
  removed: { calls: number; recordings: number; transcripts: number; texts: number; meetings: number };
  kept: { upcomingMeetings: number };
  /** False when the person has more calls than one request removes; ask again to continue. */
  done: boolean;
}

export type PersonDeleteResult = { ok: true; value: PersonDeletion } | { ok: false; step: "r2"; partial: PersonDeletion };

/**
 * Removes everything stored about one number: its calls (both directions) with their recordings (R2 now,
 * Telnyx's copy queued), conversation lines, summaries and voicemail words, its "Save contact" suggestions, its
 * past meetings, and while texting is on its texts. Kept on purpose: the block and voicemail lists (removing a
 * number from them would let it through again), the owner's Google contacts, a meeting still to come, and a
 * STOP opt-out (the law needs it kept). Texting tables are never read while `texts` is false.
 */
export async function deletePerson(deps: { db: D1Database; bucket: R2Bucket; log: Log }, number: string, opts: { texts: boolean }, now: Date = new Date()): Promise<PersonDeleteResult> {
  const db = deps.db;
  const out: PersonDeletion = { removed: { calls: 0, recordings: 0, transcripts: 0, texts: 0, meetings: 0 }, kept: { upcomingMeetings: 0 }, done: false };
  let more = true;
  for (let batch = 0; batch < PERSON_BATCHES_PER_REQUEST && more; batch++) {
    const { results } = await db
      .prepare(
        `SELECT c.call_session_id, c.call_control_id, r.r2_key, r.recording_id,
                CASE WHEN r.call_session_id IS NOT NULL AND r.removed_at IS NULL AND (r.stored_at IS NOT NULL OR r.recording_id IS NOT NULL) THEN 1 ELSE 0 END AS has_recording,
                CASE WHEN c.transcript_removed_at IS NULL AND ${HAS_TRANSCRIPT} THEN 1 ELSE 0 END AS has_transcript
         FROM calls c LEFT JOIN call_recordings r ON r.call_session_id = c.call_session_id
         WHERE ${PARTY} = ?1 ORDER BY c.received_at, c.call_session_id LIMIT ${PERSON_CALLS_PER_BATCH}`,
      )
      .bind(number)
      .all<{ call_session_id: string; call_control_id: string | null; r2_key: string | null; recording_id: string | null; has_recording: number; has_transcript: number }>();
    if (results.length === 0) {
      more = false;
      break;
    }
    try {
      await deps.bucket.delete(audioKeys(results));
    } catch {
      deps.log("person_delete_failed", { step: "r2" });
      return { ok: false, step: "r2", partial: out };
    }
    const list = ids(results.map((r) => r.call_session_id));
    const controls = ids(results.flatMap((r) => (r.call_control_id ? [r.call_control_id] : [])));
    await db.batch([
      ...queueTelnyx(
        db,
        results.flatMap((r) => (r.recording_id && r.has_recording === 1 ? [r.recording_id] : [])),
        now,
      ),
      ...clearTranscriptStatements(db, list),
      db.prepare(`DELETE FROM insights WHERE call_session_id IN ${IN_IDS}`).bind(list),
      db.prepare(`DELETE FROM call_recordings WHERE call_session_id IN ${IN_IDS}`).bind(list),
      db.prepare(`DELETE FROM events WHERE call_session_id IN ${IN_IDS}`).bind(list),
      db.prepare(`DELETE FROM push_sends WHERE event_key IN (SELECT 'message:' || value FROM json_each(?1) UNION ALL SELECT 'voicemail:' || value FROM json_each(?1))`).bind(list),
      db.prepare(`DELETE FROM call_tool_state WHERE call_control_id IN ${IN_IDS}`).bind(controls),
      db.prepare(`DELETE FROM calls WHERE call_session_id IN ${IN_IDS}`).bind(list),
    ]);
    out.removed.calls += results.length;
    out.removed.recordings += results.filter((r) => r.has_recording === 1).length;
    out.removed.transcripts += results.filter((r) => r.has_transcript === 1).length;
    more = results.length === PERSON_CALLS_PER_BATCH;
  }
  if (more) return { ok: true, value: out };

  const nowIso = now.toISOString();
  const statements = [
    db.prepare("DELETE FROM contact_suggestions WHERE phone = ?1").bind(number),
    db.prepare(`DELETE FROM bookings WHERE caller_number = ?1 AND NOT ${UPCOMING}`).bind(number, nowIso),
    db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE caller_number = ?1 AND ${UPCOMING}`).bind(number, nowIso),
  ];
  if (opts.texts) statements.push(db.prepare("DELETE FROM text_messages WHERE other_number = ?1").bind(number));
  const results = await db.batch<{ n: number }>(statements);
  out.removed.meetings = results[1]?.meta.changes ?? 0;
  out.kept.upcomingMeetings = results[2]?.results[0]?.n ?? 0;
  out.removed.texts = opts.texts ? (results[3]?.meta.changes ?? 0) : 0;
  out.done = true;
  deps.log("person_deleted", { calls: out.removed.calls, recordings: out.removed.recordings, transcripts: out.removed.transcripts, texts: out.removed.texts });
  try {
    await recordDay(db, now, { people: 1 }, null);
  } catch {
    deps.log("retention_report_failed", {});
  }
  return { ok: true, value: out };
}

// -- Storage use ------------------------------------------------------------------------------------

export interface StorageView {
  database: { bytes: number | null; backupLimitBytes: number; percentOfBackupLimit: number | null; attention: boolean };
  calls: { count: number; oldest: string | null };
  recordings: { count: number; bytes: number; oldest: string | null };
  transcripts: { count: number; oldest: string | null };
  measuredAt: string;
}

/**
 * How much is stored. The database size is D1's own `meta.size_after` (developers.cloudflare.com/d1/worker-api/
 * return-object/: "the size of the database after the query is successfully applied"), read from the same three
 * queries that count the rows, so it costs one batch. Recording bytes are the sizes stored when each copy was
 * made (call_recordings.size_bytes): R2 is never listed.
 */
export async function readStorage(db: D1Database, backupLimitBytes: number, attentionShare: number, now: Date = new Date()): Promise<StorageView> {
  const results = await db.batch<{ n: number; oldest: string | null; bytes?: number }>([
    db.prepare("SELECT COUNT(*) AS n, MIN(received_at) AS oldest FROM calls"),
    db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(r.size_bytes), 0) AS bytes, MIN(c.received_at) AS oldest
       FROM call_recordings r JOIN calls c ON c.call_session_id = r.call_session_id WHERE r.removed_at IS NULL AND r.stored_at IS NOT NULL`,
    ),
    db.prepare(`SELECT COUNT(*) AS n, MIN(c.received_at) AS oldest FROM calls c WHERE c.transcript_removed_at IS NULL AND ${HAS_TRANSCRIPT}`),
  ]);
  const sizes = results.map((r) => Number((r.meta as { size_after?: unknown }).size_after)).filter((n) => Number.isFinite(n) && n > 0);
  const bytes = sizes.length > 0 ? Math.max(...sizes) : null;
  const row = (i: number) => results[i]?.results[0];
  return {
    database: {
      bytes,
      backupLimitBytes,
      percentOfBackupLimit: bytes === null ? null : Math.round((bytes / backupLimitBytes) * 1000) / 10,
      attention: bytes !== null && bytes >= backupLimitBytes * attentionShare,
    },
    calls: { count: row(0)?.n ?? 0, oldest: row(0)?.oldest ?? null },
    recordings: { count: row(1)?.n ?? 0, bytes: row(1)?.bytes ?? 0, oldest: row(1)?.oldest ?? null },
    transcripts: { count: row(2)?.n ?? 0, oldest: row(2)?.oldest ?? null },
    measuredAt: now.toISOString(),
  };
}
