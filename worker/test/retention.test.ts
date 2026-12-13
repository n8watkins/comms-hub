// Retention and storage (src/retention.ts): nothing goes until the owner chooses, the preview counts what the
// cleanup then removes, the cutoff is whole Los Angeles days across clock changes, the work is bounded and
// resumable, a failed delete is retried, one person's data can be removed, and the storage view and settings
// routes answer as documented. Fake data only (Alex Example, 555-01xx).

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  LOG_KEEP_DAYS,
  RECORDINGS_PER_RUN,
  TELNYX_RETRY_AFTER_MS,
  cutoffFor,
  deletePerson,
  previewRetention,
  readRetention,
  readStorage,
  runRetention,
  writeRetention,
  type Period,
  type RetentionDeps,
} from "../src/retention";
import { BACKUP_WARN_SHARE, MAX_DB_BYTES, warnIfNearCeiling, type AlertEmail } from "../src/backup";
import { needsRetry, getRecording, copyRecording } from "../src/recordings";
import { createTelnyxClient, TelnyxCommandError, type TelnyxClient } from "../src/telnyx";
import { makeHarness, seedCall } from "./api-helpers";
import { FakeTelnyx, TEST_LINK_SECRET, resetDb } from "./helpers";
import { buildCallLink } from "../src/links";

// Sunday Dec 13 2026, 12:00 in Los Angeles (PST, UTC-8).
const NOW = new Date("2026-12-13T20:00:00.000Z");
const daysAgo = (n: number, from: Date = NOW): string => new Date(from.getTime() - n * 86_400_000).toISOString();

let logged: Array<{ event: string; data: Record<string, unknown> }>;
const log = (event: string, data: Record<string, unknown> = {}): void => {
  logged.push({ event, data });
};

class FakeClient {
  deleted: string[] = [];
  fail: (id: string) => boolean = () => false;
  client(): TelnyxClient {
    const nope = (): never => {
      throw new Error("not used");
    };
    return {
      command: nope,
      dial: nope,
      updateClientState: nope,
      isAlive: nope,
      downloadRecording: nope,
      recordingDownloadUrl: nope,
      deleteRecording: (id: string) => {
        if (this.fail(id)) return Promise.reject(new TelnyxCommandError("recording_delete failed: HTTP 500", 500, true));
        this.deleted.push(id);
        return Promise.resolve();
      },
    };
  }
}

let telnyx: FakeClient;
const deps = (over: Partial<RetentionDeps> = {}): RetentionDeps => ({ db: env.DB, bucket: env.RECORDINGS, client: telnyx.client(), log, ...over });

async function emptyRecordings(): Promise<void> {
  for (;;) {
    const page = await env.RECORDINGS.list();
    if (page.objects.length === 0) return;
    await env.RECORDINGS.delete(page.objects.map((o) => o.key));
  }
}

async function count(sql: string, ...binds: unknown[]): Promise<number> {
  return (await env.DB.prepare(sql).bind(...binds).first<number>("n")) ?? 0;
}

/** A call with everything: a stored recording, conversation lines, a summary with a flag and voicemail words. */
async function seedFull(id: string, receivedAt: string, from = "+15555550101", controlId?: string): Promise<void> {
  await seedCall({
    id,
    from,
    route: "assistant",
    receivedAt,
    summary: { caller_name: "Alex Example", gist: "Wants a quote" },
    flags: ["sales_pitch"],
    recording: "stored",
    transcript: [
      ["assistant", "Hello, this is Hazel."],
      ["user", "Hi, it is Alex Example."],
    ],
    controlId,
  });
  await env.DB.prepare("UPDATE calls SET voicemail_transcript = 'Call me back', voicemail_transcript_status = 'ready', recording_url = 'https://rec.example.test/x.mp3' WHERE call_session_id = ?1").bind(id).run();
}

async function seedEvent(id: string, receivedAt: string, session = "s-any"): Promise<void> {
  await env.DB.prepare("INSERT INTO events (event_id, event_type, call_session_id, occurred_at, received_at, payload_keys) VALUES (?1, 'call.initiated', ?2, ?3, ?3, 'from')")
    .bind(id, session, receivedAt)
    .run();
}

async function runUntilIdle(at: Date = NOW, max = 20): Promise<{ recordings: number; transcripts: number; runs: number }> {
  const total = { recordings: 0, transcripts: 0, runs: 0 };
  for (let i = 0; i < max; i++) {
    const r = await runRetention(deps(), at);
    total.runs += 1;
    total.recordings += r.recordings;
    total.transcripts += r.transcripts;
    if (r.recordings === 0 && r.transcripts === 0) return total;
  }
  throw new Error("the cleanup never went idle");
}

beforeEach(async () => {
  await resetDb();
  await emptyRecordings();
  logged = [];
  telnyx = new FakeClient();
});

describe("nothing goes until the owner chooses", () => {
  it("reads as keep forever, not chosen, with no saved row", async () => {
    expect(await readRetention(env.DB)).toEqual({ recordings: "forever", transcripts: "forever", chosen: false, updatedAt: null });
  });

  it("a cleanup run with no saved choice removes nothing the owner can see, however old", async () => {
    await seedFull("s-old", daysAgo(3000));
    const report = await runRetention(deps(), NOW);
    expect(report).toMatchObject({ recordings: 0, transcripts: 0, telnyxDeleted: 0, failures: 0 });
    expect(await env.RECORDINGS.head("recordings/s-old.mp3")).not.toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM transcript_messages")).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM insights WHERE summary_json <> 'null'")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM insight_flags")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM calls WHERE voicemail_transcript IS NOT NULL")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM call_recordings WHERE removed_at IS NULL")).toBe(1);
    expect(telnyx.deleted).toEqual([]);
  });

  it("keep forever for both, saved, removes nothing either", async () => {
    await seedFull("s-old", daysAgo(3000));
    await writeRetention(env.DB, { recordings: "forever", transcripts: "forever" }, NOW);
    expect((await readRetention(env.DB)).chosen).toBe(true);
    const report = await runRetention(deps(), NOW);
    expect(report.recordings + report.transcripts).toBe(0);
    expect(await env.RECORDINGS.head("recordings/s-old.mp3")).not.toBeNull();
  });
});

describe("the cutoff", () => {
  const cut = (p: Period, now: string): string | undefined => cutoffFor(p, new Date(now))?.toISOString();

  it("is Los Angeles midnight at the start of the day the period reaches back to", () => {
    // Dec 13 PST minus 90 days is Sep 14, in daylight time (UTC-7).
    expect(cut("90d", "2026-12-13T20:00:00.000Z")).toBe("2026-09-14T07:00:00.000Z");
    expect(cut("30d", "2026-12-13T20:00:00.000Z")).toBe("2026-11-13T08:00:00.000Z");
    expect(cut("1y", "2026-12-13T20:00:00.000Z")).toBe("2025-12-13T08:00:00.000Z");
    expect(cut("2y", "2026-12-13T20:00:00.000Z")).toBe("2024-12-13T08:00:00.000Z");
    expect(cut("6m", "2026-12-13T20:00:00.000Z")).toBe("2026-06-13T07:00:00.000Z");
    expect(cutoffFor("forever", NOW)).toBeNull();
  });

  it("counts the Los Angeles day, not the UTC day", () => {
    // 05:00 UTC on Dec 14 is still Dec 13 in Los Angeles: same cutoff as noon on Dec 13.
    expect(cut("30d", "2026-12-14T05:00:00.000Z")).toBe("2026-11-13T08:00:00.000Z");
    // 08:00 UTC on Dec 14 is midnight Dec 14 there: the cutoff moves one day.
    expect(cut("30d", "2026-12-14T08:00:00.000Z")).toBe("2026-11-14T08:00:00.000Z");
  });

  it("stays on local midnight across both daylight saving changes", () => {
    // Spring forward (Mar 8 2026): a cutoff before it is on PST, after it on PDT.
    expect(cut("30d", "2026-03-09T19:00:00.000Z")).toBe("2026-02-07T08:00:00.000Z");
    expect(cut("30d", "2026-04-09T19:00:00.000Z")).toBe("2026-03-10T07:00:00.000Z");
    // The night of the change itself.
    expect(cut("30d", "2026-04-07T19:00:00.000Z")).toBe("2026-03-08T08:00:00.000Z");
    // Fall back (Nov 1 2026): 00:30 PST on Nov 2 reaches back to Oct 3, a PDT midnight.
    expect(cut("30d", "2026-11-02T08:30:00.000Z")).toBe("2026-10-03T07:00:00.000Z");
    expect(cut("30d", "2026-12-01T19:00:00.000Z")).toBe("2026-11-01T07:00:00.000Z");
  });

  it("clamps months to the end of a shorter month", () => {
    expect(cut("6m", "2026-08-31T19:00:00.000Z")).toBe("2026-02-28T08:00:00.000Z");
    expect(cut("2y", "2028-02-29T20:00:00.000Z")).toBe("2026-02-28T08:00:00.000Z");
  });

  it("keeps an item at exactly the cutoff and removes one a millisecond older", async () => {
    const cutoff = cutoffFor("30d", NOW);
    if (!cutoff) throw new Error("no cutoff");
    await seedFull("s-at", cutoff.toISOString());
    await seedFull("s-before", new Date(cutoff.getTime() - 1).toISOString());
    await seedFull("s-new", daysAgo(1));
    await writeRetention(env.DB, { recordings: "30d", transcripts: "30d" }, NOW);
    const report = await runRetention(deps(), NOW);
    expect(report).toMatchObject({ recordings: 1, transcripts: 1 });
    expect(await env.RECORDINGS.head("recordings/s-before.mp3")).toBeNull();
    expect(await env.RECORDINGS.head("recordings/s-at.mp3")).not.toBeNull();
    expect(await env.RECORDINGS.head("recordings/s-new.mp3")).not.toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM transcript_messages WHERE call_session_id = 's-at'")).toBe(2);
  });
});

describe("the preview", () => {
  it("counts exactly what the cleanup then removes, and changes nothing itself", async () => {
    // Recordings: 3 older than 90 days (one only on Telnyx, its copy never made), 2 newer.
    for (const d of [100, 200, 400]) await seedFull(`s-${d}`, daysAgo(d));
    await seedCall({ id: "s-pending", receivedAt: daysAgo(150), route: "voicemail", recording: "pending" });
    await seedFull("s-10", daysAgo(10));
    await seedFull("s-60", daysAgo(60));
    // A call with nothing said and no recording counts for neither.
    await seedCall({ id: "s-bare", receivedAt: daysAgo(500), route: "voicemail" });

    const preview = await previewRetention(env.DB, { recordings: "90d", transcripts: "1y" }, NOW);
    expect(preview.recordings).toMatchObject({ period: "90d", count: 4, bytes: 3000 });
    expect(preview.transcripts).toMatchObject({ period: "1y", count: 1 });
    // Nothing changed.
    expect(await count("SELECT COUNT(*) AS n FROM call_recordings WHERE removed_at IS NULL")).toBe(6);
    expect((await readRetention(env.DB)).chosen).toBe(false);

    await writeRetention(env.DB, { recordings: "90d", transcripts: "1y" }, NOW);
    const done = await runUntilIdle();
    expect(done.recordings).toBe(preview.recordings.count);
    expect(done.transcripts).toBe(preview.transcripts.count);
    const after = await previewRetention(env.DB, { recordings: "90d", transcripts: "1y" }, NOW);
    expect(after.recordings.count + after.transcripts.count).toBe(0);
  });

  it("is zero for keep forever", async () => {
    await seedFull("s-old", daysAgo(3000));
    const preview = await previewRetention(env.DB, { recordings: "forever", transcripts: "forever" }, NOW);
    expect(preview).toEqual({
      recordings: { period: "forever", cutoff: null, count: 0, bytes: 0 },
      transcripts: { period: "forever", cutoff: null, count: 0 },
    });
  });
});

describe("the cleanup", () => {
  it("removes the audio and what was said, keeps the call row and marks it", async () => {
    await seedFull("s-old", daysAgo(400), "+15555550101");
    await seedEvent("e-recent", daysAgo(2), "s-old");
    await writeRetention(env.DB, { recordings: "90d", transcripts: "1y" }, NOW);
    await runRetention(deps(), NOW);
    expect(await env.RECORDINGS.head("recordings/s-old.mp3")).toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM recording_deletes")).toBe(0);
    expect(telnyx.deleted).toEqual(["rec-s-old"]);
    expect(await count("SELECT COUNT(*) AS n FROM transcript_messages")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM insight_flags")).toBe(0);
    expect(await env.DB.prepare("SELECT summary_json FROM insights").first("summary_json")).toBe("null");
    const call = await env.DB.prepare("SELECT * FROM calls WHERE call_session_id = 's-old'").first<Record<string, unknown>>();
    expect(call).toMatchObject({
      from_number: "+15555550101",
      duration_secs: 60,
      voicemail_transcript: null,
      recording_url: null,
      transcript_removed_after: "1y",
      transcript_removed_at: NOW.toISOString(),
    });
    expect(await env.DB.prepare("SELECT removed_at, removed_after FROM call_recordings").first()).toEqual({ removed_at: NOW.toISOString(), removed_after: "90d" });
    // The report for the day counts it; the logs hold counts only.
    expect(await env.DB.prepare("SELECT recordings_removed, transcripts_removed, telnyx_deleted, failures FROM retention_days WHERE day_key = '2026-12-13'").first()).toEqual({
      recordings_removed: 1,
      transcripts_removed: 1,
      telnyx_deleted: 1,
      failures: 0,
    });
    const text = JSON.stringify(logged);
    expect(text).not.toMatch(/555|Alex|s-old|rec-s-old|Hazel/);
  });

  it("is bounded per run and resumes where it stopped", async () => {
    const total = RECORDINGS_PER_RUN * 2 + 20;
    // Seeded in one batch each, so the test does not depend on how busy the machine is.
    const list = Array.from({ length: total }, (_, i) => ({ id: `s-${String(i).padStart(3, "0")}`, at: daysAgo(200 + i) }));
    await env.DB.batch(
      list.flatMap(({ id, at }) => [
        env.DB.prepare("INSERT INTO calls (call_session_id, from_number, direction, received_at, route, updated_at) VALUES (?1, '+15555550110', 'incoming', ?2, 'voicemail', ?2)").bind(id, at),
        env.DB.prepare("INSERT INTO call_recordings (call_session_id, recording_id, r2_key, size_bytes, stored_at, created_at) VALUES (?1, ?2, ?3, 10, ?4, ?4)").bind(id, `rec-${id}`, `recordings/${id}.mp3`, at),
      ]),
    );
    await Promise.all(list.map(({ id }) => env.RECORDINGS.put(`recordings/${id}.mp3`, new Uint8Array(10))));
    await writeRetention(env.DB, { recordings: "90d", transcripts: "forever" }, NOW);
    const runs: number[] = [];
    for (let i = 0; i < 4; i++) runs.push((await runRetention(deps(), NOW)).recordings);
    expect(runs).toEqual([RECORDINGS_PER_RUN, RECORDINGS_PER_RUN, 20, 0]);
    expect((await env.RECORDINGS.list()).objects).toEqual([]);
    expect(await count("SELECT COUNT(*) AS n FROM call_recordings WHERE removed_at IS NULL")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM calls")).toBe(total);
    // 120 stored objects and four full runs: past vitest's 5 s default when the whole suite runs in parallel.
  }, 30_000);

  it("is idempotent: a second run changes nothing and asks Telnyx nothing", async () => {
    await seedFull("s-old", daysAgo(400));
    await writeRetention(env.DB, { recordings: "30d", transcripts: "30d" }, NOW);
    await runRetention(deps(), NOW);
    const before = await env.DB.prepare("SELECT * FROM calls").all();
    const second = await runRetention(deps(), NOW);
    expect(second).toMatchObject({ recordings: 0, transcripts: 0, telnyxDeleted: 0, failures: 0 });
    expect((await env.DB.prepare("SELECT * FROM calls").all()).results).toEqual(before.results);
    expect(telnyx.deleted).toEqual(["rec-s-old"]);
  });

  it("leaves the rows for the next run when R2 refuses the delete", async () => {
    await seedFull("s-old", daysAgo(400));
    await writeRetention(env.DB, { recordings: "90d", transcripts: "forever" }, NOW);
    const broken = { delete: () => Promise.reject(new Error("r2 down")) } as unknown as R2Bucket;
    const failed = await runRetention(deps({ bucket: broken }), NOW);
    expect(failed).toMatchObject({ recordings: 0, failures: 1, lastError: "r2" });
    expect(await count("SELECT COUNT(*) AS n FROM call_recordings WHERE removed_at IS NULL")).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM recording_deletes")).toBe(0);
    expect(logged).toContainEqual({ event: "retention_step_failed", data: { step: "r2" } });
    expect(await env.DB.prepare("SELECT failures, last_error FROM retention_days").first()).toEqual({ failures: 1, last_error: "r2" });

    const retried = await runRetention(deps(), NOW);
    expect(retried.recordings).toBe(1);
    expect(await env.RECORDINGS.head("recordings/s-old.mp3")).toBeNull();
  });

  it("keeps a failed Telnyx delete queued and retries it after an hour", async () => {
    await seedFull("s-old", daysAgo(400));
    await writeRetention(env.DB, { recordings: "90d", transcripts: "forever" }, NOW);
    telnyx.fail = () => true;
    const first = await runRetention(deps(), NOW);
    // The owner-visible copy (R2) is gone; Telnyx's is still queued.
    expect(first).toMatchObject({ recordings: 1, telnyxDeleted: 0 });
    expect(await env.DB.prepare("SELECT attempts, last_error FROM recording_deletes").first()).toEqual({ attempts: 1, last_error: "http_500" });
    telnyx.fail = () => false;
    expect((await runRetention(deps(), new Date(NOW.getTime() + 60_000))).telnyxDeleted).toBe(0);
    expect((await runRetention(deps(), new Date(NOW.getTime() + TELNYX_RETRY_AFTER_MS + 60_000))).telnyxDeleted).toBe(1);
    expect(await count("SELECT COUNT(*) AS n FROM recording_deletes")).toBe(0);
  });

  it("deletes Telnyx's copy through the real client, and counts a 404 as gone", async () => {
    const fake = new FakeTelnyx();
    fake.recordingDelete = (id) => (id === "rec-s-a" ? 404 : 200);
    await seedFull("s-a", daysAgo(400));
    await seedFull("s-b", daysAgo(401));
    await writeRetention(env.DB, { recordings: "90d", transcripts: "forever" }, NOW);
    const report = await runRetention(deps({ client: createTelnyxClient({ apiKey: "test-api-key", fetch: fake.fetch }) }), NOW);
    expect(report.telnyxDeleted).toBe(2);
    expect(fake.recordingDeletes.sort()).toEqual(["rec-s-a", "rec-s-b"]);
  });

  it("keeps a call whose meeting is still to come, and removes it once the meeting is past", async () => {
    await seedFull("s-meet", daysAgo(400), "+15555550102", "v3:cc-meet");
    await env.DB.prepare(
      "INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, reason, created_at) VALUES ('b1', 'confirmed', 'call', ?1, ?2, '+15555550102', 'v3:cc-meet', 'Alex Example', 'Quote', ?3)",
    )
      .bind(daysAgo(-3), daysAgo(-2.9), daysAgo(400))
      .run();
    await writeRetention(env.DB, { recordings: "30d", transcripts: "30d" }, NOW);
    expect((await previewRetention(env.DB, { recordings: "30d", transcripts: "30d" }, NOW)).recordings.count).toBe(0);
    expect(await runRetention(deps(), NOW)).toMatchObject({ recordings: 0, transcripts: 0 });
    const later = new Date(NOW.getTime() + 5 * 86_400_000);
    expect(await runRetention(deps(), later)).toMatchObject({ recordings: 1, transcripts: 1 });
  });

  it("never copies a removed recording again", async () => {
    await seedCall({ id: "s-gone", receivedAt: daysAgo(400), route: "voicemail", recording: "pending" });
    await writeRetention(env.DB, { recordings: "90d", transcripts: "forever" }, NOW);
    await runRetention(deps(), NOW);
    const row = await getRecording(env.DB, "s-gone");
    expect(row?.removed_at).toBe(NOW.toISOString());
    expect(needsRetry(row, NOW)).toBe(false);
    const fake = new FakeTelnyx();
    fake.recordingLookup = () => "https://rec.example.test/again.mp3";
    const outcome = await copyRecording({ db: env.DB, bucket: env.RECORDINGS, client: createTelnyxClient({ apiKey: "k", fetch: fake.fetch }), log }, "s-gone", ["https://rec.example.test/again.mp3"]);
    expect(outcome).toBe("failed");
    expect(fake.downloads).toEqual([]);
  });

  it("prunes internal logs after 30 days, chosen or not, and only those", async () => {
    await seedEvent("e-old", daysAgo(LOG_KEEP_DAYS + 1));
    await seedEvent("e-new", daysAgo(LOG_KEEP_DAYS - 1));
    await env.DB.batch([
      env.DB.prepare("INSERT INTO push_sends (event_key, claimed_at, sent_at) VALUES ('message:old', ?1, ?1), ('message:new', ?2, ?2)").bind(daysAgo(40), daysAgo(1)),
      env.DB.prepare("INSERT INTO call_tool_state (call_control_id, created_at) VALUES ('cc-old', ?1), ('cc-new', ?2)").bind(daysAgo(40), daysAgo(1)),
    ]);
    await seedFull("s-old", daysAgo(400));
    const report = await runRetention(deps(), NOW);
    expect(report.logRows).toBe(3);
    expect((await env.DB.prepare("SELECT event_id FROM events").all()).results).toEqual([{ event_id: "e-new" }]);
    expect((await env.DB.prepare("SELECT event_key FROM push_sends").all()).results).toEqual([{ event_key: "message:new" }]);
    expect((await env.DB.prepare("SELECT call_control_id FROM call_tool_state").all()).results).toEqual([{ call_control_id: "cc-new" }]);
    // The owner's data is untouched: no period is chosen.
    expect(await env.RECORDINGS.head("recordings/s-old.mp3")).not.toBeNull();
  });

  it("removes 'Save contact' suggestions with the transcripts", async () => {
    await env.DB.prepare("INSERT INTO contact_suggestions (id, kind, phone, name, email, status, created_at) VALUES ('cs-old', 'new', '+15555550101', 'Alex Example', 'alex@example.test', 'open', ?1), ('cs-new', 'new', '+15555550103', 'Avery Sample', NULL, 'open', ?2)")
      .bind(daysAgo(400), daysAgo(2))
      .run();
    await writeRetention(env.DB, { recordings: "forever", transcripts: "1y" }, NOW);
    await runRetention(deps(), NOW);
    expect((await env.DB.prepare("SELECT id FROM contact_suggestions").all()).results).toEqual([{ id: "cs-new" }]);
  });
});

describe("one person's data", () => {
  it("removes every call, recording and transcript for the number and nothing of anyone else", async () => {
    await seedFull("s-p1", daysAgo(5), "+15555550104");
    await seedFull("s-p2", daysAgo(50), "+15555550104");
    await seedFull("s-other", daysAgo(5), "+15555550105");
    await seedEvent("e-p1", daysAgo(5), "s-p1");
    await env.DB.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES ('+15555550104', 'n', 'c')").run();
    await env.DB.prepare("INSERT INTO contact_suggestions (id, kind, phone, name, status, created_at) VALUES ('cs1', 'new', '+15555550104', 'Alex Example', 'open', ?1)").bind(daysAgo(5)).run();

    const result = await deletePerson({ db: env.DB, bucket: env.RECORDINGS, log }, "+15555550104", { texts: false }, NOW);
    expect(result).toEqual({
      ok: true,
      value: { removed: { calls: 2, recordings: 2, transcripts: 2, texts: 0, meetings: 0 }, kept: { upcomingMeetings: 0 }, done: true },
    });
    expect(await count("SELECT COUNT(*) AS n FROM calls WHERE from_number = '+15555550104'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM transcript_messages WHERE call_session_id IN ('s-p1', 's-p2')")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM insights WHERE call_session_id IN ('s-p1', 's-p2')")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM events WHERE call_session_id = 's-p1'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM contact_suggestions")).toBe(0);
    expect(await env.RECORDINGS.head("recordings/s-p1.mp3")).toBeNull();
    expect((await env.DB.prepare("SELECT recording_id FROM recording_deletes ORDER BY recording_id").all()).results).toEqual([{ recording_id: "rec-s-p1" }, { recording_id: "rec-s-p2" }]);
    // The other caller and the block list are untouched.
    expect(await env.RECORDINGS.head("recordings/s-other.mp3")).not.toBeNull();
    expect(await count("SELECT COUNT(*) AS n FROM transcript_messages WHERE call_session_id = 's-other'")).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM blocked_numbers")).toBe(1);
    expect(JSON.stringify(logged)).not.toMatch(/555|Alex/);
    // The queued Telnyx copies go in the next cron run.
    expect((await runRetention(deps(), NOW)).telnyxDeleted).toBe(2);
  });

  it("keeps a meeting still to come and removes past ones", async () => {
    await seedFull("s-p1", daysAgo(5), "+15555550106", "v3:cc-p1");
    const insert = (id: string, status: string, ends: string) =>
      env.DB.prepare("INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, reason, created_at) VALUES (?1, ?2, 'call', ?3, ?3, '+15555550106', 'v3:cc-p1', 'Alex Example', 'Quote', 'c')").bind(id, status, ends);
    await env.DB.batch([insert("b-ahead", "confirmed", daysAgo(-2)), insert("b-past", "confirmed", daysAgo(2)), insert("b-no", "declined", daysAgo(3))]);
    const result = await deletePerson({ db: env.DB, bucket: env.RECORDINGS, log }, "+15555550106", { texts: false }, NOW);
    expect(result.ok && result.value.removed.meetings).toBe(2);
    expect(result.ok && result.value.kept.upcomingMeetings).toBe(1);
    expect((await env.DB.prepare("SELECT id FROM bookings").all()).results).toEqual([{ id: "b-ahead" }]);
  });

  it("removes texts only while texting is on", async () => {
    const text = (id: string) =>
      env.DB.prepare("INSERT INTO text_messages (id, direction, other_number, body, status, created_at) VALUES (?1, 'incoming', '+15555550107', 'Hi', 'received', ?2)").bind(id, daysAgo(1));
    await env.DB.batch([text("t1"), text("t2")]);
    const off = await deletePerson({ db: env.DB, bucket: env.RECORDINGS, log }, "+15555550107", { texts: false }, NOW);
    expect(off.ok && off.value.removed.texts).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM text_messages")).toBe(2);
    const on = await deletePerson({ db: env.DB, bucket: env.RECORDINGS, log }, "+15555550107", { texts: true }, NOW);
    expect(on.ok && on.value.removed.texts).toBe(2);
    expect(await count("SELECT COUNT(*) AS n FROM text_messages")).toBe(0);
  });

  it("stops without changing D1 when R2 refuses", async () => {
    await seedFull("s-p1", daysAgo(5), "+15555550108");
    const broken = { delete: () => Promise.reject(new Error("r2 down")) } as unknown as R2Bucket;
    const result = await deletePerson({ db: env.DB, bucket: broken, log }, "+15555550108", { texts: false }, NOW);
    expect(result.ok).toBe(false);
    expect(await count("SELECT COUNT(*) AS n FROM calls")).toBe(1);
  });
});

describe("storage", () => {
  it("measures the database and counts what is kept", async () => {
    await seedFull("s-a", daysAgo(300));
    await seedFull("s-b", daysAgo(10));
    await seedCall({ id: "s-c", receivedAt: daysAgo(400), route: "voicemail" });
    const view = await readStorage(env.DB, MAX_DB_BYTES, BACKUP_WARN_SHARE, NOW);
    expect(view.database.bytes).toBeGreaterThan(0);
    expect(view.database.backupLimitBytes).toBe(MAX_DB_BYTES);
    expect(view.database.attention).toBe(false);
    expect(view.calls).toEqual({ count: 3, oldest: daysAgo(400) });
    expect(view.recordings).toEqual({ count: 2, bytes: 2000, oldest: daysAgo(300) });
    expect(view.transcripts).toEqual({ count: 2, oldest: daysAgo(300) });
  });

  it("turns to attention at 70% of the backup ceiling", async () => {
    const view = await readStorage(env.DB, 1000, BACKUP_WARN_SHARE, NOW);
    // Any real database is far over 700 bytes.
    expect(view.database.attention).toBe(true);
    expect(view.database.percentOfBackupLimit).toBeGreaterThan(100);
  });

  it("emails once a month when the database passes 70%, and once more at 90%", async () => {
    const sent: AlertEmail[] = [];
    const backup = { db: env.DB, send: (e: AlertEmail) => Promise.resolve(void sent.push(e)), log };
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.5, NOW)).toBeNull();
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.75, NOW)).toBe("warn70");
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.76, NOW)).toBeNull();
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.95, NOW)).toBe("warn90");
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.75, new Date("2027-01-05T20:00:00.000Z"))).toBe("warn70");
    expect(sent.map((e) => e.subject)).toEqual([
      "Comms Hub: the database is at 75% of what the nightly backup can copy",
      "Comms Hub: the database is at 95% of what the nightly backup can copy",
      "Comms Hub: the database is at 75% of what the nightly backup can copy",
    ]);
    expect(sent[0]?.text).toContain("Data and storage");
  });

  it("tries the warning again when the email fails", async () => {
    let fail = true;
    const backup = { db: env.DB, send: () => (fail ? Promise.reject(new Error("down")) : Promise.resolve()), log };
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.8, NOW)).toBeNull();
    fail = false;
    expect(await warnIfNearCeiling(backup, MAX_DB_BYTES * 0.8, NOW)).toBe("warn70");
  });
});

describe("the owner API", () => {
  it("GET and PUT /api/settings/retention, with validation", async () => {
    const h = await makeHarness();
    const got = await (await h.owner("/api/settings/retention")).json<{ retention: Record<string, unknown> }>();
    expect(got.retention).toMatchObject({ recordings: "forever", transcripts: "forever", chosen: false, recommended: { recordings: "90d", transcripts: "1y" }, logDays: 30 });
    expect((got.retention.choices as Array<{ id: string }>).map((c) => c.id)).toEqual(["30d", "90d", "6m", "1y", "2y", "forever"]);

    const put = (body: unknown) => h.owner("/api/settings/retention", { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    for (const bad of [{}, { recordings: "90d" }, { recordings: "7d", transcripts: "1y" }, { recordings: "90d", transcripts: "1y", events: "1d" }, { recordings: 90, transcripts: "1y" }]) {
      const res = await put(bad);
      expect(res.status).toBe(400);
      expect((await res.json<{ error: { code: string } }>()).error.code).toBe("bad_settings");
    }
    expect((await readRetention(env.DB)).chosen).toBe(false);
    const ok = await put({ recordings: "90d", transcripts: "1y" });
    expect(ok.status).toBe(200);
    expect((await ok.json<{ retention: Record<string, unknown> }>()).retention).toMatchObject({ recordings: "90d", transcripts: "1y", chosen: true });
    expect((await h.owner("/api/settings/retention", { method: "DELETE" })).status).toBe(405);
  });

  it("GET /api/settings/retention/preview counts and changes nothing", async () => {
    const h = await makeHarness();
    await seedFull("s-old", daysAgo(400));
    const res = await h.owner("/api/settings/retention/preview?recordings=90d&transcripts=1y");
    expect(res.status).toBe(200);
    const body = await res.json<{ preview: { recordings: { count: number; bytes: number }; transcripts: { count: number } } }>();
    expect(body.preview.recordings).toMatchObject({ count: 1, bytes: 1000 });
    expect(body.preview.transcripts.count).toBe(1);
    expect((await h.owner("/api/settings/retention/preview?recordings=90d")).status).toBe(400);
    expect((await readRetention(env.DB)).chosen).toBe(false);
  });

  it("GET /api/status tells clients these routes exist", async () => {
    const h = await makeHarness();
    expect((await (await h.owner("/api/status")).json<{ status: { dataControls: unknown } }>()).status.dataControls).toBe(true);
  });

  it("GET /api/storage", async () => {
    const h = await makeHarness();
    await seedFull("s-a", daysAgo(3));
    const res = await h.owner("/api/storage");
    expect(res.status).toBe(200);
    const body = await res.json<{ storage: { database: { bytes: number; backupLimitBytes: number; attention: boolean }; recordings: { count: number; bytes: number } } }>();
    expect(body.storage.database.backupLimitBytes).toBe(20 * 1024 * 1024);
    expect(body.storage.database.bytes).toBeGreaterThan(0);
    expect(body.storage.recordings).toMatchObject({ count: 1, bytes: 1000 });
    expect((await h.owner("/api/storage", { method: "POST" })).status).toBe(405);
    expect((await h.raw("/api/storage")).status).toBe(401);
  });

  it("POST /api/people/<number>/delete needs the number typed again", async () => {
    const h = await makeHarness();
    await seedFull("s-p", daysAgo(3), "+15555550109");
    const del = (body: unknown, number = "%2B15555550109") => h.owner(`/api/people/${number}/delete`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    expect((await del({})).status).toBe(400);
    expect((await del({ confirm: "+15555550100" })).status).toBe(400);
    expect((await del({ confirm: "+15555550109" }, "not-a-number")).status).toBe(400);
    expect(await count("SELECT COUNT(*) AS n FROM calls")).toBe(1);
    const res = await del({ confirm: "+1 555 555 0109" });
    expect(res.status).toBe(200);
    expect((await res.json<{ deletion: unknown }>()).deletion).toEqual({
      removed: { calls: 1, recordings: 1, transcripts: 1, texts: 0, meetings: 0 },
      kept: { upcomingMeetings: 0 },
      done: true,
    });
    expect(await count("SELECT COUNT(*) AS n FROM calls")).toBe(0);
    expect((await h.owner("/api/people/%2B15555550109/delete")).status).toBe(405);
  });

  it("call records say what the cleanup removed", async () => {
    const h = await makeHarness();
    await seedFull("s-old", daysAgo(400));
    await writeRetention(env.DB, { recordings: "90d", transcripts: "1y" }, NOW);
    await runRetention(deps(), NOW);
    const res = await h.owner("/api/calls/s-old");
    const { call } = await res.json<{ call: Record<string, unknown> }>();
    expect(call).toMatchObject({
      audio: "none",
      kind: "assistant",
      summary: null,
      transcript: [],
      voicemailTranscript: null,
      recordingRemoved: { removedAt: NOW.toISOString(), period: "90d", periodLabel: "90 days" },
      transcriptRemoved: { removedAt: NOW.toISOString(), period: "1y", periodLabel: "1 year" },
    });
    const list = await (await h.owner("/api/calls")).json<{ calls: Array<Record<string, unknown>> }>();
    expect(list.calls[0]).toMatchObject({ audio: "none", recordingRemoved: { period: "90d" } });
    expect((await h.owner("/api/calls/s-old/audio")).status).toBe(404);
    // The emailed call page says so too, with no player.
    const link = await buildCallLink("https://hub.example.test", TEST_LINK_SECRET, "view", "s-old", 3600);
    if (!link) throw new Error("no link");
    const page = await (await h.raw(new URL(link).pathname)).text();
    expect(page).toContain("Recording removed after 90 days.");
    expect(page).toContain("Transcript and summary removed after 1 year.");
    expect(page).not.toContain("<audio");
  });
});

describe("the cron wiring", () => {
  it("runs the retention job with the others", async () => {
    await resetDb();
    const { scheduledJobs } = await import("../src/index");
    const h = await makeHarness();
    const jobs = scheduledJobs(h.testEnv, () => null, () => NOW);
    expect(jobs.map((j) => j.name)).toContain("retention");
  });
});
