-- Retention and storage (src/retention.ts, worker/README.md "Retention and storage"). 0001 to 0021 are never
-- edited; this file only adds to them, and needs none of 0018 to 0021 (texting's tables are never named here).
--
-- retention_settings: at most one row (id is always 1). No row means the owner never chose, and then nothing
-- the owner can see is ever deleted: both periods read as 'forever'.
--   recordings   how long recordings (voicemail and call audio) are kept
--   transcripts  how long what was said is kept (conversation lines, the receptionist's summary, voicemail words)
--   Each is one of '30d', '90d', '6m', '1y', '2y', 'forever'. The call log itself is never removed by these.
--   updated_at   UTC ISO-8601 time of the last save
CREATE TABLE retention_settings (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  recordings   TEXT NOT NULL CHECK (recordings IN ('30d', '90d', '6m', '1y', '2y', 'forever')),
  transcripts  TEXT NOT NULL CHECK (transcripts IN ('30d', '90d', '6m', '1y', '2y', 'forever')),
  updated_at   TEXT NOT NULL
);

-- What the cleanup removed, kept on the row so the clients can say "Recording removed after 90 days" instead of
-- looking broken. removed_after / transcript_removed_after hold the period word that applied ('90d').
ALTER TABLE call_recordings ADD COLUMN removed_at TEXT;
ALTER TABLE call_recordings ADD COLUMN removed_after TEXT;
ALTER TABLE calls ADD COLUMN transcript_removed_at TEXT;
ALTER TABLE calls ADD COLUMN transcript_removed_after TEXT;

-- Telnyx's own copies of recordings still to be deleted (DELETE /v2/recordings/{id}). A row stays until Telnyx
-- answers 2xx or 404, so a failed delete is tried again by a later cron run. last_error is a fixed word.
CREATE TABLE recording_deletes (
  recording_id     TEXT PRIMARY KEY,
  queued_at        TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_attempt_at  TEXT,
  last_error       TEXT
);

-- The cleanup's daily report: one row per America/Los_Angeles day, counts added by every run that did something.
CREATE TABLE retention_days (
  day_key              TEXT PRIMARY KEY,
  runs                 INTEGER NOT NULL DEFAULT 0,
  recordings_removed   INTEGER NOT NULL DEFAULT 0,
  transcripts_removed  INTEGER NOT NULL DEFAULT 0,
  telnyx_deleted       INTEGER NOT NULL DEFAULT 0,
  log_rows_pruned      INTEGER NOT NULL DEFAULT 0,
  people_deleted       INTEGER NOT NULL DEFAULT 0,
  failures             INTEGER NOT NULL DEFAULT 0,
  last_error           TEXT,
  last_run_at          TEXT NOT NULL
);

-- One row per "the database is getting close to the backup ceiling" email, so each level emails once a month.
-- level is 'warn70' or 'warn90'; period_key the America/Los_Angeles month (YYYY-MM).
CREATE TABLE storage_alerts (
  level       TEXT NOT NULL,
  period_key  TEXT NOT NULL,
  claimed_at  TEXT NOT NULL,
  emailed_at  TEXT,
  PRIMARY KEY (level, period_key)
);

-- The cleanup looks up old rows by time.
CREATE INDEX events_received_at ON events (received_at);
CREATE INDEX push_sends_claimed_at ON push_sends (claimed_at);
CREATE INDEX call_tool_state_created_at ON call_tool_state (created_at);
CREATE INDEX contact_suggestions_created_at ON contact_suggestions (created_at);
