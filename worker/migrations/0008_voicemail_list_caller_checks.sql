-- The voicemail list, the carrier's caller verification, and fuller contact suggestions.
-- 0001 to 0006 are never edited; this file only adds to them. (0007 belongs to the Hub web app branch.)

-- The voicemail list: numbers that skip the assistant and go straight to voicemail.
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

-- The carrier's STIR/SHAKEN verdict on the caller's number, from call.initiated
-- (`shaken_stir_attestation`, `shaken_stir_validated`; Telnyx sends them only when the Call Control
-- application has inbound `shaken_stir_enabled`). NULL when Telnyx sent nothing.
--   caller_attestation            'A' (full), 'B' (partial) or 'C' (gateway); anything else is not stored
--   caller_attestation_validated  1 when Telnyx validated the signature, 0 when it did not, NULL unknown
ALTER TABLE calls ADD COLUMN caller_attestation TEXT;
ALTER TABLE calls ADD COLUMN caller_attestation_validated INTEGER;

-- Save contact keeps everything known about the caller: their job title, and a callback number that
-- differs from the number they called from.
ALTER TABLE contact_suggestions ADD COLUMN job_title TEXT;
ALTER TABLE contact_suggestions ADD COLUMN callback_phone TEXT;
