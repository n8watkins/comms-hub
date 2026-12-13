-- When the Worker gave the call to the AI receptionist (UTC ISO-8601), claimed in one conditional statement
-- that also checks the spending limits and the number of assistant calls open at once (src/limits.ts,
-- claimAssistant). From this moment the call counts at the assistant's maximum length until its real length
-- is stored. Calls stored before this column existed have null and count once answered, as before.
ALTER TABLE calls ADD COLUMN assistant_started_at TEXT;
CREATE INDEX calls_assistant_started_at ON calls (assistant_started_at);
