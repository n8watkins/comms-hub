-- Android app builds the owner installs directly (no store). 0001 to 0012 are never edited; this file
-- only adds to them.
--
-- scripts/publish-app-build.mjs uploads the APK to the R2 bucket APP_BUILDS and then adds one row here.
-- GET /api/app/latest serves the row with the highest version_code; GET /api/app/download/<versionCode>
-- streams the object named by r2_key.
--   version_code   the app's integer versionCode; a new build must be higher than every row (the script checks)
--   version_name   the app's versionName, such as 0.1.2
--   size_bytes     the APK's size in bytes
--   sha256         lowercase hex SHA-256 of the APK, so the app can check what it downloaded
--   notes          short plain text for the owner; may be empty
--   published_at   UTC ISO-8601
--   r2_key         the object's key in APP_BUILDS
CREATE TABLE app_builds (
  version_code  INTEGER PRIMARY KEY,
  version_name  TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  notes         TEXT NOT NULL DEFAULT '',
  published_at  TEXT NOT NULL,
  r2_key        TEXT NOT NULL
);
