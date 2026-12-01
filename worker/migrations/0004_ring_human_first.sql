-- Human-first routing: the owner's phone app, then his cell, then the assistant (see README).
-- 0001 to 0003 are already applied to the live database and are never edited; this file only adds to them.
--
-- calls.route gains the value 'human' (the owner took the call himself). SQLite cannot change a CHECK
-- constraint in place, so the table is rebuilt with the same columns and rows, as in 0002, with four new
-- columns:
--   answered_by           'app' or 'cell': which phone took a call on the human route.
--   app_ring_secs         how long the phone app rang (to its answer or to the end of that leg).
--   cell_ring_secs        how long the cell rang (to its answer or to the end of that leg).
--   human_leg_control_id  the call control id of the owner's leg that rang last, so a caller who hangs
--                         up while it rings can have it cancelled even when client_state is missing.
CREATE TABLE calls_new (
  call_session_id       TEXT PRIMARY KEY,
  call_control_id       TEXT,
  call_leg_id           TEXT,
  from_number           TEXT,
  to_number             TEXT,
  direction             TEXT,
  started_at            TEXT,
  received_at           TEXT NOT NULL,
  screening             TEXT CHECK (screening IN ('flagged', 'clear')),
  screening_signal      TEXT,
  route                 TEXT CHECK (route IN ('assistant', 'voicemail', 'blocked', 'human')),
  fallback_reason       TEXT,
  status                TEXT CHECK (status IN ('initiated', 'answered', 'completed')),
  answered_at           TEXT,
  ended_at              TEXT,
  duration_secs         INTEGER,
  hangup_cause          TEXT,
  hangup_source         TEXT,
  conversation_id       TEXT,
  end_reason            TEXT,
  recording_url         TEXT,
  recording_started_at  TEXT,
  recording_ended_at    TEXT,
  recording_secs        INTEGER,
  updated_at            TEXT NOT NULL,
  caller_name           TEXT,
  voicemail_claimed_at  TEXT,
  voicemail_emailed_at  TEXT,
  answered_by           TEXT CHECK (answered_by IN ('app', 'cell')),
  app_ring_secs         INTEGER,
  cell_ring_secs        INTEGER,
  human_leg_control_id  TEXT
);
INSERT INTO calls_new (
  call_session_id, call_control_id, call_leg_id, from_number, to_number, direction, started_at, received_at,
  screening, screening_signal, route, fallback_reason, status, answered_at, ended_at, duration_secs,
  hangup_cause, hangup_source, conversation_id, end_reason, recording_url, recording_started_at,
  recording_ended_at, recording_secs, updated_at, caller_name, voicemail_claimed_at, voicemail_emailed_at
) SELECT
  call_session_id, call_control_id, call_leg_id, from_number, to_number, direction, started_at, received_at,
  screening, screening_signal, route, fallback_reason, status, answered_at, ended_at, duration_secs,
  hangup_cause, hangup_source, conversation_id, end_reason, recording_url, recording_started_at,
  recording_ended_at, recording_secs, updated_at, caller_name, voicemail_claimed_at, voicemail_emailed_at
FROM calls;
DROP TABLE calls;
ALTER TABLE calls_new RENAME TO calls;
CREATE INDEX calls_from_number ON calls (from_number, received_at);
CREATE INDEX calls_received_at ON calls (received_at);
CREATE INDEX calls_control_id ON calls (call_control_id);
CREATE INDEX calls_conversation_id ON calls (conversation_id);
