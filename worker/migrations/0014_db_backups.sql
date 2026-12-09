-- The nightly database backup (src/backup.ts): one row per Los Angeles day, claimed by the cron job
-- before it dumps, so the dump is written once a day even when the cron runs twice or late.
-- 0001 to 0013 are never edited; this file only adds to them.
--   day_key       the Los Angeles calendar day the backup is for, "2026-12-08"
--   status        'running' (claimed), 'ok' (the copy is in R2 and was checked) or 'failed' (released)
--   attempts      how many times the day was tried; a failed day is retried by the next cron runs, up to a limit
--   claimed_at    UTC ISO-8601 time of the latest claim; a 'running' claim older than ten minutes was
--                 abandoned (the run died) and may be taken again
--   finished_at   when the day last ended, as 'ok' or 'failed'
--   object_key    the R2 key of the copy, set when status is 'ok'
--   bytes         the size of the compressed copy
--   table_count   how many tables the copy holds
--   row_count     how many rows the copy holds
--   error_code    a short fixed word for the step that failed (never a message, never call data)
--   alerted_at    when the "backup is failing" email for the failing streak this day belongs to was sent
CREATE TABLE db_backups (
  day_key      TEXT PRIMARY KEY,
  status       TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
  attempts     INTEGER NOT NULL DEFAULT 1,
  claimed_at   TEXT NOT NULL,
  finished_at  TEXT,
  object_key   TEXT,
  bytes        INTEGER,
  table_count  INTEGER,
  row_count    INTEGER,
  error_code   TEXT,
  alerted_at   TEXT
);
