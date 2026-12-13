-- Phone notifications for the Android app (worker/src/push). 0001 to 0015 are never edited; this file
-- only adds to them.
--
-- Each signed-in phone (a row in device_tokens) may give the Worker its Firebase Cloud Messaging id, so
-- the Worker can tell it about a new message, a voicemail or a meeting hold. Revoking the device deletes
-- the row and with it the id.
--   push_token     the phone's FCM registration token or Firebase Installation ID; NULL until the app
--                  registers one, and set back to NULL when FCM answers that it is unregistered
--   push_token_at  UTC ISO-8601 time it was last registered
ALTER TABLE device_tokens ADD COLUMN push_token TEXT;
ALTER TABLE device_tokens ADD COLUMN push_token_at TEXT;

-- One row per notification event, claimed before sending so a redelivered webhook notifies once.
--   event_key   what happened: message:<call session id>, voicemail:<call session id>, hold:<booking id>
--   claimed_at  UTC ISO-8601 time a send started; a claim older than two minutes without sent_at is
--               assumed abandoned and may be taken again
--   sent_at     UTC ISO-8601 time the send finished, NULL while it is in progress
CREATE TABLE push_sends (
  event_key   TEXT PRIMARY KEY,
  claimed_at  TEXT NOT NULL,
  sent_at     TEXT
);
