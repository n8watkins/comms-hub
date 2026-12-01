-- One row per call, keyed by the Telnyx call session id (present on every Call Control event).
-- All times are UTC ISO-8601 strings, all phone numbers are E.164.
-- Events can arrive out of order, so any event may create the row and every column is filled in
-- by whichever event carries it first (see src/calls.ts for the merge rules).
CREATE TABLE calls (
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
  route                 TEXT CHECK (route IN ('assistant', 'voicemail')),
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
CREATE INDEX calls_from_number ON calls (from_number, received_at);
CREATE INDEX calls_received_at ON calls (received_at);
CREATE INDEX calls_control_id ON calls (call_control_id);
CREATE INDEX calls_conversation_id ON calls (conversation_id);

-- Every Call Control event that was fully handled, keyed by Telnyx's event id. A delivery whose id
-- is here is skipped. payload_keys holds the sorted NAMES of the payload fields (never values) so
-- the first real calls show exactly what Telnyx sends.
CREATE TABLE events (
  event_id         TEXT PRIMARY KEY,
  event_type       TEXT NOT NULL,
  call_session_id  TEXT,
  occurred_at      TEXT,
  received_at      TEXT NOT NULL,
  payload_keys     TEXT NOT NULL
);
CREATE INDEX events_call ON events (call_session_id, received_at);

-- One row per post-conversation insight delivery, keyed by the conversation id.
-- email_claimed_at / emailed_at make the summary email at-most-once per conversation.
CREATE TABLE insights (
  conversation_id  TEXT PRIMARY KEY,
  call_session_id  TEXT,
  matched_by       TEXT CHECK (matched_by IN ('id', 'recent')),
  insight_group_id TEXT,
  summary_json     TEXT NOT NULL,
  received_at      TEXT NOT NULL,
  email_claimed_at TEXT,
  emailed_at       TEXT
);
