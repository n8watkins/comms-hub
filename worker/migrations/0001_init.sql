-- One row per inbound call, keyed by the Telnyx call id (CallSid).
-- All times are UTC ISO-8601 strings, all phone numbers are E.164.
CREATE TABLE calls (
  call_sid         TEXT PRIMARY KEY,
  from_number      TEXT NOT NULL,
  to_number        TEXT NOT NULL,
  received_at      TEXT NOT NULL,
  screening        TEXT NOT NULL CHECK (screening IN ('flagged', 'clear')),
  route            TEXT NOT NULL CHECK (route IN ('assistant', 'voicemail')),
  auth_method      TEXT NOT NULL,
  param_names      TEXT NOT NULL,
  status           TEXT,
  duration_secs    INTEGER,
  call_session_id  TEXT,
  end_reason       TEXT,
  recording_sid    TEXT,
  recording_url    TEXT,
  recording_secs   INTEGER,
  updated_at       TEXT NOT NULL
);
CREATE INDEX calls_from_number ON calls (from_number, received_at);
CREATE INDEX calls_received_at ON calls (received_at);

-- One row per post-conversation insight delivery, keyed by the conversation id.
-- email_claimed_at / emailed_at make the summary email at-most-once per conversation.
CREATE TABLE insights (
  conversation_id  TEXT PRIMARY KEY,
  call_sid         TEXT,
  matched_by       TEXT CHECK (matched_by IN ('id', 'recent')),
  insight_group_id TEXT,
  summary_json     TEXT NOT NULL,
  received_at      TEXT NOT NULL,
  email_claimed_at TEXT,
  emailed_at       TEXT
);
