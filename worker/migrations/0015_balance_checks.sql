-- The daily Telnyx balance check (src/balance.ts). 0001 to 0014 are never edited; this file only adds to them.
--
-- balance_checks: one row per Los Angeles day, claimed by the cron job before it asks Telnyx, so the balance
-- is read once a day even when the cron runs twice or late.
--   day_key        the Los Angeles calendar day, "2026-12-09"
--   status         'running' (claimed), 'ok' (balance read and handled) or 'failed' (released)
--   attempts       how many times the day was tried; a failed day is retried by the next cron runs, up to a limit
--   claimed_at     UTC ISO-8601 time of the latest claim; a 'running' claim older than ten minutes was abandoned
--   checked_at     when the day last ended, as 'ok' or 'failed'
--   balance_cents  the balance Telnyx reported, in US cents (negative when the account owes money)
--   error_code     a short fixed word for what failed (never a message, never an answer from Telnyx)
--   alerted_at     when the "balance check is failing" email for the failing streak this day belongs to was sent
CREATE TABLE balance_checks (
  day_key        TEXT PRIMARY KEY,
  status         TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')),
  attempts       INTEGER NOT NULL DEFAULT 1,
  claimed_at     TEXT NOT NULL,
  checked_at     TEXT,
  balance_cents  INTEGER,
  error_code     TEXT,
  alerted_at     TEXT
);

-- balance_alerts: one row per low-balance period, so the owner gets one email per period and not one per day.
-- A period opens on the day the balance is found below LOW_BALANCE_DOLLARS and closes on the first day it is
-- found back at or above it (closed_day); only then can the next low balance email again. The unique index
-- allows a single open period (closed_day IS NULL) at a time.
--   opened_day     the day the balance was first found low
--   claimed_at     UTC ISO-8601 time the email was claimed; an unsent claim older than two minutes may be taken again
--   emailed_at     when the email went out
--   balance_cents  the balance that opened the period
--   closed_day     the day the balance was found back above the threshold; NULL while the period is open
CREATE TABLE balance_alerts (
  opened_day     TEXT PRIMARY KEY,
  claimed_at     TEXT NOT NULL,
  emailed_at     TEXT,
  balance_cents  INTEGER NOT NULL,
  closed_day     TEXT
);
CREATE UNIQUE INDEX balance_alerts_one_open ON balance_alerts ((1)) WHERE closed_day IS NULL;
