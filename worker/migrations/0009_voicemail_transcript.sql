-- The words of a voicemail, as speech to text produced them (src/transcribe.ts).
-- 0001 to 0008 are never edited; this file only adds to them. (0007 belongs to the Hub web app branch.)
-- Nothing is written here while VOICEMAIL_TRANSCRIPTION is "off" (the default); every column stays NULL.
--   voicemail_transcript         the text, trimmed and bounded; untrusted (it is what a caller said)
--   voicemail_transcript_status  'pending' (claimed, running), 'ready' (text stored), 'empty' (no words
--                                were heard) or 'failed' (no transcript; the recording still plays).
--                                NULL means transcription was never tried for this call.
--   voicemail_transcript_at      UTC ISO-8601 time of the last status change. A 'pending' row older than
--                                a few minutes is treated as failed (the Worker stopped part way).
ALTER TABLE calls ADD COLUMN voicemail_transcript TEXT;
ALTER TABLE calls ADD COLUMN voicemail_transcript_status TEXT
  CHECK (voicemail_transcript_status IN ('pending', 'ready', 'empty', 'failed'));
ALTER TABLE calls ADD COLUMN voicemail_transcript_at TEXT;
