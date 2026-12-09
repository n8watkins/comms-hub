-- The daily list of calls ("Today's calls", CALL_EMAILS daily or both): one row per Los Angeles day,
-- claimed by the cron job before it sends, so the list goes out exactly once a day even when the cron
-- runs twice or late. 0001 to 0010 are never edited; this file only adds to them.
--   day_key       the Los Angeles calendar day the list is for, "2026-12-08"
--   claimed_at    UTC ISO-8601 time a cron run claimed the day; a claim older than two minutes without
--                 sent_at was abandoned and may be taken again; NULL after a failed send released it
--   sent_at       when the day was done: the email was sent, or there were no calls (call_count 0)
--   window_start  the calls listed were received after this time (the previous list's window_end)
--   window_end    and up to this time
--   call_count    how many calls the list held; 0 means no email was sent
CREATE TABLE call_digests (
  day_key       TEXT PRIMARY KEY,
  claimed_at    TEXT,
  sent_at       TEXT,
  window_start  TEXT,
  window_end    TEXT,
  call_count    INTEGER
);
