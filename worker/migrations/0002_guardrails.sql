-- Guardrails: a manual block list, the spending-limit alert claims, and a new call route.
-- 0001 is already applied to the live database and is never edited; this file only adds to it.

-- Numbers the owner blocked. A call from one of them is rejected without being answered.
-- number is E.164, created_at is a UTC ISO-8601 string.
CREATE TABLE blocked_numbers (
  number      TEXT PRIMARY KEY,
  note        TEXT,
  created_at  TEXT NOT NULL
);

-- One row per spending-limit email, so each limit emails at most once per period.
-- period_kind is 'daily' or 'monthly'; period_key is the America/Los_Angeles day (YYYY-MM-DD)
-- or month (YYYY-MM). A row is claimed first (claimed_at) and marked sent afterwards (emailed_at).
CREATE TABLE limit_alerts (
  period_kind  TEXT NOT NULL CHECK (period_kind IN ('daily', 'monthly')),
  period_key   TEXT NOT NULL,
  claimed_at   TEXT NOT NULL,
  emailed_at   TEXT,
  PRIMARY KEY (period_kind, period_key)
);

-- calls.route gains the value 'blocked'. SQLite cannot change a CHECK constraint in place, so the
-- table is rebuilt with the same columns and rows, and its indexes are created again.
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
  route                 TEXT CHECK (route IN ('assistant', 'voicemail', 'blocked')),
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
  updated_at            TEXT NOT NULL
);
INSERT INTO calls_new (
  call_session_id, call_control_id, call_leg_id, from_number, to_number, direction, started_at, received_at,
  screening, screening_signal, route, fallback_reason, status, answered_at, ended_at, duration_secs,
  hangup_cause, hangup_source, conversation_id, end_reason, recording_url, recording_started_at,
  recording_ended_at, recording_secs, updated_at
) SELECT
  call_session_id, call_control_id, call_leg_id, from_number, to_number, direction, started_at, received_at,
  screening, screening_signal, route, fallback_reason, status, answered_at, ended_at, duration_secs,
  hangup_cause, hangup_source, conversation_id, end_reason, recording_url, recording_started_at,
  recording_ended_at, recording_secs, updated_at
FROM calls;
DROP TABLE calls;
ALTER TABLE calls_new RENAME TO calls;
CREATE INDEX calls_from_number ON calls (from_number, received_at);
CREATE INDEX calls_received_at ON calls (received_at);
CREATE INDEX calls_control_id ON calls (call_control_id);
CREATE INDEX calls_conversation_id ON calls (conversation_id);
