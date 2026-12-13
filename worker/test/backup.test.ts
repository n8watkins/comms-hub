// The nightly database backup (src/backup.ts): what the dump holds, that it loads back into a fresh
// database with every row intact, the once-a-day claim, retention (only the job's own keys can go), and
// what happens when it fails (logged without data, retried, one email after N failed days in a row).

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BACKUP_PREFIX,
  MAX_ATTEMPTS,
  MAX_DB_BYTES,
  BACKUP_CLAIM_TTL_MS,
  backupKeyFor,
  claimBackup,
  dumpDatabase,
  pruneBackups,
  runDatabaseBackup,
  sqlLiteral,
  type AlertEmail,
  type BackupDeps,
} from "../src/backup";
import { runJobs } from "../src/scheduled";
import { scheduledJobs } from "../src/index";
import { makeEnv, makeKeys, resetDb } from "./helpers";

// Wednesday, Dec 9 2026 in Los Angeles is PST (UTC-8): 03:05 there is 11:05 UTC.
const at = (day: number, hh: number, mm: number): Date => new Date(Date.UTC(2026, 11, day, hh, mm));
const AT_0305 = at(9, 11, 5);
const AT_0245 = at(9, 10, 45);
const DAY = "2026-12-09";

const scratch = (env as unknown as { MIGRATION_DB: D1Database }).MIGRATION_DB;
const realBucket = env.DB_BACKUPS;

let logged: Array<Record<string, unknown>>;
let emails: AlertEmail[];
let failEmail = false;

async function emptyBucket(bucket: R2Bucket): Promise<void> {
  const page = await bucket.list();
  if (page.objects.length > 0) await bucket.delete(page.objects.map((o) => o.key));
}

async function dropAll(db: D1Database): Promise<void> {
  const rows = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'").all<{ name: string }>();
  if (rows.results.length > 0) await db.batch(rows.results.map((r) => db.prepare(`DROP TABLE IF EXISTS "${r.name}"`)));
}

beforeEach(async () => {
  await resetDb();
  await dropAll(scratch);
  await emptyBucket(realBucket);
  await emptyBucket(env.RECORDINGS);
  await env.DB.prepare("DROP TABLE IF EXISTS later_added").run();
  await env.DB.prepare("DROP TABLE IF EXISTS blobs").run();
  logged = [];
  emails = [];
  failEmail = false;
});

function deps(over: Partial<BackupDeps> = {}): BackupDeps {
  return {
    db: env.DB,
    bucket: realBucket,
    send: (email) => {
      if (failEmail) return Promise.reject(new Error("email down"));
      emails.push(email);
      return Promise.resolve();
    },
    backupTime: "03:00",
    keepCopies: "14",
    alertAfterDays: "2",
    log: (event, data) => logged.push({ event, ...data }),
    ...over,
  };
}

/** A bucket that counts what the job does to it, and can be made to fail. */
function spyBucket(real: R2Bucket): { bucket: R2Bucket; puts: string[]; deletes: string[]; failPut: boolean; failHead: boolean } {
  const state = { puts: [] as string[], deletes: [] as string[], failPut: false, failHead: false };
  const bucket = {
    put: (key: string, value: Parameters<R2Bucket["put"]>[1], options?: R2PutOptions) => {
      if (state.failPut) return Promise.reject(new Error("r2 down"));
      state.puts.push(key);
      return real.put(key, value, options);
    },
    head: (key: string) => (state.failHead ? Promise.resolve(null) : real.head(key)),
    get: (key: string) => real.get(key),
    list: (options?: R2ListOptions) => real.list(options),
    delete: (keys: string | string[]) => {
      state.deletes.push(...(Array.isArray(keys) ? keys : [keys]));
      return real.delete(keys);
    },
  } as unknown as R2Bucket;
  return Object.assign(state, { bucket });
}

async function gunzip(object: R2ObjectBody): Promise<string> {
  const stream = object.body.pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

/** Splits a dump into statements: a statement ends at a line ending in ";" when the next line starts a new one. */
function statements(sql: string): string[] {
  const lines = sql.split("\n");
  const out: string[] = [];
  let current: string[] = [];
  const starts = (l: string | undefined): boolean => l === undefined || l === "" || /^(INSERT |CREATE |PRAGMA |-- )/.test(l);
  lines.forEach((line, i) => {
    if (current.length === 0 && (line === "" || line.startsWith("-- "))) return;
    current.push(line);
    if (line.endsWith(";") && starts(lines[i + 1])) {
      out.push(current.join("\n").replace(/;$/, ""));
      current = [];
    }
  });
  return out;
}

async function load(db: D1Database, sql: string): Promise<void> {
  for (const statement of statements(sql)) await db.prepare(statement).run();
}

/** Every table's rows, except the backup job's own bookkeeping, which the dump captures mid-run. */
async function snapshot(db: D1Database): Promise<Record<string, unknown[]>> {
  const names = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all<{ name: string }>()).results.map((r) => r.name);
  const out: Record<string, unknown[]> = {};
  for (const name of names.filter((n) => n !== "db_backups")) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()).results;
  return out;
}

const NASTY = [
  "plain",
  "it's a \"quoted\" word; DROP TABLE calls; --",
  "line one\nline two\r\nline three\rend",
  "marks \u0001 and \u0002 inside\nand a break",
  "emoji 😀 and accents é ñ 日本語",
  "ends with newline\n",
  "\n",
  "'",
  "",
  "-- not a comment\nINSERT INTO calls VALUES (1);\nCREATE TABLE x (y);",
];

async function seed(): Promise<void> {
  const db = env.DB;
  let i = 0;
  const statements: D1PreparedStatement[] = [];
  for (const text of NASTY) {
    i += 1;
    statements.push(
      db.prepare("INSERT INTO calls (call_session_id, route, caller_name, received_at, updated_at, status) VALUES (?1, 'assistant', ?2, ?3, ?3, 'completed')").bind(`sess-${i}`, text, "2026-12-08T10:00:00.000Z"),
      db.prepare("INSERT INTO transcript_messages (call_session_id, seq, role, content, sent_at) VALUES (?1, ?2, 'user', ?3, NULL)").bind(`sess-${i}`, i, text),
    );
  }
  statements.push(
    db.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES ('+15555550100', NULL, '2026-12-01T00:00:00.000Z')"),
    db.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES ('+15555550101', 'spam, again', '2026-12-02T00:00:00.000Z')"),
    db.prepare("INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550102', 'people/c1', 'Ann O''Neil', 'Ann', 'Acme', NULL, 1, '2026-12-08T00:00:00.000Z')"),
    db.prepare("INSERT INTO app_builds (version_code, version_name, size_bytes, sha256, notes, published_at, r2_key) VALUES (9007199254740, '1.2.3', 12345678, 'ab', 'notes\nmore', '2026-12-07T00:00:00.000Z', 'builds/9.apk')"),
  );
  await db.batch(statements);
}

describe("sqlLiteral", () => {
  it("round-trips text, line breaks, blobs and numbers through SQLite itself", async () => {
    for (const text of NASTY) {
      const row = await scratch.prepare(`SELECT ${sqlLiteral(text)} AS v`).first<{ v: string }>();
      expect(row?.v).toBe(text);
    }
    const blob = await scratch.prepare(`SELECT ${sqlLiteral([0, 10, 255])} AS v`).first<{ v: number[] }>();
    expect(blob?.v).toEqual([0, 10, 255]);
    const fromBuffer = await scratch.prepare(`SELECT ${sqlLiteral(new Uint8Array([1, 2, 3]))} AS v`).first<{ v: number[] }>();
    expect(fromBuffer?.v).toEqual([1, 2, 3]);
    expect(sqlLiteral(null)).toBe("NULL");
    expect(sqlLiteral(12)).toBe("12");
    expect(sqlLiteral(1.5)).toBe("1.5");
    expect(sqlLiteral(Number.NaN)).toBe("NULL");
  });

  it("keeps every value on one line, so one statement is one line", () => {
    for (const text of NASTY) expect(sqlLiteral(text)).not.toMatch(/[\r\n]/);
  });
});

describe("the dump", () => {
  it("loads into a fresh database with every table, row and index intact", async () => {
    await seed();
    const before = await snapshot(env.DB);
    expect(before.calls?.length).toBe(NASTY.length);

    const dump = await dumpDatabase(env.DB, AT_0305);
    expect(dump.tables).toBeGreaterThan(15);
    await load(scratch, dump.sql);

    expect(await snapshot(scratch)).toEqual(before);
    const indexes = async (db: D1Database): Promise<string[]> =>
      (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all<{ name: string }>()).results.map((r) => r.name);
    expect(await indexes(scratch)).toEqual(await indexes(env.DB));
    expect(await indexes(scratch)).toContain("calls_received_at");
    // The restored database is usable: its constraints came with it.
    await expect(scratch.prepare("INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, is_personal, refreshed_at) VALUES ('x','y','z','a','b', 7, 't')").run()).rejects.toThrow();
  });

  it("backs up a table a later migration adds, with no list to keep", async () => {
    await env.DB.prepare("CREATE TABLE later_added (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL)").run();
    await env.DB.prepare("INSERT INTO later_added (label) VALUES ('first'), ('second')").run();
    const dump = await dumpDatabase(env.DB, AT_0305);
    expect(dump.sql).toContain('INSERT INTO "later_added" ("id", "label") VALUES (1, \'first\');');
    await load(scratch, dump.sql);
    expect((await scratch.prepare("SELECT label FROM later_added ORDER BY id").all<{ label: string }>()).results.map((r) => r.label)).toEqual(["first", "second"]);
    // The AUTOINCREMENT counter (sqlite_sequence) is SQLite's own and is rebuilt from the rows.
    await scratch.prepare("INSERT INTO later_added (label) VALUES ('third')").run();
    expect((await scratch.prepare("SELECT id FROM later_added WHERE label = 'third'").first<{ id: number }>())?.id).toBe(3);
    await env.DB.prepare("DROP TABLE later_added").run();
  });

  it("leaves SQLite's and Cloudflare's own tables out", async () => {
    await env.DB.prepare("CREATE TABLE later_added (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT)").run();
    await env.DB.prepare("INSERT INTO later_added (label) VALUES ('x')").run();
    const dump = await dumpDatabase(env.DB, AT_0305);
    expect(dump.sql).not.toMatch(/sqlite_/);
    expect(dump.sql).not.toMatch(/_cf_/);
    await env.DB.prepare("DROP TABLE later_added").run();
  });

  it("holds blobs and integers as they are", async () => {
    await env.DB.prepare("CREATE TABLE blobs (id INTEGER PRIMARY KEY, data BLOB, big INTEGER, ratio REAL)").run();
    await env.DB.prepare("INSERT INTO blobs VALUES (1, X'00ff10', 9007199254740991, 0.25)").run();
    const dump = await dumpDatabase(env.DB, AT_0305);
    await load(scratch, dump.sql);
    expect(await snapshot(scratch)).toEqual(await snapshot(env.DB));
    await env.DB.prepare("DROP TABLE blobs").run();
  });
});

describe("the job", () => {
  it("does nothing before BACKUP_TIME and without a backup bucket", async () => {
    expect(await runDatabaseBackup(deps(), AT_0245)).toBe("not_due");
    expect(await runDatabaseBackup(deps({ bucket: undefined }), AT_0305)).toBe("off");
    expect((await realBucket.list()).objects).toEqual([]);
  });

  it("writes one compressed copy under daily/, checks it, and records the day", async () => {
    await seed();
    expect(await runDatabaseBackup(deps(), AT_0305)).toBe("ok");
    const listed = (await realBucket.list()).objects.map((o) => o.key);
    expect(listed).toEqual([backupKeyFor(DAY)]);
    expect(backupKeyFor(DAY)).toBe(`${BACKUP_PREFIX}2026-12-09.sql.gz`);

    const object = await realBucket.get(backupKeyFor(DAY));
    expect(object).not.toBeNull();
    const sql = await gunzip(object as R2ObjectBody);
    await load(scratch, sql);
    expect(await snapshot(scratch)).toEqual(await snapshot(env.DB));

    const row = await env.DB.prepare("SELECT * FROM db_backups WHERE day_key = ?1").bind(DAY).first<Record<string, unknown>>();
    expect(row).toMatchObject({ status: "ok", attempts: 1, object_key: backupKeyFor(DAY), error_code: null });
    expect(row?.bytes).toBe((await realBucket.head(backupKeyFor(DAY)))?.size);
    expect(logged.find((l) => l.event === "db_backup")).toMatchObject({ outcome: "ok", day: DAY });
  });

  it("writes once a day: a later run, or two runs at once, add nothing", async () => {
    const spy = spyBucket(realBucket);
    const results = await Promise.all([runDatabaseBackup(deps({ bucket: spy.bucket }), AT_0305), runDatabaseBackup(deps({ bucket: spy.bucket }), AT_0305)]);
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(spy.puts).toEqual([backupKeyFor(DAY)]);
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), at(9, 11, 20))).toBe("done");
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), at(9, 20, 0))).toBe("done");
    expect(spy.puts).toHaveLength(1);
    // The next Los Angeles day gets its own copy.
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), at(10, 11, 5))).toBe("ok");
    expect(spy.puts).toEqual([backupKeyFor(DAY), backupKeyFor("2026-12-10")]);
  });

  it("counts days in Los Angeles time, not UTC", async () => {
    expect(await runDatabaseBackup(deps(), AT_0305)).toBe("ok");
    // 02:50 UTC on Dec 10 is 18:50 on Dec 9 in Los Angeles: still Dec 9, already done.
    expect(await runDatabaseBackup(deps(), at(10, 2, 50))).toBe("done");
    // 10:50 UTC on Dec 10 is 02:50 on Dec 10: a new day, but not yet 03:00.
    expect(await runDatabaseBackup(deps(), at(10, 10, 50))).toBe("not_due");
    expect(await runDatabaseBackup(deps(), at(10, 11, 5))).toBe("ok");
    expect((await realBucket.list()).objects.map((o) => o.key)).toEqual([backupKeyFor(DAY), backupKeyFor("2026-12-10")]);
  });

  it("backs up without touching the recordings bucket", async () => {
    await env.RECORDINGS.put("recordings/keep.mp3", "audio");
    await runDatabaseBackup(deps(), AT_0305);
    expect(await env.RECORDINGS.get("recordings/keep.mp3")).not.toBeNull();
    expect((await env.RECORDINGS.list()).objects.map((o) => o.key)).toEqual(["recordings/keep.mp3"]);
  });
});

describe("the claim", () => {
  it("is taken once, retaken after a failure, and retaken from a dead run only after ten minutes", async () => {
    expect(await claimBackup(env.DB, DAY, AT_0305)).toBe(true);
    expect(await claimBackup(env.DB, DAY, AT_0305)).toBe(false);
    expect(await claimBackup(env.DB, DAY, new Date(AT_0305.getTime() + BACKUP_CLAIM_TTL_MS - 1000))).toBe(false);
    expect(await claimBackup(env.DB, DAY, new Date(AT_0305.getTime() + BACKUP_CLAIM_TTL_MS + 1000))).toBe(true);
    await env.DB.prepare("UPDATE db_backups SET status = 'failed' WHERE day_key = ?1").bind(DAY).run();
    expect(await claimBackup(env.DB, DAY, AT_0305)).toBe(true);
  });

  it("gives up on a day after MAX_ATTEMPTS", async () => {
    for (let n = 0; n < MAX_ATTEMPTS; n++) {
      expect(await claimBackup(env.DB, DAY, AT_0305)).toBe(true);
      await env.DB.prepare("UPDATE db_backups SET status = 'failed' WHERE day_key = ?1").bind(DAY).run();
    }
    expect(await claimBackup(env.DB, DAY, AT_0305)).toBe(false);
  });
});

describe("retention", () => {
  const dayName = (n: number): string => `2026-11-${String(n).padStart(2, "0")}`;

  it("keeps the newest copies and deletes only the job's own older keys", async () => {
    const mine = Array.from({ length: 20 }, (_, i) => backupKeyFor(dayName(i + 1)));
    const others = ["daily/notes.txt", "daily/2026-11-01.sql.gz.bak", "daily/sub/2026-11-01.sql.gz", "other/2026-01-01.sql.gz", "recordings/call.mp3", "2026-01-01.sql.gz", "daily/2026-1-1.sql.gz"];
    for (const key of [...mine, ...others]) await realBucket.put(key, "x");

    const spy = spyBucket(realBucket);
    const removed = await pruneBackups(spy.bucket, 14);
    expect(removed).toBe(6);
    // Every key the job asked to delete is exactly a daily copy.
    expect(spy.deletes.sort()).toEqual(mine.slice(0, 6));
    for (const key of spy.deletes) expect(key).toMatch(/^daily\/\d{4}-\d{2}-\d{2}\.sql\.gz$/);
    const left = (await realBucket.list()).objects.map((o) => o.key).sort();
    expect(left).toEqual([...mine.slice(6), ...others].sort());
  });

  it("runs after a good backup, with BACKUP_KEEP_COPIES, and a bad value falls back to 14", async () => {
    for (let n = 1; n <= 5; n++) await realBucket.put(backupKeyFor(dayName(n)), "x");
    await runDatabaseBackup(deps({ keepCopies: "3" }), AT_0305);
    expect((await realBucket.list()).objects.map((o) => o.key)).toEqual([backupKeyFor(dayName(4)), backupKeyFor(dayName(5)), backupKeyFor(DAY)]);
    expect(logged.find((l) => l.event === "db_backup_pruned")).toMatchObject({ removed: 3 });

    logged = [];
    for (let n = 1; n <= 20; n++) await realBucket.put(backupKeyFor(dayName(n)), "x");
    await runDatabaseBackup(deps({ keepCopies: "banana" }), at(10, 11, 5));
    expect(logged.some((l) => l.event === "config_error" && l.invalid === "BACKUP_KEEP_COPIES")).toBe(true);
    expect((await realBucket.list()).objects).toHaveLength(14);
  });

  it("never prunes after a failed backup", async () => {
    for (let n = 1; n <= 20; n++) await realBucket.put(backupKeyFor(dayName(n)), "x");
    const spy = spyBucket(realBucket);
    spy.failPut = true;
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), AT_0305)).toBe("failed");
    expect(spy.deletes).toEqual([]);
    expect((await realBucket.list()).objects).toHaveLength(20);
  });

  it("a failed prune does not undo the backup", async () => {
    const spy = spyBucket(realBucket);
    const broken = {
      list: () => Promise.reject(new Error("list down")),
      put: (key: string, value: Parameters<R2Bucket["put"]>[1]) => spy.bucket.put(key, value),
      head: (key: string) => spy.bucket.head(key),
    } as unknown as R2Bucket;
    expect(await runDatabaseBackup(deps({ bucket: broken }), AT_0305)).toBe("ok");
    expect(logged.some((l) => l.event === "db_backup_prune_failed")).toBe(true);
    expect((await env.DB.prepare("SELECT status FROM db_backups").first<{ status: string }>())?.status).toBe("ok");
  });
});

/** A D1 that behaves like the real one except where a test breaks it. */
function brokenDb(kind: "batch" | "too_large" | "schema_changed"): D1Database {
  const real = env.DB;
  return {
    prepare: (sql: string) => {
      const statement = real.prepare(sql);
      if (kind !== "too_large" || !sql.includes("sqlite_master")) return statement;
      return {
        all: async () => {
          const result = await statement.all();
          return { ...result, meta: { ...result.meta, size_after: MAX_DB_BYTES + 1 } };
        },
      } as unknown as D1PreparedStatement;
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (kind === "batch") throw new Error("D1 down: SELECT * FROM calls WHERE from_number = '+15555550123'");
      const results = await real.batch(statements);
      if (kind === "schema_changed") {
        // A migration landed between the two looks at the schema.
        const first = results[0] as unknown as { results: unknown[] };
        first.results = [...first.results, { type: "table", name: "late", tbl_name: "late", sql: "CREATE TABLE late (x)" }];
      }
      return results;
    },
  } as unknown as D1Database;
}

describe("a failed backup", () => {
  it("is recorded and logged with a fixed step word, never with call data or a message", async () => {
    await env.DB.prepare("INSERT INTO calls (call_session_id, route, from_number, caller_name, received_at, updated_at, status) VALUES ('s1', 'assistant', '+15555550123', 'Zed Secret', '2026-12-08T10:00:00.000Z', '2026-12-08T10:00:00.000Z', 'completed')").run();
    const spy = spyBucket(realBucket);
    spy.failPut = true;
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), AT_0305)).toBe("failed");
    const row = await env.DB.prepare("SELECT status, attempts, error_code FROM db_backups WHERE day_key = ?1").bind(DAY).first();
    expect(row).toMatchObject({ status: "failed", attempts: 1, error_code: "upload" });
    expect(logged.find((l) => l.event === "db_backup_failed")).toEqual({ event: "db_backup_failed", day: DAY, step: "upload", attempt: 1 });
    expect(JSON.stringify(logged)).not.toMatch(/5555550123|Zed|r2 down/);
  });

  it.each([
    ["batch", "read"],
    ["too_large", "too_large"],
    ["schema_changed", "schema_changed"],
  ] as const)("names the step when the read breaks (%s)", async (kind, step) => {
    // Keep the claim and the record on the real database; only the dump reads through the broken one.
    const real = env.DB;
    const broken = brokenDb(kind);
    const db = {
      prepare: (sql: string) => (sql.includes("db_backups") ? real.prepare(sql) : broken.prepare(sql)),
      batch: (s: D1PreparedStatement[]) => broken.batch(s),
    } as unknown as D1Database;
    expect(await runDatabaseBackup(deps({ db }), AT_0305)).toBe("failed");
    expect((await real.prepare("SELECT error_code FROM db_backups").first<{ error_code: string }>())?.error_code).toBe(step);
    expect(JSON.stringify(logged)).not.toMatch(/5555550123|D1 down/);
    expect((await realBucket.list()).objects).toEqual([]);
  });

  it("fails when the copy cannot be found afterwards", async () => {
    const spy = spyBucket(realBucket);
    spy.failHead = true;
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), AT_0305)).toBe("failed");
    expect((await env.DB.prepare("SELECT error_code FROM db_backups").first<{ error_code: string }>())?.error_code).toBe("verify");
  });

  it("is tried again by the next cron run and succeeds, up to MAX_ATTEMPTS a day", async () => {
    const spy = spyBucket(realBucket);
    spy.failPut = true;
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), AT_0305)).toBe("failed");
    spy.failPut = false;
    expect(await runDatabaseBackup(deps({ bucket: spy.bucket }), at(9, 11, 20))).toBe("ok");
    expect((await env.DB.prepare("SELECT status, attempts, error_code FROM db_backups").first())).toMatchObject({ status: "ok", attempts: 2, error_code: null });

    await env.DB.prepare("DELETE FROM db_backups").run();
    spy.failPut = true;
    const outcomes: string[] = [];
    for (let n = 0; n < MAX_ATTEMPTS + 2; n++) outcomes.push(await runDatabaseBackup(deps({ bucket: spy.bucket }), at(9, 11, 5 + n * 15)));
    expect(outcomes).toEqual(["failed", "failed", "failed", "failed", "taken", "taken"]);
  });

  it("never stops a call or another cron job: the job fails by itself and the others still run", async () => {
    const keys = await makeKeys();
    const sent: Parameters<typeof makeEnv>[1] = [];
    const spy = spyBucket(realBucket);
    spy.failPut = true;
    const bad = spy.bucket;
    const testEnv = makeEnv(keys, sent, {}, { DB_BACKUPS: bad, CALL_EMAILS: "daily", DIGEST_TIME: "18:00" });
    const results = await runJobs(scheduledJobs(testEnv, () => null, () => AT_0305), (event, data) => logged.push({ event, ...data }));
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["contacts_refresh", true],
      ["hold_expiry", true],
      ["daily_digest", true],
      ["weekly_summary", true],
      ["db_backup", true],
      ["retention", true],
      ["balance_check", true],
    ]);
    // The job logs through the Worker's own logger; its record in D1 shows it failed.
    expect((await env.DB.prepare("SELECT status, error_code FROM db_backups").first())).toMatchObject({ status: "failed", error_code: "upload" });
    expect(logged.some((l) => l.event === "scheduled_job_failed")).toBe(false);
  });
});

describe("the failing-backup email", () => {
  /** Runs one whole day of cron runs against a bucket that fails: MAX_ATTEMPTS tries. */
  async function failDay(day: number, bucket: R2Bucket, alertAfterDays = "2"): Promise<void> {
    for (let n = 0; n < MAX_ATTEMPTS; n++) await runDatabaseBackup(deps({ bucket, alertAfterDays }), at(day, 11, 5 + n * 15));
  }

  function failing(): { bucket: R2Bucket; heal: () => void } {
    const spy = spyBucket(realBucket);
    spy.failPut = true;
    return { bucket: spy.bucket, heal: () => (spy.failPut = false) };
  }

  it("is sent once, after N failed days in a row, and not again while it keeps failing", async () => {
    const { bucket } = failing();
    await failDay(9, bucket);
    expect(emails).toHaveLength(0);
    await failDay(10, bucket);
    expect(emails).toHaveLength(1);
    expect(emails[0]?.subject).toBe("Comms Hub: the nightly database backup is failing");
    expect(emails[0]?.text).toContain("2 days in a row");
    expect(emails[0]?.text).toContain('"upload"');
    await failDay(11, bucket);
    await failDay(12, bucket);
    expect(emails).toHaveLength(1);
  });

  it("is not sent for one failed day that is followed by a good one, and starts over after a good day", async () => {
    const { bucket, heal } = failing();
    await failDay(9, bucket);
    heal();
    expect(await runDatabaseBackup(deps({ bucket }), at(10, 11, 5))).toBe("ok");
    expect(emails).toHaveLength(0);

    const again = failing();
    await failDay(11, again.bucket);
    expect(emails).toHaveLength(0);
    await failDay(12, again.bucket);
    expect(emails).toHaveLength(1);
    // A good day ends the streak; the next streak may email again.
    again.heal();
    expect(await runDatabaseBackup(deps({ bucket: again.bucket }), at(13, 11, 5))).toBe("ok");
    const third = failing();
    await failDay(14, third.bucket);
    await failDay(15, third.bucket);
    expect(emails).toHaveLength(2);
  });

  it("follows BACKUP_ALERT_AFTER_DAYS, and a bad value falls back to 2", async () => {
    const { bucket } = failing();
    await failDay(9, bucket, "1");
    expect(emails).toHaveLength(1);

    emails = [];
    await env.DB.prepare("DELETE FROM db_backups").run();
    await failDay(9, bucket, "nope");
    expect(emails).toHaveLength(0);
    await failDay(10, bucket, "nope");
    expect(emails).toHaveLength(1);
    expect(logged.some((l) => l.event === "config_error" && l.invalid === "BACKUP_ALERT_AFTER_DAYS")).toBe(true);
  });

  it("is tried again when the email itself fails, without a second one when it works", async () => {
    const { bucket } = failing();
    failEmail = true;
    await failDay(9, bucket);
    await failDay(10, bucket);
    expect(emails).toHaveLength(0);
    expect(logged.some((l) => l.event === "db_backup_alert_failed")).toBe(true);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM db_backups WHERE alerted_at IS NOT NULL").first<{ n: number }>())?.n).toBe(0);
    failEmail = false;
    // The next cron run of the failed day tries the email again.
    expect(await runDatabaseBackup(deps({ bucket }), at(10, 12, 0))).toBe("taken");
    expect(emails).toHaveLength(1);
    expect(await runDatabaseBackup(deps({ bucket }), at(10, 12, 15))).toBe("taken");
    expect(emails).toHaveLength(1);
  });

  it("holds no call data", async () => {
    await env.DB.prepare("INSERT INTO calls (call_session_id, route, from_number, caller_name, received_at, updated_at, status) VALUES ('s1', 'assistant', '+15555550123', 'Zed Secret', '2026-12-08T10:00:00.000Z', '2026-12-08T10:00:00.000Z', 'completed')").run();
    const { bucket } = failing();
    await failDay(9, bucket);
    await failDay(10, bucket);
    expect(JSON.stringify(emails)).not.toMatch(/5555550123|Zed/);
  });
});
