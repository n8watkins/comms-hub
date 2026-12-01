-- Google Contacts cache, meeting holds and the one-time OAuth state.
-- Earlier migrations are already applied to the live database and are never edited; this file only adds.
-- All times are UTC ISO-8601 strings, all phone numbers are E.164.

-- One row per phone number of a Google contact. The email address is kept here (server side only) so a
-- confirmed meeting can invite a known contact; it is never sent to the assistant.
CREATE TABLE contacts_cache (
  phone          TEXT PRIMARY KEY,
  resource_name  TEXT NOT NULL,
  display_name   TEXT NOT NULL,
  first_name     TEXT NOT NULL,
  organization   TEXT NOT NULL,
  email          TEXT,
  is_personal    INTEGER NOT NULL CHECK (is_personal IN (0, 1)),
  refreshed_at   TEXT NOT NULL
);
CREATE INDEX contacts_cache_resource ON contacts_cache (resource_name);

-- Small key/value state for the contacts job: contacts_refreshed_at (last complete refresh) and
-- contacts_claimed_at (a refresh is running; an old claim is assumed abandoned).
CREATE TABLE google_state (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- A pending booking: a tentative hold on the calendar that the owner confirms or declines from the
-- summary email. status: pending -> confirming -> confirmed, or declined, or expired. 'interview' rows
-- hold no calendar event; they only flag the call so the owner coordinates it himself.
CREATE TABLE bookings (
  id               TEXT PRIMARY KEY,
  status           TEXT NOT NULL CHECK (status IN ('pending', 'confirming', 'confirmed', 'declined', 'expired', 'interview')),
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
  email_sent_at    TEXT
);
CREATE INDEX bookings_status_expiry ON bookings (status, expires_at);
CREATE INDEX bookings_call ON bookings (call_control_id);

-- "Save contact" and "Add this email" suggestions behind signed links in the summary email.
-- The email lives here, never in a link. status: open -> done.
CREATE TABLE contact_suggestions (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('new', 'email')),
  phone          TEXT NOT NULL,
  name           TEXT NOT NULL,
  organization   TEXT,
  email          TEXT,
  resource_name  TEXT,
  status         TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'done')),
  created_at     TEXT NOT NULL
);

-- State for the one-time Google consent flow. The row is deleted when the callback uses it.
CREATE TABLE oauth_states (
  state       TEXT PRIMARY KEY,
  verifier    TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

-- What the assistant may still do on one live call, enforced by the Worker. Keyed by the call control id
-- that Telnyx puts in every webhook tool request. find_count and hold_count are changed by atomic UPDATEs
-- with a limit in the WHERE clause); offered holds the times find_times returned in this call, as
-- "<kind>|<UTC ISO start>", and hold_time accepts nothing else.
CREATE TABLE call_tool_state (
  call_control_id  TEXT PRIMARY KEY,
  find_count       INTEGER NOT NULL DEFAULT 0,
  hold_count       INTEGER NOT NULL DEFAULT 0,
  offered          TEXT NOT NULL DEFAULT '[]',
  created_at       TEXT NOT NULL
);
