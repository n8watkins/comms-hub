-- Device tokens: how a client that cannot sign in through Cloudflare Access (the Android app) reaches
-- the owner API. 0001 to 0006 are never edited; this file only adds to them.
--
-- A token is created from a signed-in web session, shown once, and only its SHA-256 hash is kept here.
-- The token itself is 32 random bytes, so a plain hash is enough: it cannot be guessed or brute-forced.
-- Revoking a token deletes its row, so the next request with it gets 401.
--   id          short random id, used in the API to name the token (never the token itself)
--   name        what the owner called the device ("Pixel 9"), untrusted text
--   prefix      the first characters of the token, shown so the owner can tell tokens apart
--   created_at, last_used_at   UTC ISO-8601; last_used_at is refreshed at most every few minutes
CREATE TABLE device_tokens (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  token_hash    TEXT NOT NULL UNIQUE,
  prefix        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  last_used_at  TEXT
);
