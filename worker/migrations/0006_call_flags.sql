-- Call flags: what the assistant noticed about a call (sales pitch, refused to identify, abusive, ...).
-- 0001 to 0005 are never edited; this file only adds to them.
-- Flags are stored one row per flag so the history can be queried, for example
--   SELECT conversation_id FROM insight_flags WHERE flag = 'sales_pitch';
-- Only known flag values are ever written (the Worker checks them against a fixed list).
CREATE TABLE insight_flags (
  conversation_id  TEXT NOT NULL,
  flag             TEXT NOT NULL,
  PRIMARY KEY (conversation_id, flag)
);
CREATE INDEX insight_flags_flag ON insight_flags (flag, conversation_id);

-- How the call ended: message_taken, assistant_ended_early, caller_hung_up or timed_out. NULL for older calls.
ALTER TABLE insights ADD COLUMN ended_by TEXT;
