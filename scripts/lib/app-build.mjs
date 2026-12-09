// The pure parts of scripts/publish-app-build.mjs (no file, process or network access), kept apart so the
// Worker's test suite can check them (worker/test/appbuilds.test.ts).

/** How many builds stay in the bucket; older ones are only ever listed, never removed, by the script. */
export const KEEP_BUILDS = 3;
export const MAX_NOTES_CHARS = 500;
const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/;

/**
 * Reads the package name, versionCode and versionName from the text of `aapt2 dump badging`, whose first
 * line looks like: package: name='com.example.app' versionCode='3' versionName='0.1.2' platformBuildVersionName='15'
 * Throws a plain sentence when something is missing or unusable.
 */
export function parseBadging(text) {
  const line = /^package:(.*)$/m.exec(text)?.[1];
  if (!line) throw new Error("aapt2 did not print a package line, so this does not look like an APK.");
  const field = (name) => new RegExp(`(?:^|\\s)${name}='([^']*)'`).exec(line)?.[1];
  const packageName = field("name");
  const code = field("versionCode");
  const versionName = field("versionName");
  if (!packageName) throw new Error("The APK has no package name.");
  if (!code || !/^[1-9][0-9]{0,9}$/.test(code) || Number(code) > 2147483647) throw new Error(`The APK's versionCode is not a usable whole number (got ${code ?? "nothing"}).`);
  if (!versionName || !VERSION_NAME.test(versionName)) {
    throw new Error(`The APK's versionName must be 1 to 32 letters, digits, dots, dashes, plus signs or underscores (got ${versionName ?? "nothing"}).`);
  }
  return { packageName, versionCode: Number(code), versionName };
}

/** Throws unless `versionCode` is higher than the newest published one (null when nothing is published yet). */
export function assertNewer(versionCode, newestPublished) {
  if (newestPublished !== null && versionCode <= newestPublished) {
    throw new Error(
      `versionCode ${versionCode} is not higher than the newest published build (${newestPublished}). ` +
        "Raise versionCode in the app and build again; nothing was uploaded.",
    );
  }
}

/**
 * Which builds the bucket keeps once `incoming` is published: the newest KEEP_BUILDS by versionCode.
 * `existing` and the result's `remove` are lists of version codes; `remove` is only ever printed.
 */
export function planRetention(existing, incoming, keep = KEEP_BUILDS) {
  const all = [...new Set([...existing, incoming])].sort((a, b) => b - a);
  return { keep: all.slice(0, keep), remove: all.slice(keep) };
}

/** Notes as the Hub shows them: plain text, control characters dropped, cut at MAX_NOTES_CHARS. */
export function cleanNotes(text) {
  const cleaned = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .trim();
  return cleaned.length > MAX_NOTES_CHARS ? cleaned.slice(0, MAX_NOTES_CHARS).trimEnd() : cleaned;
}

/** A SQL string literal; the values reach D1 through `wrangler d1 execute --command`, so quotes are doubled. */
export function sqlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** The R2 key of a build; the Worker uses the same rule (worker/src/api/appbuilds.ts). */
export function buildKey(versionCode) {
  return `builds/${versionCode}.apk`;
}

/** The INSERT that makes an uploaded build the one the routes serve. */
export function insertStatement(build) {
  return (
    "INSERT INTO app_builds (version_code, version_name, size_bytes, sha256, notes, published_at, r2_key) VALUES (" +
    [build.versionCode, sqlString(build.versionName), build.sizeBytes, sqlString(build.sha256), sqlString(build.notes), sqlString(build.publishedAt), sqlString(buildKey(build.versionCode))].join(", ") +
    ")"
  );
}
