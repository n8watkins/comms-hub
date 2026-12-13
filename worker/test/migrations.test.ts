// The D1 migrations, applied one by one to a database of their own (MIGRATION_DB in vitest.config.ts).
// 0002 and 0004 both rebuild the calls table to widen its route CHECK; these tests prove that rows and
// every column survive both rebuilds, on an empty database and on one that already holds real rows.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { MIGRATION_PROBES, TEXTING_PROBES } from "../src/health";

interface Migration {
  name: string;
  queries: string[];
}

const db = (env as unknown as { MIGRATION_DB: D1Database }).MIGRATION_DB;
const migrations = (env as unknown as { TEST_MIGRATIONS: Migration[] }).TEST_MIGRATIONS;

const NAMES = [
  "0001_init.sql",
  "0002_guardrails.sql",
  "0003_transcripts_recordings.sql",
  "0004_ring_human_first.sql",
  "0005_contacts_calendar.sql",
  "0006_call_flags.sql",
  "0007_device_tokens.sql",
  "0008_voicemail_list_caller_checks.sql",
  "0009_voicemail_transcript.sql",
  "0010_call_seen.sql",
  "0011_call_digests.sql",
  "0012_google_nonces.sql",
  "0013_app_builds.sql",
  "0014_db_backups.sql",
  "0015_balance_checks.sql",
  "0016_owner_settings.sql",
  "0017_push_notifications.sql",
  // There is no 0018: the number was set aside for work that ended up needing no migration. The numbers only have to rise.
  "0019_booking_cancelled.sql",
  "0020_booking_calendar.sql",
  "0021_texting.sql",
  "0022_assistant_started.sql",
  "0023_retention.sql",
];

async function apply(name: string): Promise<void> {
  const migration = migrations.find((m) => m.name === name);
  if (!migration) throw new Error(`no migration ${name}`);
  await db.batch(migration.queries.map((q) => db.prepare(q)));
}

async function tables(): Promise<string[]> {
  const rows = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all<{ name: string }>();
  return rows.results.map((r) => r.name);
}

async function columns(table: string): Promise<string[]> {
  const rows = await db.prepare(`SELECT name FROM pragma_table_info('${table}') ORDER BY cid`).all<{ name: string }>();
  return rows.results.map((r) => r.name);
}

async function indexes(table: string): Promise<string[]> {
  const rows = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?1 AND name NOT LIKE 'sqlite_%' ORDER BY name`).bind(table).all<{ name: string }>();
  return rows.results.map((r) => r.name);
}

/** One calls row with a distinct, valid value in every column the table has right now. */
async function fullRow(id: string, route: string): Promise<Record<string, unknown>> {
  const row: Record<string, unknown> = {};
  for (const name of await columns("calls")) {
    if (name === "call_session_id") row[name] = id;
    else if (name === "route") row[name] = route;
    else if (name === "screening") row[name] = "flagged";
    else if (name === "status") row[name] = "completed";
    else if (name === "answered_by") row[name] = "app";
    else if (name === "voicemail_transcript_status") row[name] = "ready";
    else if (name.endsWith("_secs")) row[name] = name.length + 100;
    else row[name] = `${id}:${name}`;
  }
  const names = Object.keys(row);
  await db
    .prepare(`INSERT INTO calls (${names.join(", ")}) VALUES (${names.map((_, i) => `?${i + 1}`).join(", ")})`)
    .bind(...names.map((n) => row[n]))
    .run();
  return row;
}

async function readRow(id: string): Promise<Record<string, unknown> | null> {
  return db.prepare("SELECT * FROM calls WHERE call_session_id = ?1").bind(id).first<Record<string, unknown>>();
}

beforeEach(async () => {
  // Start from an empty database every time.
  const existing = await tables();
  if (existing.length > 0) await db.batch(existing.map((t) => db.prepare(`DROP TABLE IF EXISTS "${t}"`)));
});

describe("migrations", () => {
  it("are exactly the known list, in order", () => {
    expect(migrations.map((m) => m.name)).toEqual(NAMES);
    const numbers = migrations.map((m) => Number(m.name.slice(0, 4)));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("apply in order on an empty database", async () => {
    for (const name of NAMES) await apply(name);
    expect(await tables()).toEqual(
      [
        "app_builds",
        "blocked_numbers",
        "balance_alerts",
        "balance_checks",
        "bookings",
        "call_digests",
        "call_recordings",
        "call_tool_state",
        "db_backups",
        "calls",
        "contact_suggestions",
        "contacts_cache",
        "device_tokens",
        "events",
        "google_nonces",
        "google_state",
        "insight_flags",
        "insights",
        "limit_alerts",
        "oauth_states",
        "owner_settings",
        "push_sends",
        "recording_deletes",
        "retention_days",
        "retention_settings",
        "storage_alerts",
        "text_messages",
        "text_opt_outs",
        "transcript_messages",
        "voicemail_numbers",
      ].sort(),
    );
    expect(await columns("calls")).toEqual(
      expect.arrayContaining(["caller_name", "voicemail_claimed_at", "voicemail_emailed_at", "answered_by", "app_ring_secs", "cell_ring_secs", "human_leg_control_id"]),
    );
    expect(await columns("insights")).toContain("ended_by");
    expect(await columns("calls")).toEqual(expect.arrayContaining(["caller_attestation", "caller_attestation_validated"]));
    expect(await columns("contact_suggestions")).toEqual(expect.arrayContaining(["job_title", "callback_phone"]));
    expect(await columns("calls")).toEqual(expect.arrayContaining(["voicemail_transcript", "voicemail_transcript_status", "voicemail_transcript_at"]));
    expect(await indexes("calls")).toEqual(["calls_assistant_started_at", "calls_control_id", "calls_conversation_id", "calls_from_number", "calls_received_at"]);
    expect(await columns("calls")).toContain("assistant_started_at");
    expect(await columns("call_digests")).toEqual(["day_key", "claimed_at", "sent_at", "window_start", "window_end", "call_count"]);
    expect(await columns("device_tokens")).toEqual(expect.arrayContaining(["push_token", "push_token_at"]));
    expect(await columns("push_sends")).toEqual(["event_key", "claimed_at", "sent_at"]);
    expect(await indexes("text_messages")).toEqual(["text_messages_created", "text_messages_number", "text_messages_unread"]);
    expect(await columns("bookings")).toEqual(expect.arrayContaining(["event_id", "email_sent_at", "rescheduled_at"]));
    expect(await indexes("bookings")).toEqual(["bookings_call", "bookings_status_expiry"]);
  });

  it("0019 keeps every booking row and lets a booking be cancelled", async () => {
    for (const name of NAMES.slice(0, NAMES.indexOf("0019_booking_cancelled.sql"))) await apply(name);
    const insert = (id: string, status: string) =>
      db
        .prepare(
          "INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, created_at, expires_at, decided_at, email_sent_at) VALUES (?1, ?2, 'call', 's', 'e', '+15555550100', 'cc', 'Avery Sample', 'a@example.test', 1, 'why', 'ev', 'c', 'x', 'd', 'm')",
        )
        .bind(id, status);
    await db.batch([insert("b1", "confirmed"), insert("b2", "pending")]);
    await expect(db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = 'b1'").run()).rejects.toThrow(/CHECK/);
    await apply("0019_booking_cancelled.sql");
    const rows = await db.prepare("SELECT id, status, event_id, guest_email, email_sent_at, decided_at, rescheduled_at FROM bookings ORDER BY id").all();
    expect(rows.results).toEqual([
      { id: "b1", status: "confirmed", event_id: "ev", guest_email: "a@example.test", email_sent_at: "m", decided_at: "d", rescheduled_at: null },
      { id: "b2", status: "pending", event_id: "ev", guest_email: "a@example.test", email_sent_at: "m", decided_at: "d", rescheduled_at: null },
    ]);
    await db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = 'b1'").run();
    await expect(db.prepare("UPDATE bookings SET status = 'gone' WHERE id = 'b1'").run()).rejects.toThrow(/CHECK/);
  });

  it("0020 adds the booking's calendar and leaves existing rows with none", async () => {
    for (const name of NAMES.slice(0, NAMES.indexOf("0020_booking_calendar.sql"))) await apply(name);
    await db
      .prepare(
        "INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email, email_is_new, reason, event_id, created_at) VALUES ('b1', 'confirmed', 'call', 's', 'e', '+15555550100', 'cc', 'Avery Sample', 'a@example.test', 1, 'why', 'ev', 'c')",
      )
      .run();
    await apply("0020_booking_calendar.sql");
    expect(await columns("bookings")).toContain("calendar_id");
    expect(await db.prepare("SELECT id, event_id, calendar_id FROM bookings").all()).toMatchObject({ results: [{ id: "b1", event_id: "ev", calendar_id: null }] });
  });

  it("0021 stores a text once per Telnyx id and keeps statuses and directions to their values", async () => {
    for (const name of NAMES) await apply(name);
    const insert = (id: string, telnyxId: string | null, direction = "incoming", status = "received") =>
      db
        .prepare("INSERT INTO text_messages (id, telnyx_id, direction, other_number, body, status, created_at) VALUES (?1, ?2, ?3, '+15555550123', 'Hi', ?4, '2026-12-13T10:00:00.000Z')")
        .bind(id, telnyxId, direction, status)
        .run();
    await insert("t1", "tx-1");
    await expect(insert("t2", "tx-1")).rejects.toThrow(/UNIQUE/);
    // Outgoing texts not yet accepted by Telnyx have no id; any number of them may exist.
    await insert("t3", null, "outgoing", "sending");
    await insert("t4", null, "outgoing", "sending");
    await expect(insert("t5", "tx-5", "sideways")).rejects.toThrow(/CHECK/);
    await expect(insert("t6", "tx-6", "outgoing", "lost")).rejects.toThrow(/CHECK/);
    expect(await db.prepare("SELECT media_count, status_rank, read_at FROM text_messages WHERE id = 't1'").first()).toEqual({ media_count: 0, status_rank: 0, read_at: null });
    await db.prepare("INSERT INTO text_opt_outs (number, keyword, opted_out_at) VALUES ('+15555550123', 'STOP', 'x')").run();
    await expect(db.prepare("INSERT INTO text_opt_outs (number, keyword, opted_out_at) VALUES ('+15555550123', 'STOP', 'y')").run()).rejects.toThrow(/UNIQUE|PRIMARY/);
  });

  it("0023 needs none of texting's tables, keeps every row and takes only known periods", async () => {
    // The live database may not have 0018 to 0021; 0023 must apply on top of 0017 alone.
    for (const name of NAMES.slice(0, NAMES.indexOf("0019_booking_cancelled.sql"))) await apply(name);
    const call = await fullRow("s-kept", "voicemail");
    await db.prepare("INSERT INTO call_recordings (call_session_id, recording_id, created_at) VALUES ('s-kept', 'rec-1', 'c')").run();
    await apply("0023_retention.sql");
    expect((await readRow("s-kept"))?.call_session_id).toBe(call.call_session_id);
    expect(await db.prepare("SELECT removed_at, removed_after FROM call_recordings").first()).toEqual({ removed_at: null, removed_after: null });
    expect(await db.prepare("SELECT transcript_removed_at, transcript_removed_after FROM calls").first()).toEqual({ transcript_removed_at: null, transcript_removed_after: null });
    // No row means nothing was chosen.
    expect(await db.prepare("SELECT COUNT(*) AS n FROM retention_settings").first<number>("n")).toBe(0);
    await db.prepare("INSERT INTO retention_settings (id, recordings, transcripts, updated_at) VALUES (1, '90d', 'forever', 'u')").run();
    await expect(db.prepare("UPDATE retention_settings SET recordings = '7d'").run()).rejects.toThrow(/CHECK/);
    await expect(db.prepare("INSERT INTO retention_settings (id, recordings, transcripts, updated_at) VALUES (2, '90d', '1y', 'u')").run()).rejects.toThrow(/CHECK/);
    expect(await indexes("events")).toEqual(expect.arrayContaining(["events_received_at"]));
  });

  it("are each detected by the deep health check, which fails until the last one is applied", async () => {
    // The texting probes run only while TEXTING is on (src/health.ts); here they are checked with the rest.
    const probes = [...MIGRATION_PROBES, ...TEXTING_PROBES];
    const probesPass = async () => (await Promise.all(probes.map((sql) => db.prepare(sql).first().then(() => true, () => false)))).every(Boolean);
    for (const name of NAMES) {
      expect([name, await probesPass()]).toEqual([name, false]);
      await apply(name);
    }
    expect(await probesPass()).toBe(true);
  });

  it("keep every row and column of a live database through both rebuilds of the calls table", async () => {
    // The live database: 0001 with real rows.
    await apply("0001_init.sql");
    const assistant = await fullRow("s-assistant", "assistant");
    const voicemail = await fullRow("s-voicemail", "voicemail");
    await db.batch([
      db.prepare("INSERT INTO events (event_id, event_type, call_session_id, occurred_at, received_at, payload_keys) VALUES ('e1', 'call.initiated', 's-assistant', 'o', 'r', 'from,to')"),
      db.prepare("INSERT INTO insights (conversation_id, call_session_id, matched_by, insight_group_id, summary_json, received_at, email_claimed_at, emailed_at) VALUES ('c1', 's-assistant', 'id', 'g', '{}', 'r', 'cl', 'em')"),
    ]);

    // 0002 rebuilds calls (route gains 'blocked'); a row written in between has every 0002 column.
    await apply("0002_guardrails.sql");
    const blocked = await fullRow("s-blocked", "blocked");
    await db.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES ('+15555550100', 'n', 'c')").run();

    // 0003 adds columns; a row written in between has them filled.
    await apply("0003_transcripts_recordings.sql");
    const withName = await fullRow("s-named", "assistant");
    expect(withName.caller_name).toBe("s-named:caller_name");

    // 0004 rebuilds calls again (route gains 'human'), then 0005 and 0006.
    await apply("0004_ring_human_first.sql");
    await apply("0005_contacts_calendar.sql");
    await apply("0006_call_flags.sql");
    await apply("0007_device_tokens.sql");
    await apply("0008_voicemail_list_caller_checks.sql");
    await apply("0009_voicemail_transcript.sql");
    await apply("0010_call_seen.sql");
    await apply("0011_call_digests.sql");
    await apply("0012_google_nonces.sql");
    await apply("0013_app_builds.sql");
    await apply("0014_db_backups.sql");
    await apply("0015_balance_checks.sql");
    await apply("0016_owner_settings.sql");
    await apply("0017_push_notifications.sql");

    const later = [
      "answered_by",
      "app_ring_secs",
      "cell_ring_secs",
      "human_leg_control_id",
      "caller_attestation",
      "caller_attestation_validated",
      "voicemail_transcript",
      "voicemail_transcript_status",
      "voicemail_transcript_at",
    ];
    for (const before of [assistant, voicemail, blocked, withName]) {
      const after = await readRow(String(before.call_session_id));
      expect(after).not.toBeNull();
      // Every column the row had is unchanged...
      for (const [name, value] of Object.entries(before)) expect([name, after?.[name]]).toEqual([name, value]);
      // ...and the columns added later exist and are empty.
      for (const name of later) expect([name, after?.[name]]).toEqual([name, null]);
      // 0010: every call stored before it counts as seen, at the time it arrived.
      expect(after?.seen_at).toBe(before.received_at);
    }
    // Rows that predate 0003 have its columns, empty.
    expect((await readRow("s-assistant"))?.caller_name).toBeNull();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM calls").first<number>("n")).toBe(4);
    expect(await db.prepare("SELECT event_type FROM events WHERE event_id = 'e1'").first<string>("event_type")).toBe("call.initiated");
    expect(await db.prepare("SELECT emailed_at, ended_by FROM insights WHERE conversation_id = 'c1'").first()).toEqual({ emailed_at: "em", ended_by: null });
    expect(await db.prepare("SELECT note FROM blocked_numbers").first<string>("note")).toBe("n");
    // 0008: the voicemail list starts empty and keeps one row per number.
    expect(await db.prepare("SELECT COUNT(*) AS n FROM voicemail_numbers").first<number>("n")).toBe(0);
    await db.prepare("INSERT INTO voicemail_numbers (number, note, created_at) VALUES ('+15555550101', 'n', 'c')").run();
    await expect(db.prepare("INSERT INTO voicemail_numbers (number, note, created_at) VALUES ('+15555550101', 'n', 'c')").run()).rejects.toThrow(/UNIQUE|PRIMARY/);
    expect(await indexes("calls")).toEqual(["calls_control_id", "calls_conversation_id", "calls_from_number", "calls_received_at"]);

    // The new route and its columns work, and the CHECK constraints still hold.
    const human = await fullRow("s-human", "human");
    expect((await readRow("s-human"))?.answered_by).toBe(human.answered_by);
    await db.prepare("UPDATE calls SET answered_by = 'cell' WHERE call_session_id = 's-human'").run();
    await expect(db.prepare("UPDATE calls SET route = 'other' WHERE call_session_id = 's-human'").run()).rejects.toThrow(/CHECK/);
    await expect(db.prepare("UPDATE calls SET answered_by = 'desk' WHERE call_session_id = 's-human'").run()).rejects.toThrow(/CHECK/);
    // 0009: the transcript status takes only its four values.
    for (const status of ["pending", "ready", "empty", "failed"]) {
      await db.prepare("UPDATE calls SET voicemail_transcript_status = ?1 WHERE call_session_id = 's-human'").bind(status).run();
    }
    await expect(db.prepare("UPDATE calls SET voicemail_transcript_status = 'done' WHERE call_session_id = 's-human'").run()).rejects.toThrow(/CHECK/);
    // 0011: the daily list starts empty, and a day can be claimed only once.
    expect(await db.prepare("SELECT COUNT(*) AS n FROM call_digests").first<number>("n")).toBe(0);
    expect((await db.prepare("INSERT OR IGNORE INTO call_digests (day_key, claimed_at) VALUES ('2026-12-08', 'c')").run()).meta.changes).toBe(1);
    expect((await db.prepare("INSERT OR IGNORE INTO call_digests (day_key, claimed_at) VALUES ('2026-12-08', 'c')").run()).meta.changes).toBe(0);
  });
});
