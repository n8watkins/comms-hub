-- Texting (SMS) on the business number: built, and switched off by the TEXTING var (worker/README.md,
-- "Texting (built, switched off)"). Nothing reads or writes these tables while TEXTING is "off".
-- 0019 and 0020 belong to other branches; the numbers only have to rise.

-- One row per text, both directions. Times are UTC ISO-8601 strings.
-- id: this Worker's own id ("t_" + uuid), used by the API.
-- telnyx_id: Telnyx's message id. UNIQUE, so a redelivered webhook stores the message once. NULL only while
--   an outgoing text has not been accepted by Telnyx yet (or was refused before it got an id).
-- other_number: the other party, E.164 (or a short code's digits).
-- body: the words as sent or received ('' for a picture message without words). Pictures themselves are
--   never stored: only how many there were and their types (media_count, media_types, comma separated).
-- status: 'received' for incoming. Outgoing: 'sending' (claimed by the Worker, Telnyx not answered yet),
--   'queued', 'sent', 'delivered', 'failed', 'unconfirmed' (the carrier never confirmed delivery).
-- status_rank and status_at keep the newest status when Telnyx's events arrive out of order.
-- read_at: when the owner opened the conversation (incoming only; an outgoing text is never unread).
-- idempotency_key and request_hash: the app's key for one send, so a retried send goes out once.
CREATE TABLE text_messages (
  id               TEXT PRIMARY KEY,
  telnyx_id        TEXT UNIQUE,
  direction        TEXT NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
  other_number     TEXT NOT NULL,
  business_number  TEXT,
  body             TEXT NOT NULL,
  media_count      INTEGER NOT NULL DEFAULT 0,
  media_types      TEXT,
  parts            INTEGER,
  status           TEXT NOT NULL CHECK (status IN ('received', 'sending', 'queued', 'sent', 'delivered', 'failed', 'unconfirmed')),
  status_rank      INTEGER NOT NULL DEFAULT 0,
  status_at        TEXT,
  error_code       TEXT,
  error_title      TEXT,
  created_at       TEXT NOT NULL,
  sent_at          TEXT,
  completed_at     TEXT,
  read_at          TEXT,
  idempotency_key  TEXT UNIQUE,
  request_hash     TEXT
);
CREATE INDEX text_messages_number ON text_messages (other_number, created_at, id);
CREATE INDEX text_messages_created ON text_messages (created_at, id);
CREATE INDEX text_messages_unread ON text_messages (other_number) WHERE direction = 'incoming' AND read_at IS NULL;

-- Numbers that texted a STOP-type keyword (STOP, UNSUBSCRIBE, ...) and have not texted START since. The
-- Worker refuses to text them. Telnyx keeps its own block rule per messaging profile as well.
CREATE TABLE text_opt_outs (
  number        TEXT PRIMARY KEY,
  keyword       TEXT NOT NULL,
  opted_out_at  TEXT NOT NULL
);
