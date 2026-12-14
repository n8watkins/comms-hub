// GET /health/deep: an authenticated check that the Worker can really do its job.
// The safety-net Worker (failover/) calls it every five minutes. The answer holds one boolean per
// check and never a secret value. The bearer token is HEALTH_TOKEN.

import { readMeetingRules } from "./google/config";
import { limitConfigValid } from "./limits";
import { parseServiceAccount } from "./push/fcm";
import { ringConfigValid } from "./ring";
import { transcriptionOn } from "./transcribe";
import { textingOn } from "./texting/config";

const encoder = new TextEncoder();

const REQUIRED_SECRETS = ["TELNYX_PUBLIC_KEY", "TELNYX_API_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM", "LINK_SECRET", "HEALTH_TOKEN"] as const;

/** One query per migration that fails until that migration is applied. Add a line with each new migration. */
export const MIGRATION_PROBES = [
  "SELECT 1 FROM blocked_numbers, limit_alerts LIMIT 1", // 0002
  "SELECT caller_name FROM calls LIMIT 1", // 0003
  "SELECT 1 FROM transcript_messages, call_recordings LIMIT 1", // 0003
  "SELECT app_ring_secs, human_leg_control_id FROM calls LIMIT 1", // 0004
  "SELECT 1 FROM bookings, contacts_cache, call_tool_state LIMIT 1", // 0005
  "SELECT ended_by FROM insights LIMIT 1", // 0006
  "SELECT 1 FROM insight_flags LIMIT 1", // 0006
  "SELECT 1 FROM device_tokens LIMIT 1", // 0007
  "SELECT 1 FROM voicemail_numbers LIMIT 1", // 0008
  "SELECT caller_attestation, caller_attestation_validated FROM calls LIMIT 1", // 0008
  "SELECT job_title, callback_phone FROM contact_suggestions LIMIT 1", // 0008
  "SELECT voicemail_transcript, voicemail_transcript_status, voicemail_transcript_at FROM calls LIMIT 1", // 0009
  "SELECT seen_at FROM calls LIMIT 1", // 0010
  "SELECT day_key, claimed_at, sent_at, window_start, window_end, call_count FROM call_digests LIMIT 1", // 0011
  "SELECT nonce_hash, expires_at FROM google_nonces LIMIT 1", // 0012
  "SELECT version_code, r2_key FROM app_builds LIMIT 1", // 0013
  "SELECT day_key, status, attempts, object_key, error_code, alerted_at FROM db_backups LIMIT 1", // 0014
  "SELECT day_key, status, attempts, balance_cents, error_code, alerted_at FROM balance_checks LIMIT 1", // 0015
  "SELECT opened_day, emailed_at, closed_day FROM balance_alerts LIMIT 1", // 0015
  "SELECT take_all, schedule, updated_at FROM owner_settings LIMIT 1", // 0016
  "SELECT push_token, push_token_at FROM device_tokens LIMIT 1", // 0017
  "SELECT event_key, claimed_at, sent_at FROM push_sends LIMIT 1", // 0017
  "SELECT rescheduled_at FROM bookings LIMIT 1", // 0019 (also widens bookings.status to take 'cancelled')
  "SELECT calendar_id FROM bookings LIMIT 1", // 0020
  "SELECT assistant_started_at FROM calls LIMIT 1", // 0022
  "SELECT r.removed_at, c.transcript_removed_at FROM call_recordings r, calls c LIMIT 1", // 0023
  "SELECT 1 FROM retention_settings, recording_deletes, retention_days, storage_alerts LIMIT 1", // 0023
  "SELECT l.id, s.line_id, c.line_id, b.line_id, cs.line_id FROM lines l, line_settings s, calls c, bookings b, contact_suggestions cs LIMIT 1", // 0024
] as const;

/**
 * Texting's migration (0021), checked only while TEXTING is "on": texting is switched off, and 0021 is
 * applied when it is switched on, so a Worker without it is healthy until then.
 */
export const TEXTING_PROBES = ["SELECT telnyx_id, status_rank, idempotency_key FROM text_messages LIMIT 1", "SELECT number, keyword FROM text_opt_outs LIMIT 1"] as const; // 0021

/** Compares two strings in constant time by comparing their SHA-256 digests. */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(da, db);
}

async function isAuthorized(request: Request, token: string): Promise<boolean> {
  if (token.length === 0) return false;
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/.exec(header);
  return match !== null && (await sameSecret(match[1] ?? "", token));
}

async function tryQuery(db: D1Database, sql: string): Promise<boolean> {
  try {
    await db.prepare(sql).first();
    return true;
  } catch {
    return false;
  }
}

export async function handleDeepHealth(request: Request, env: Env): Promise<Response> {
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (request.method !== "GET") return new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers });
  if (!(await isAuthorized(request, env.HEALTH_TOKEN))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers });
  }
  const checks: Record<string, boolean> = {
    d1: await tryQuery(env.DB, "SELECT 1"),
    // Every migration is applied: one probe per migration, for a table or column it adds.
    migrations: (await Promise.all([...MIGRATION_PROBES, ...(textingOn(env) ? TEXTING_PROBES : [])].map((sql) => tryQuery(env.DB, sql)))).every(Boolean),
    email_binding: typeof (env.EMAIL as { send?: unknown } | undefined)?.send === "function",
    limits_config: limitConfigValid(env),
    // Human-first routing: the variables are usable and the mode's phones have their secrets.
    ring_config: ringConfigValid(env),
    // Voicemail transcripts: off, or on with the Workers AI binding present.
    transcription_config: !transcriptionOn(env.VOICEMAIL_TRANSCRIPTION) || typeof (env.AI as { run?: unknown } | undefined)?.run === "function",
  };
  for (const name of REQUIRED_SECRETS) checks[name] = typeof env[name] === "string" && env[name].length > 0;
  const ok = Object.values(checks).every(Boolean);
  // Phone notifications are optional: reported, never part of `ok`, so the failover Worker ignores them.
  checks.push_config = parseServiceAccount(env.FCM_SERVICE_ACCOUNT) !== null;
  // How many calendars count as busy (the events calendar plus the listed ones): a count, never an id.
  const busyCalendars = readMeetingRules(env).busyCalendarIds.length;
  return new Response(JSON.stringify({ ok, checks, busy_calendars: busyCalendars }), { status: ok ? 200 : 503, headers });
}
