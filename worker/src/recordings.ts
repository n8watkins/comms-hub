// Copies a call's recording into the R2 bucket RECORDINGS, so it can be played from the call page long
// after Telnyx's own links have expired.
//
// What Telnyx documents (OpenAPI, "Call Recording Saved"): `recording_urls` are valid for 10 minutes;
// afterwards a recording is retrieved through the API (`GET /v2/recordings/{id}`, whose `download_urls`
// hold the files). `public_recording_urls` last as long as the file exists but are only switched on by
// Telnyx support per account. The real events also carry `recording_id`.
//
// The copy runs in the background after the event was answered (see index.ts) and is safe to repeat:
// the R2 key is derived from the call session id, so a second copy overwrites the first with the same
// bytes, and a call whose audio is already stored is skipped. A failed copy leaves its row without
// `stored_at`, and the call page tries again through the API (see retryRecording).

import { isSessionId } from "./links";
import type { TelnyxClient } from "./telnyx";

/** Audio objects live under this prefix, so the lifecycle rule can target it (README). */
export const RECORDING_PREFIX = "recordings/";
/** The call page retries a missing copy at most this often, and this many times. */
export const RETRY_AFTER_MS = 5 * 60 * 1000;
export const MAX_ATTEMPTS = 10;

export interface RecordingDeps {
  db: D1Database;
  bucket: R2Bucket;
  client: TelnyxClient;
  log: (event: string, data?: Record<string, unknown>) => void;
}

export interface RecordingRow {
  call_session_id: string;
  recording_id: string | null;
  r2_key: string | null;
  size_bytes: number | null;
  content_type: string | null;
  stored_at: string | null;
  attempts: number;
  last_attempt_at: string | null;
  /** Set once the retention cleanup removed the audio (retention.ts); such a recording is never copied again. */
  removed_at?: string | null;
  /** The period word that applied ("90d"). */
  removed_after?: string | null;
}

export function recordingKey(sessionId: string, contentType: string): string {
  return `${RECORDING_PREFIX}${sessionId}.${contentType === "audio/wav" ? "wav" : "mp3"}`;
}

const COLUMNS = "call_session_id, recording_id, r2_key, size_bytes, content_type, stored_at, attempts, last_attempt_at, removed_at, removed_after";

export async function getRecording(db: D1Database, sessionId: string): Promise<RecordingRow | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM call_recordings WHERE call_session_id = ?1`).bind(sessionId).first<RecordingRow>();
}

/** Remembers that a recording exists for the call (and its id), before any copy is tried. Safe to repeat. */
export async function noteRecording(db: D1Database, sessionId: string, recordingId: string | null): Promise<void> {
  await db
    .prepare(
      `INSERT INTO call_recordings (call_session_id, recording_id, created_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(call_session_id) DO UPDATE SET recording_id = COALESCE(excluded.recording_id, call_recordings.recording_id)`,
    )
    .bind(sessionId, recordingId, new Date().toISOString())
    .run();
}

export type CopyOutcome = "stored" | "already" | "failed";

/**
 * Copies the recording into R2. `urls` are tried in order (links from the event); when none works and
 * the recording id is known, the API is asked for a download URL. Never throws.
 */
export async function copyRecording(
  deps: RecordingDeps,
  sessionId: string,
  urls: string[],
  recordingId: string | null = null,
): Promise<CopyOutcome> {
  if (!isSessionId(sessionId)) return "failed";
  try {
    await noteRecording(deps.db, sessionId, recordingId);
    const row = await getRecording(deps.db, sessionId);
    // Removed by the retention cleanup: the owner chose not to keep it, so it is never fetched again.
    if (row?.removed_at) return "failed";
    if (row?.stored_at && row.r2_key && (await deps.bucket.head(row.r2_key))) return "already";

    await deps.db
      .prepare("UPDATE call_recordings SET attempts = attempts + 1, last_attempt_at = ?2 WHERE call_session_id = ?1")
      .bind(sessionId, new Date().toISOString())
      .run();

    const errors: string[] = [];
    const candidates = [...urls];
    let file: Awaited<ReturnType<TelnyxClient["downloadRecording"]>> | null = null;
    let apiTried = false;
    for (;;) {
      const url = candidates.shift();
      if (url === undefined) {
        const id = row?.recording_id ?? recordingId;
        if (apiTried || !id) break;
        apiTried = true;
        try {
          const found = await deps.client.recordingDownloadUrl(id);
          if (found) candidates.push(found);
          else errors.push("api: no download url");
        } catch (error) {
          errors.push(`api: ${String(error)}`);
        }
        continue;
      }
      try {
        file = await deps.client.downloadRecording(url);
        break;
      } catch (error) {
        errors.push(String(error));
      }
    }

    if (!file) {
      await markFailed(deps, sessionId, errors.join("; ") || "no recording url");
      return "failed";
    }
    const key = recordingKey(sessionId, file.contentType);
    await deps.bucket.put(key, file.bytes, {
      httpMetadata: { contentType: file.contentType },
      customMetadata: { callSessionId: sessionId },
    });
    await deps.db
      .prepare(
        `UPDATE call_recordings SET r2_key = ?2, size_bytes = ?3, content_type = ?4, stored_at = ?5, last_error = NULL
         WHERE call_session_id = ?1`,
      )
      .bind(sessionId, key, file.bytes.byteLength, file.contentType, new Date().toISOString())
      .run();
    deps.log("recording_stored", { sessionId, bytes: file.bytes.byteLength });
    return "stored";
  } catch (error) {
    deps.log("recording_copy_error", { sessionId, message: String(error) });
    await markFailed(deps, sessionId, String(error)).catch(() => undefined);
    return "failed";
  }
}

async function markFailed(deps: RecordingDeps, sessionId: string, message: string): Promise<void> {
  deps.log("recording_copy_failed", { sessionId, message });
  await deps.db
    .prepare("UPDATE call_recordings SET last_error = ?2 WHERE call_session_id = ?1")
    .bind(sessionId, message.slice(0, 300))
    .run();
}

/**
 * True when a call page view should try to recover a recording whose copy failed: the call has a
 * recording id, nothing stored, the last try was a while ago and the tries are not used up.
 */
export function needsRetry(row: RecordingRow | null, now: Date = new Date()): boolean {
  if (!row || row.removed_at || row.stored_at || !row.recording_id || row.attempts >= MAX_ATTEMPTS) return false;
  if (!row.last_attempt_at) return true;
  return now.getTime() - Date.parse(row.last_attempt_at) >= RETRY_AFTER_MS;
}
