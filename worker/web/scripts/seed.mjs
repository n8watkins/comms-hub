// Turns the fictional dataset into SQL for a local D1 database and WAV files for a local R2 bucket.
// Used by the end-to-end server (e2e/server.mjs). Only ever runs against local state.

import { createHash } from "node:crypto";
import { BLOCKED, CALLS, DEVICES, LINE } from "./dataset.mjs";
import { fakeVoiceWav } from "./wav.mjs";

/** @param {unknown} v */
function sql(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** @param {Date} now @param {number} minutes */
const at = (now, minutes) => new Date(now.getTime() - minutes * 60_000).toISOString();

/**
 * @param {Date} now
 * @param {{ deviceToken?: string }} opts
 * @returns {{ sql: string, recordings: Array<{ key: string, wav: Buffer }> }}
 */
export function buildSeed(now, opts = {}) {
  const out = [];
  const recordings = [];
  for (const [index, c] of CALLS.entries()) {
    const start = at(now, c.minutesAgo);
    // Calls ring a few seconds before they are answered (the assistant picks up after one or two rings).
    const ring = 3 + (index % 4) * 2;
    const answered = c.route === "blocked" || (c.route === "voicemail" && !c.recordingSecs && c.duration < 10) ? null : new Date(Date.parse(start) + ring * 1000).toISOString();
    const ended = new Date(Date.parse(start) + c.duration * 1000).toISOString();
    out.push(
      `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, direction, started_at, received_at, screening, route,
         fallback_reason, status, answered_at, ended_at, duration_secs, recording_secs, caller_name, updated_at)
       VALUES (${[c.id, `v3:${c.id}`, c.from, LINE, "incoming", start, start, c.screening ?? "clear", c.route, c.fallback ?? null, "completed", answered, ended, c.duration, c.recordingSecs ?? null, c.callerName ?? null, ended].map(sql).join(", ")});`,
    );
    if (c.summary) {
      out.push(
        `INSERT INTO insights (conversation_id, call_session_id, matched_by, summary_json, received_at, ended_by)
         VALUES (${[`conv-${c.id}`, c.id, "id", JSON.stringify(c.summary), ended, c.summary.ended_by ?? null].map(sql).join(", ")});`,
      );
      for (const flag of /** @type {string[]} */ (c.summary.flags ?? [])) {
        out.push(`INSERT INTO insight_flags (conversation_id, flag) VALUES (${sql(`conv-${c.id}`)}, ${sql(flag)});`);
      }
    }
    for (const [seq, [role, text, sec]] of (c.transcript ?? []).entries()) {
      out.push(
        `INSERT INTO transcript_messages (call_session_id, seq, role, content, sent_at)
         VALUES (${[c.id, seq, role, text, new Date(Date.parse(start) + sec * 1000).toISOString()].map(sql).join(", ")});`,
      );
    }
    if (c.recordingSecs) {
      const key = `recordings/${c.id}.wav`;
      const wav = fakeVoiceWav(c.recordingSecs, index + 1);
      recordings.push({ key, wav });
      out.push(
        `INSERT INTO call_recordings (call_session_id, recording_id, r2_key, size_bytes, content_type, stored_at, attempts, created_at)
         VALUES (${[c.id, `rec-${c.id}`, key, wav.byteLength, "audio/wav", ended, 1, ended].map(sql).join(", ")});`,
      );
    }
  }
  for (const b of BLOCKED) {
    out.push(`INSERT INTO blocked_numbers (number, note, created_at) VALUES (${[b.number, b.note, at(now, b.minutesAgo)].map(sql).join(", ")});`);
  }
  for (const d of DEVICES) {
    // The demo device's token is random and thrown away: only its hash is stored, as in real use.
    const hash = createHash("sha256").update(`unused-${d.id}-${now.getTime()}`).digest("hex");
    out.push(
      `INSERT INTO device_tokens (id, name, token_hash, prefix, created_at, last_used_at)
       VALUES (${[d.id, d.name, hash, d.prefix, at(now, d.minutesAgo), at(now, d.lastUsedMinutesAgo)].map(sql).join(", ")});`,
    );
  }
  if (opts.deviceToken) {
    const hash = createHash("sha256").update(opts.deviceToken).digest("hex");
    out.push(`INSERT INTO device_tokens (id, name, token_hash, prefix, created_at) VALUES ('e2eDevice01', 'Test runner', ${sql(hash)}, 'chd_e2e000', ${sql(at(now, 1))});`);
  }
  out.push(`INSERT INTO events (event_id, event_type, call_session_id, occurred_at, received_at, payload_keys) VALUES ('evt-demo-1', 'call.hangup', ${sql(CALLS[0]?.id)}, ${sql(at(now, 10))}, ${sql(at(now, 10))}, '');`);
  return { sql: out.join("\n"), recordings };
}
