-- Call page: transcripts, recordings kept in R2, and the voicemail email claim.
-- 0001 and 0002 are already applied to the live database and are never edited; this file only adds to them.

-- The conversation transcript of an assistant call, from `call.conversation.ended`.
-- One row per message, keyed by the call session id and the message's position.
-- role is stored as Telnyx sends it (the page shows "assistant" as Hazel and "user" as the caller).
-- sent_at is the message's own timestamp as UTC ISO-8601 when it had a readable one.
CREATE TABLE transcript_messages (
  call_session_id  TEXT NOT NULL,
  seq              INTEGER NOT NULL,
  role             TEXT NOT NULL,
  content          TEXT NOT NULL,
  sent_at          TEXT,
  PRIMARY KEY (call_session_id, seq)
);

-- The copy of a call's recording in R2. A row is created when `call.recording.saved` arrives
-- (stored_at empty, the copy not made yet) and completed when the audio is in the bucket.
-- r2_key is derived from the call session id. attempts and last_error help recover a failed copy.
CREATE TABLE call_recordings (
  call_session_id  TEXT PRIMARY KEY,
  recording_id     TEXT,
  r2_key           TEXT,
  size_bytes       INTEGER,
  content_type     TEXT,
  stored_at        TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_attempt_at  TEXT,
  last_error       TEXT,
  created_at       TEXT NOT NULL
);

-- Caller id name from call.initiated (for the voicemail email), and the claim for that email.
-- voicemail_claimed_at / voicemail_emailed_at make the voicemail email at-most-once per call.
ALTER TABLE calls ADD COLUMN caller_name TEXT;
ALTER TABLE calls ADD COLUMN voicemail_claimed_at TEXT;
ALTER TABLE calls ADD COLUMN voicemail_emailed_at TEXT;
