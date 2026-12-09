-- One-time nonces for the app's Google sign-in. 0001 to 0010 are never edited; this file only adds to them
-- (0011 belongs to another change that lands separately).
--
-- The app asks GET /api/auth/google for a nonce, passes it to Google when it requests the ID token, and
-- Google puts it in the token's `nonce` claim. The Worker accepts a token only when its nonce is here, not
-- expired, and removes it in the same statement, so a captured ID token cannot be replayed.
--   nonce_hash   SHA-256 (hex) of the nonce; the nonce itself is never stored
--   expires_at   UTC ISO-8601; a few minutes after it was issued
CREATE TABLE google_nonces (
  nonce_hash  TEXT PRIMARY KEY,
  expires_at  TEXT NOT NULL
);
CREATE INDEX google_nonces_expires_at ON google_nonces (expires_at);
