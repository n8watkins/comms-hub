-- A confirmed meeting the owner cancels from the app: bookings.status gains the value 'cancelled'.
-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt with the same columns and
-- rows, as in 0002 and 0004. 0005 is already applied to the live database and is never edited.
-- status: pending -> confirming -> confirmed -> cancelled, or declined, or expired. 'interview' rows hold
-- no calendar event. The new column rescheduled_at says when the owner last moved a confirmed meeting
-- from the app (empty until he does).
CREATE TABLE bookings_new (
  id               TEXT PRIMARY KEY,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'confirming', 'confirmed', 'declined', 'expired', 'interview', 'cancelled')),
  kind             TEXT NOT NULL,
  starts_at        TEXT,
  ends_at          TEXT,
  caller_number    TEXT,
  call_control_id  TEXT,
  guest_name       TEXT NOT NULL,
  guest_email      TEXT,
  email_is_new     INTEGER NOT NULL DEFAULT 0,
  reason           TEXT NOT NULL,
  event_id         TEXT,
  created_at       TEXT NOT NULL,
  expires_at       TEXT,
  decided_at       TEXT,
  email_sent_at    TEXT,
  rescheduled_at   TEXT
);
INSERT INTO bookings_new (
  id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email,
  email_is_new, reason, event_id, created_at, expires_at, decided_at, email_sent_at
) SELECT
  id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, guest_email,
  email_is_new, reason, event_id, created_at, expires_at, decided_at, email_sent_at
FROM bookings;
DROP TABLE bookings;
ALTER TABLE bookings_new RENAME TO bookings;
CREATE INDEX bookings_status_expiry ON bookings (status, expires_at);
CREATE INDEX bookings_call ON bookings (call_control_id);
