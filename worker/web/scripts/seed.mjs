// Turns the fictional dataset into SQL for a local D1 database and WAV files for a local R2 bucket.
// Used by the end-to-end server (e2e/server.mjs). Only ever runs against local state.

import { createHash } from "node:crypto";
import { BLOCKED, CALLS, DEVICES, LINE } from "./dataset.mjs";

/**
 * What the owner API adds to the calls (migrations 0005 to 0010): contacts, a meeting hold, a Save
 * contact suggestion, the carrier's verdict and a voicemail's words. Fictional, like the rest.
 */
const EXTRAS = {
  calls: [
    { id: "demo-0001-recruiter", attestation: "A" },
    { id: "demo-0002-voicemail", transcript: "Hi, it is Dana. Call me back about the website when you can. Thanks." },
  ],
  contacts: [{ phone: "+19495550121", resource: "people/demo-marco", name: "Marco Example", organization: "Example Co", personal: false }],
  bookings: [
    { id: "bk-e2e-1", status: "pending", kind: "call", callId: "demo-0001-recruiter", startsInHours: 50, guestName: "Priya Sample", guestEmail: "priya@example.test", reason: "Screening call about a contract role" },
  ],
  suggestions: [{ id: "sg-e2e-1", callId: "demo-0008-meetup", name: "Jordan Placeholder", organization: "Example Meetup" }],
};
import { fakeVoiceWav } from "./wav.mjs";

/** The made-up number of the second line (Second line). */
const SECOND_LINE = "+15555550198";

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
  // Every call is seen except two, so the new marks have something to show.
  out.push(`UPDATE calls SET seen_at = received_at WHERE call_session_id NOT IN ('demo-0002-voicemail', 'demo-0004-missed');`);
  for (const e of EXTRAS.calls) {
    out.push(
      `UPDATE calls SET caller_attestation = ${sql(e.attestation ?? null)}, caller_attestation_validated = ${sql(e.attestation ? 1 : null)},
         voicemail_transcript = ${sql(e.transcript ?? null)}, voicemail_transcript_status = ${sql(e.transcript ? "ready" : null)}, voicemail_transcript_at = ${sql(e.transcript ? at(now, 1) : null)}
       WHERE call_session_id = ${sql(e.id)};`,
    );
  }
  for (const c of EXTRAS.contacts) {
    out.push(
      `INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at)
       VALUES (${[c.phone, c.resource, c.name, c.name.split(" ")[0], c.organization, null, c.personal ? 1 : 0, at(now, 30)].map(sql).join(", ")});`,
    );
  }
  for (const b of EXTRAS.bookings) {
    const call = CALLS.find((c) => c.id === b.callId);
    const start = new Date(now.getTime() + b.startsInHours * 3_600_000);
    out.push(
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, created_at, expires_at)
       VALUES (${[b.id, b.status, b.kind, start.toISOString(), new Date(start.getTime() + 30 * 60_000).toISOString(), call?.from ?? null, `v3:${b.callId}`, b.guestName, b.guestEmail, 1, b.reason, null, at(now, call?.minutesAgo ?? 0), new Date(now.getTime() + 20 * 3_600_000).toISOString()].map(sql).join(", ")});`,
    );
  }
  for (const s of EXTRAS.suggestions) {
    const call = CALLS.find((c) => c.id === s.callId);
    if (!call) continue;
    // Made when the summary email went out, a minute after the call.
    out.push(
      `INSERT INTO contact_suggestions (id, kind, phone, name, organization, email, resource_name, status, created_at, job_title, callback_phone)
       VALUES (${[s.id, "new", call.from, s.name, s.organization, null, null, "open", at(now, call.minutesAgo - 1), null, null].map(sql).join(", ")});`,
    );
  }
  // The default line with a made-up name and the generic icon (migration 0024 gives it the first deployment's), and a
  // second line with two of the calls on it, so every screen shows lines.
  out.push("UPDATE lines SET name = 'My line', icon = 'default', chip_bg = '#0b5e5a' WHERE is_default = 1;");
  out.push(
    `INSERT INTO lines (id, name, number, is_default, position, icon, chip_bg, chip_fg, assistant_id, created_at, updated_at)
     VALUES ('second', 'Second line', ${sql(SECOND_LINE)}, 0, 1, 'default', '#0b5e5a', '#ffffff', 'assistant-e2e-second', ${sql(at(now, 60 * 24))}, ${sql(at(now, 60 * 24))});`,
  );
  out.push(
    `UPDATE calls SET line_id = 'second', to_number = ${sql(SECOND_LINE)} WHERE call_session_id IN ('demo-0006-client', 'demo-0011-collab');`,
  );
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
