-- Which calls the owner has seen in the Hub, so a new call or voicemail is marked until he opens it.
-- 0001 to 0009 are never edited; this file only adds to them.
--   seen_at   UTC ISO-8601 time the owner first opened the call in the Hub (POST /api/calls/:id/seen),
--             NULL while it is new. A call the owner answered himself (answered_by set) counts as seen.
ALTER TABLE calls ADD COLUMN seen_at TEXT;

-- Every call stored before the Hub existed counts as seen, so the history does not open as all new.
UPDATE calls SET seen_at = received_at WHERE seen_at IS NULL;
