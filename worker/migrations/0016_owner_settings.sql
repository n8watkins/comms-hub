-- The owner's ringing hours, set from the Android app (src/ringhours.ts). 0001 to 0015 are never edited; this file only adds to them.
--
-- owner_settings: at most one row (id is always 1). No row means the environment variables decide, as before.
--   take_all    1 = the receptionist takes every call until the owner turns this off
--   schedule    JSON: seven lists, Monday first, each a list of ring windows {"start": minute, "end": minute}
--               in minutes after midnight, America/Los_Angeles wall clock; a call rings the owner only inside one
--   updated_at  UTC ISO-8601 time of the last save
CREATE TABLE owner_settings (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  take_all    INTEGER NOT NULL DEFAULT 0 CHECK (take_all IN (0, 1)),
  schedule    TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
