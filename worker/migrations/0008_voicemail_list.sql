-- The voicemail list: numbers that skip the assistant and go straight to voicemail.
-- 0001 to 0006 are never edited; this file only adds to them. (0007 belongs to the Hub web app branch.)
--
-- A number here is answered with the voicemail greeting and may leave a message, which the owner gets
-- by email as usual. The Worker checks it on call.initiated, after the block list: a number on both
-- lists is blocked. A D1 failure here never stops a call; the call then goes on as if the number were
-- on neither list.
--   number      E.164, the caller's number as Telnyx sends it
--   note        why it was added, untrusted text ("added from a signed link")
--   created_at  UTC ISO-8601
CREATE TABLE voicemail_numbers (
  number      TEXT PRIMARY KEY,
  note        TEXT,
  created_at  TEXT NOT NULL
);
