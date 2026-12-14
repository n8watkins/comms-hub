-- Phone lines (src/lines.ts, worker/README.md "Lines"). 0001 to 0023 are never edited; this file only adds to them.
-- It needs none of 0018 to 0021: texting's tables (0021) are never named here, so it applies on a database
-- that has 0001 to 0020, 0022 and 0023 only, as the live one does.
--
-- lines: one row per business phone number the account answers. The default line (is_default 1, exactly one)
-- takes every call to a number that is not listed, as every call did before lines existed.
--   id                  short lowercase word, the line's key everywhere ("n8builds")
--   account_id          reserved for an account that owns lines later; always null for now
--   name                what the owner sees beside the icon ("n8builds.dev")
--   number              the line's own number, E.164, or null while it is not set (the default line then uses the
--                       BUSINESS_NUMBER secret for outgoing calls). Real numbers never live in the repository: they
--                       are set on the live database with scripts/line-set.mjs.
--   position            order in lists, smallest first
--   icon                the icon set this Worker serves for the line ("n8"), or null for name only
--   chip_bg, chip_fg    the line's chip colors in the Hub; must keep 4.5:1 contrast
--   assistant_id        the line's Telnyx AI assistant; null means the ASSISTANT_ID secret on the default line and
--                       no assistant (voicemail) on any other
--   booking_calendar_id where the receptionist writes this line's holds; null means GOOGLE_CALENDAR_ID
--   summary_email       where this line's call emails go; null means EMAIL_TO
--   contact_label       the Google contact label a contact saved from this line's calls gets; null means the
--                       LABEL_N8BUILDS var on the default line and LABEL_TECHFORPROS on techforpros, else the name
--   texting             reserved for texting per line (built later, switched off); always 0 for now
CREATE TABLE lines (
  id                   TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 32 AND id NOT GLOB '*[^a-z0-9-]*'),
  account_id           TEXT,
  name                 TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  number               TEXT UNIQUE CHECK (number IS NULL OR number GLOB '+[1-9]*'),
  is_default           INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  position             INTEGER NOT NULL DEFAULT 0,
  icon                 TEXT,
  chip_bg              TEXT NOT NULL,
  chip_fg              TEXT NOT NULL,
  assistant_id         TEXT,
  booking_calendar_id  TEXT,
  summary_email        TEXT,
  contact_label        TEXT,
  texting              INTEGER NOT NULL DEFAULT 0 CHECK (texting IN (0, 1)),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE UNIQUE INDEX lines_one_default ON lines (is_default) WHERE is_default = 1;

-- The line every database has: the one that existed before lines did. No number: the live number is set with
-- scripts/line-set.mjs, and until then the default line takes every call, exactly as before.
INSERT INTO lines (id, name, is_default, position, icon, chip_bg, chip_fg, created_at, updated_at)
VALUES ('n8builds', 'n8builds.dev', 1, 0, 'n8', '#000924', '#ffffff', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- line_settings: the settings one line has of its own. A null column means "Same as all lines": the shared value
-- (owner_settings, or the vars) decides. No row means every setting is shared.
--   take_all   1 = the receptionist takes every call on this line, 0 = it does not, null = same as all lines
--   schedule   JSON {"schedules": [...]} as in owner_settings, or null = same as all lines
--   meetings   JSON object of the meeting settings this line sets itself (src/linesettings.ts), or null
--   updated_at UTC ISO-8601 time of the last save
CREATE TABLE line_settings (
  line_id     TEXT PRIMARY KEY REFERENCES lines (id),
  take_all    INTEGER CHECK (take_all IS NULL OR take_all IN (0, 1)),
  schedule    TEXT,
  meetings    TEXT,
  updated_at  TEXT NOT NULL
);

-- The line of everything stored per call. Null is read as the default line, so a row written by code that does
-- not know lines yet still shows up, on the default line.
ALTER TABLE calls ADD COLUMN line_id TEXT;
ALTER TABLE bookings ADD COLUMN line_id TEXT;
ALTER TABLE contact_suggestions ADD COLUMN line_id TEXT;
CREATE INDEX calls_line_received ON calls (line_id, received_at);

-- Past rows: an incoming call belongs to the line of the number that was called, an outgoing one to the line it
-- was placed from; anything unknown or empty to the default line.
UPDATE calls SET line_id = COALESCE(
  (SELECT l.id FROM lines l WHERE l.number IS NOT NULL
     AND l.number = CASE WHEN calls.direction = 'outgoing' THEN calls.from_number ELSE calls.to_number END),
  (SELECT l.id FROM lines l WHERE l.is_default = 1));

-- A booking belongs to the line of the call that made it.
UPDATE bookings SET line_id = COALESCE(
  (SELECT c.line_id FROM calls c WHERE bookings.call_control_id IS NOT NULL AND c.call_control_id = bookings.call_control_id
     ORDER BY c.received_at DESC LIMIT 1),
  (SELECT l.id FROM lines l WHERE l.is_default = 1));

-- A contact suggestion belongs to the line of the newest call from that number made before it.
UPDATE contact_suggestions SET line_id = COALESCE(
  (SELECT c.line_id FROM calls c WHERE c.from_number = contact_suggestions.phone AND c.received_at <= contact_suggestions.created_at
     ORDER BY c.received_at DESC LIMIT 1),
  (SELECT l.id FROM lines l WHERE l.is_default = 1));
