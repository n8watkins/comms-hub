// The nightly database backup (cron job "db_backup"; README, "Nightly database backup").
//
// Once per Los Angeles day, on the first cron run at or after BACKUP_TIME, the job writes one gzip-compressed
// SQL dump of every table to the DB_BACKUPS R2 bucket as `daily/<day>.sql.gz`, then deletes the copies
// beyond the newest BACKUP_KEEP_COPIES. The day is claimed in D1 first (db_backups, migration 0014), so a
// doubled or overlapping run writes it once.
//
// What it must never do: touch a call. It runs beside the other cron jobs and a failure only ends this
// job (scheduled.ts logs it). It logs a fixed step word and never a message, a row or a value, so no call
// data reaches the logs. After BACKUP_ALERT_AFTER_DAYS failed days in a row the owner gets one email.
//
// The dump is plain SQL (one statement per line, apart from the CREATE statements, which are kept as
// SQLite stores them), so `wrangler d1 execute --file` loads it: see worker/scripts/restore-backup.mjs.
// A Worker cannot call D1's export (the binding's dump() works only on databases created in D1's alpha
// period), so the dump reads each table through the binding, inside one batch (one SQLite transaction), so
// every table is from the same instant.

import { paragraph, panel, shell, footnote, escapeHtml } from "./emailkit";
import { localClock } from "./limits";
import { clock } from "./ring";

type Log = (event: string, data?: Record<string, unknown>) => void;

export interface AlertEmail {
  subject: string;
  text: string;
  html?: string;
}

/** Every key the job writes or deletes is `daily/YYYY-MM-DD.sql.gz`; nothing else is ever touched. */
export const BACKUP_PREFIX = "daily/";
const BACKUP_KEY = /^daily\/(\d{4}-\d{2}-\d{2})\.sql\.gz$/;
export const backupKeyFor = (dayKey: string): string => `${BACKUP_PREFIX}${dayKey}.sql.gz`;

export const DEFAULT_BACKUP_TIME = "03:00";
export const DEFAULT_KEEP_COPIES = 14;
export const MAX_KEEP_COPIES = 90;
export const DEFAULT_ALERT_AFTER_DAYS = 2;
/** A day is tried this many times (one per cron run) before it counts as a failed day. */
export const MAX_ATTEMPTS = 4;
/** A claim older than this without a result was abandoned (the run died) and may be taken again. */
export const BACKUP_CLAIM_TTL_MS = 10 * 60 * 1000;
/** A database larger than this is not dumped in one Worker run (128 MB of memory): the job fails visibly instead. */
export const MAX_DB_BYTES = 20 * 1024 * 1024;
/**
 * The owner is warned well before that ceiling: at this share the app's "Data and storage" turns amber and the
 * backup emails once a month; at BACKUP_URGENT_SHARE it emails again (storage_alerts, migration 0022).
 */
export const BACKUP_WARN_SHARE = 0.7;
export const BACKUP_URGENT_SHARE = 0.9;

/** The step that failed. A fixed word, so a log line or a stored error never holds data. */
export type BackupStep = "schema" | "too_large" | "schema_changed" | "read" | "encode" | "upload" | "verify" | "unknown";

class BackupStepError extends Error {
  constructor(readonly step: BackupStep) {
    super(step);
    this.name = "BackupStepError";
  }
}

// -- The dump ---------------------------------------------------------------------------------------

interface SchemaRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string;
}

/** SQLite's and Cloudflare's own tables are not part of the data. `_` is escaped because it is a LIKE wildcard. */
const SCHEMA_SQL =
  "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY rowid";

const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Placeholders for a line break inside a text value, so every INSERT stays on one line. */
const NEWLINE_MARKS = ["\u0001", "\u0002", "\u0003", "\u0004"];

/** A SQL literal for one value. Text keeps line breaks through replace(), which avoids a deep chain of `||`. */
export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  if (typeof value === "bigint") return value.toString();
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return `X'${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}'`;
  }
  if (Array.isArray(value)) return `X'${value.map((b) => Number(b).toString(16).padStart(2, "0")).join("")}'`;
  if (typeof value !== "string") throw new BackupStepError("encode");
  const text = value;
  const quoted = text.replace(/'/g, "''");
  if (!/[\r\n]/.test(quoted)) return `'${quoted}'`;
  const free = NEWLINE_MARKS.filter((m) => !text.includes(m));
  const lf = free[0];
  const cr = free[1];
  if (lf === undefined || cr === undefined) throw new BackupStepError("encode");
  let body = quoted.replace(/\r/g, cr).replace(/\n/g, lf);
  body = `replace('${body}', '${lf}', char(10))`;
  if (quoted.includes("\r")) body = `replace(${body}, '${cr}', char(13))`;
  return body;
}

export interface DumpResult {
  sql: string;
  tables: number;
  rows: number;
  /** D1's own size of the database (meta.size_after), or 0 when D1 did not say. */
  sizeBytes: number;
}

/** Reads the whole database (every table, from one instant) and returns it as SQL text. */
export async function dumpDatabase(db: D1Database, now: Date): Promise<DumpResult> {
  let schemaFirst: D1Result<SchemaRow>;
  try {
    schemaFirst = await db.prepare(SCHEMA_SQL).all<SchemaRow>();
  } catch {
    throw new BackupStepError("schema");
  }
  const size = Number((schemaFirst.meta as { size_after?: number } | undefined)?.size_after ?? 0);
  if (size > MAX_DB_BYTES) throw new BackupStepError("too_large");
  const objects = schemaFirst.results;
  const tables = objects.filter((o) => o.type === "table");

  // One batch is one transaction: the data and a second look at the schema are from the same instant.
  let results: D1Result<Record<string, unknown>>[];
  try {
    results = await db.batch<Record<string, unknown>>([db.prepare(SCHEMA_SQL), ...tables.map((t) => db.prepare(`SELECT * FROM ${quoteIdent(t.name)}`))]);
  } catch {
    throw new BackupStepError("read");
  }
  const schemaAgain = JSON.stringify(results[0]?.results ?? []);
  if (schemaAgain !== JSON.stringify(objects)) throw new BackupStepError("schema_changed");

  const lines: string[] = [
    "-- Comms Hub database backup. Load it into an empty database only (worker/scripts/restore-backup.mjs).",
    `-- Taken ${now.toISOString()}.`,
    "PRAGMA defer_foreign_keys=TRUE;",
  ];
  for (const t of tables) lines.push(`${t.sql};`);
  let rows = 0;
  tables.forEach((t, i) => {
    const data = results[i + 1]?.results ?? [];
    for (const row of data) {
      const names = Object.keys(row);
      lines.push(`INSERT INTO ${quoteIdent(t.name)} (${names.map(quoteIdent).join(", ")}) VALUES (${names.map((n) => sqlLiteral(row[n])).join(", ")});`);
    }
    rows += data.length;
    lines.push(`-- ${t.name}: ${data.length} rows`);
  });
  // Indexes, triggers and views last, so loading the rows is not slowed by them.
  for (const o of objects) if (o.type !== "table") lines.push(`${o.sql};`);
  return { sql: `${lines.join("\n")}\n`, tables: tables.length, rows, sizeBytes: size };
}

async function gzip(text: string): Promise<Uint8Array> {
  try {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new BackupStepError("encode");
  }
}

// -- Retention --------------------------------------------------------------------------------------

/**
 * Deletes the copies beyond the newest `keep`. Only a key that is exactly `daily/YYYY-MM-DD.sql.gz` is ever
 * considered, so nothing else in the bucket (or any other bucket: the job is only given this one) can go.
 */
export async function pruneBackups(bucket: R2Bucket, keep: number): Promise<number> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: BACKUP_PREFIX, cursor });
    for (const o of page.objects) if (BACKUP_KEY.test(o.key)) keys.push(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  keys.sort().reverse();
  const old = keys.slice(keep).filter((k) => BACKUP_KEY.test(k));
  for (let i = 0; i < old.length; i += 500) await bucket.delete(old.slice(i, i + 500));
  return old.length;
}

// -- The claim --------------------------------------------------------------------------------------

interface DayRow {
  day_key: string;
  status: "running" | "ok" | "failed";
  attempts: number;
  alerted_at: string | null;
}

/** Claims the day. Exactly one run gets true; a failed day (under the attempt limit) or an abandoned claim may be retaken. */
export async function claimBackup(db: D1Database, dayKey: string, now: Date): Promise<boolean> {
  const inserted = await db
    .prepare("INSERT OR IGNORE INTO db_backups (day_key, status, attempts, claimed_at) VALUES (?1, 'running', 1, ?2)")
    .bind(dayKey, now.toISOString())
    .run();
  if (inserted.meta.changes === 1) return true;
  const stale = new Date(now.getTime() - BACKUP_CLAIM_TTL_MS).toISOString();
  const retaken = await db
    .prepare(
      `UPDATE db_backups SET status = 'running', attempts = attempts + 1, claimed_at = ?2
       WHERE day_key = ?1 AND attempts < ?4 AND (status = 'failed' OR (status = 'running' AND claimed_at < ?3))`,
    )
    .bind(dayKey, now.toISOString(), stale, MAX_ATTEMPTS)
    .run();
  return retaken.meta.changes === 1;
}

// -- The alert --------------------------------------------------------------------------------------

export function composeBackupAlert(days: number, lastStep: string, now: Date): AlertEmail {
  const subject = "Comms Hub: the nightly database backup is failing";
  const rows = [
    paragraph(`The nightly backup of the call history has failed for ${days} days in a row. Calls are not affected.`),
    panel(
      "What this means",
      escapeHtml("The last good copy is getting older. The database is also protected by D1's own history (Time Travel, 7 days on the free plan and 30 on the paid plan), so nothing is lost yet."),
      "warn",
    ),
    panel("What to check", escapeHtml(`The last failing step was "${lastStep}". Look for db_backup_failed in the Worker logs, then see "Nightly database backup" in worker/README.md. You get no more of these emails until a backup succeeds and then fails again.`), "neutral"),
    footnote([`Sent ${now.toISOString().slice(0, 16).replace("T", " ")} UTC.`]),
  ].join("\n");
  return {
    subject,
    text: [
      `The nightly backup of the call history has failed for ${days} days in a row. Calls are not affected.`,
      "The last good copy is getting older. D1's own history (Time Travel) still covers the last 7 days on the free plan, 30 on the paid plan.",
      `The last failing step was "${lastStep}". Look for db_backup_failed in the Worker logs, then see "Nightly database backup" in worker/README.md.`,
      "You get no more of these emails until a backup succeeds and then fails again.",
      "",
    ].join("\n"),
    html: shell(subject, `Failed ${days} days in a row. Calls are not affected.`, rows),
  };
}

export type SizeLevel = "warn70" | "warn90";

const megabytes = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

export function composeSizeWarning(bytes: number, now: Date): AlertEmail {
  const percent = Math.round((bytes / MAX_DB_BYTES) * 100);
  const subject = `Comms Hub: the database is at ${percent}% of what the nightly backup can copy`;
  const lead = `The call database is ${megabytes(bytes)} MB. The nightly backup refuses a database over ${megabytes(MAX_DB_BYTES)} MB, so it will stop working if this keeps growing. Calls are not affected.`;
  const fix =
    "Choose how long recordings and transcripts are kept in the app (Settings, Data and storage), which frees space at the next cleanup. If the call log itself has grown this large, the backup needs to move to the D1 export (see \"Nightly database backup\" in worker/README.md).";
  const rows = [
    paragraph(lead),
    panel("What to do", escapeHtml(fix), "warn"),
    footnote([`Sent ${now.toISOString().slice(0, 16).replace("T", " ")} UTC. You get this at most once a month, and once more at 90%.`]),
  ].join("\n");
  return {
    subject,
    text: [lead, fix, "You get this at most once a month, and once more at 90%.", ""].join("\n"),
    html: shell(subject, `${megabytes(bytes)} MB of ${megabytes(MAX_DB_BYTES)} MB. Calls are not affected.`, rows),
  };
}

/** Emails once per month and level when the database passes BACKUP_WARN_SHARE (and BACKUP_URGENT_SHARE) of the ceiling. Never throws. */
export async function warnIfNearCeiling(deps: Pick<BackupDeps, "db" | "send" | "log">, bytes: number, now: Date): Promise<SizeLevel | null> {
  const level: SizeLevel | null = bytes >= MAX_DB_BYTES * BACKUP_URGENT_SHARE ? "warn90" : bytes >= MAX_DB_BYTES * BACKUP_WARN_SHARE ? "warn70" : null;
  if (!level) return null;
  const month = localClock(now).dayKey.slice(0, 7);
  try {
    const claim = await deps.db
      .prepare("INSERT OR IGNORE INTO storage_alerts (level, period_key, claimed_at) VALUES (?1, ?2, ?3)")
      .bind(level, month, now.toISOString())
      .run();
    if (claim.meta.changes !== 1) return null;
    try {
      await deps.send(composeSizeWarning(bytes, now));
    } catch {
      await deps.db.prepare("DELETE FROM storage_alerts WHERE level = ?1 AND period_key = ?2").bind(level, month).run();
      deps.log("db_size_warning_failed", { level });
      return null;
    }
    await deps.db.prepare("UPDATE storage_alerts SET emailed_at = ?3 WHERE level = ?1 AND period_key = ?2").bind(level, month, now.toISOString()).run();
    deps.log("db_size_warning_sent", { level });
    return level;
  } catch {
    // Migration 0022 not applied yet, or D1 refused: the warning waits, the backup is unaffected.
    deps.log("db_size_warning_failed", { level });
    return null;
  }
}

// -- The job ----------------------------------------------------------------------------------------

export interface BackupDeps {
  db: D1Database;
  /** The dedicated backup bucket; undefined when the binding is missing (the job then does nothing). */
  bucket: R2Bucket | undefined;
  send: (email: AlertEmail) => Promise<void>;
  /** BACKUP_TIME, BACKUP_KEEP_COPIES and BACKUP_ALERT_AFTER_DAYS as set. */
  backupTime?: string;
  keepCopies?: string;
  alertAfterDays?: string;
  log: Log;
}

export type BackupOutcome = "off" | "not_due" | "done" | "taken" | "ok" | "failed";

function whole(value: string | undefined, fallback: number, min: number, max: number, name: string, log: Log): number {
  const raw = (value ?? "").trim();
  if (raw === "") return fallback;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= min && n <= max) return n;
  log("config_error", { invalid: name });
  return fallback;
}

/** Sends the "backup is failing" email once per failing streak. Never throws. */
async function alertIfFailing(deps: BackupDeps, today: string, now: Date): Promise<void> {
  try {
    const after = whole(deps.alertAfterDays, DEFAULT_ALERT_AFTER_DAYS, 1, 30, "BACKUP_ALERT_AFTER_DAYS", deps.log);
    const rows = (await deps.db.prepare("SELECT day_key, status, attempts, alerted_at, error_code FROM db_backups ORDER BY day_key DESC LIMIT 60").all<DayRow & { error_code: string | null }>()).results;
    const streak: Array<DayRow & { error_code: string | null }> = [];
    for (const r of rows) {
      if (r.status === "ok") break;
      // Today's row still has attempts left, or is running: it is neither a failed day nor a good one yet.
      if (r.day_key >= today && r.attempts < MAX_ATTEMPTS) continue;
      streak.push(r);
    }
    const newest = streak[0];
    if (!newest || streak.length < after || streak.some((r) => r.alerted_at !== null)) return;
    const claimed = await deps.db
      .prepare("UPDATE db_backups SET alerted_at = ?2 WHERE day_key = ?1 AND alerted_at IS NULL")
      .bind(newest.day_key, now.toISOString())
      .run();
    if (claimed.meta.changes !== 1) return;
    try {
      await deps.send(composeBackupAlert(streak.length, newest.error_code ?? "unknown", now));
      deps.log("db_backup_alert_sent", { days: streak.length });
    } catch {
      await deps.db.prepare("UPDATE db_backups SET alerted_at = NULL WHERE day_key = ?1").bind(newest.day_key).run();
      deps.log("db_backup_alert_failed", { days: streak.length });
    }
  } catch {
    deps.log("db_backup_alert_failed", {});
  }
}

/**
 * Runs the backup when it is due. Returns what happened; a failure is recorded in D1 and logged as a fixed
 * step word, and only throws if D1 itself cannot be read (the cron then logs it as a failed job).
 */
export async function runDatabaseBackup(deps: BackupDeps, now: Date = new Date()): Promise<BackupOutcome> {
  if (!deps.bucket) return "off";
  const due = clock(deps.backupTime, DEFAULT_BACKUP_TIME, "BACKUP_TIME", deps.log);
  const { dayKey, minutes } = localClock(now);
  if (minutes < due) return "not_due";
  const db = deps.db;

  // The usual run, 95 times in 96, ends here with one read.
  const existing = await db.prepare("SELECT day_key, status, attempts, alerted_at FROM db_backups WHERE day_key = ?1").bind(dayKey).first<DayRow>();
  if (existing?.status === "ok") return "done";
  if (!(await claimBackup(db, dayKey, now))) {
    if (existing?.status === "failed") await alertIfFailing(deps, dayKey, now);
    return "taken";
  }

  const keep = whole(deps.keepCopies, DEFAULT_KEEP_COPIES, 1, MAX_KEEP_COPIES, "BACKUP_KEEP_COPIES", deps.log);
  let step: BackupStep = "unknown";
  try {
    step = "schema";
    const dump = await dumpDatabase(db, now);
    step = "encode";
    const bytes = await gzip(dump.sql);
    step = "upload";
    const key = backupKeyFor(dayKey);
    await deps.bucket.put(key, bytes, {
      httpMetadata: { contentType: "application/gzip" },
      customMetadata: { day: dayKey, tables: String(dump.tables), rows: String(dump.rows) },
    });
    step = "verify";
    const head = await deps.bucket.head(key);
    if (!head || head.size !== bytes.byteLength) throw new BackupStepError("verify");
    await db
      .prepare("UPDATE db_backups SET status = 'ok', finished_at = ?2, object_key = ?3, bytes = ?4, table_count = ?5, row_count = ?6, error_code = NULL WHERE day_key = ?1")
      .bind(dayKey, new Date().toISOString(), key, bytes.byteLength, dump.tables, dump.rows)
      .run();
    deps.log("db_backup", { day: dayKey, outcome: "ok", tables: dump.tables, rows: dump.rows, bytes: bytes.byteLength });
    // The new copy is safe; pruning is housekeeping and its failure does not undo the backup.
    try {
      const removed = await pruneBackups(deps.bucket, keep);
      if (removed > 0) deps.log("db_backup_pruned", { removed });
    } catch {
      deps.log("db_backup_prune_failed", {});
    }
    await warnIfNearCeiling(deps, dump.sizeBytes, now);
    return "ok";
  } catch (error) {
    const code: BackupStep = error instanceof BackupStepError ? error.step : step;
    deps.log("db_backup_failed", { day: dayKey, step: code, attempt: (existing?.attempts ?? 0) + 1 });
    await db
      .prepare("UPDATE db_backups SET status = 'failed', finished_at = ?2, error_code = ?3 WHERE day_key = ?1")
      .bind(dayKey, new Date().toISOString(), code)
      .run();
    await alertIfFailing(deps, dayKey, now);
    return "failed";
  }
}
