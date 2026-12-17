// Publishes an Android app build: uploads the APK to the R2 bucket comms-hub-app-builds and records it in
// the D1 table app_builds, so GET /api/app/latest and the Hub's "Get the app" page serve it.
// Run (from the repo root) with: node scripts/publish-app-build.mjs <path to apk> [--notes "text"] [--dry-run]
//
// Steps, in this order, each one stopping the script on failure:
//   1. Read versionCode and versionName from the APK with aapt2 (Android SDK build-tools).
//   2. Ask the live database for the published versionCodes and refuse a build that is not higher than the newest.
//   3. Hash and size the file, upload it to R2, then insert the row. The row comes last, so a build is
//      never advertised before its file is there; a failed insert leaves only an unused object.
//   4. Print which older builds are beyond the newest 3. Nothing is ever deleted by this script.
//
// No secrets pass through this script. Wrangler uses the Cloudflare login it already has (run it as
// `pass-env run -- node scripts/publish-app-build.mjs ...` if that login comes from a pass entry).
//   --dry-run   do steps 1 and 2 and print what would be uploaded, without writing anything.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { configArgs } from "./lib/wrangler-config.mjs";
import { assertNewer, buildKey, cleanNotes, insertStatement, parseBadging, planRetention } from "./lib/app-build.mjs";

const BUCKET = "comms-hub-app-builds";
const DATABASE = "comms-hub-calls";
const workerDir = fileURLToPath(new URL("../worker/", import.meta.url));

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { apk: null, notes: "", dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--notes") {
      const value = argv[++i];
      if (value === undefined) fail("--notes needs the text after it.");
      out.notes = value;
    } else if (a === "--dry-run") out.dryRun = true;
    else if (a.startsWith("--")) fail(`Unknown option ${a}.`);
    else if (out.apk === null) out.apk = a;
    else fail("Give exactly one APK path.");
  }
  if (out.apk === null) fail('Usage: node scripts/publish-app-build.mjs <path to apk> [--notes "text"] [--dry-run]');
  return out;
}

/** The newest aapt2 under the Android SDK's build-tools, or a plain failure. */
function findAapt2() {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? join(homedir(), ".local/share/android/sdk");
  const tools = join(sdk, "build-tools");
  const versions = existsSync(tools) ? readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).reverse() : [];
  for (const v of versions) {
    const candidate = join(tools, v, "aapt2");
    if (existsSync(candidate)) return candidate;
  }
  return fail(`aapt2 was not found under ${tools}. Install Android SDK build-tools (sdkmanager "build-tools;36.0.0") or set ANDROID_HOME.`);
}

function sha256Of(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path).on("data", (d) => hash.update(d)).on("end", () => resolveHash(hash.digest("hex"))).on("error", reject);
  });
}

function wrangler(args) {
  return execFileSync("npx", ["wrangler", ...configArgs(workerDir), ...args], { cwd: workerDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
}

/** Version codes already published, from the live database, newest first. */
function publishedCodes() {
  const raw = wrangler(["d1", "execute", DATABASE, "--remote", "--json", "--command", "SELECT version_code FROM app_builds ORDER BY version_code DESC"]);
  const parsed = JSON.parse(raw.slice(raw.indexOf("[")));
  return (parsed[0]?.results ?? []).map((r) => Number(r.version_code));
}

const args = parseArgs(process.argv.slice(2));
const apk = resolve(args.apk);
if (!existsSync(apk) || !statSync(apk).isFile()) fail(`${apk} is not a file.`);

let badging;
try {
  badging = parseBadging(execFileSync(findAapt2(), ["dump", "badging", apk], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
} catch (error) {
  fail(`Could not read the APK: ${error instanceof Error ? error.message : String(error)}`);
}
const { versionCode, versionName, packageName } = badging;

const existing = publishedCodes();
try {
  assertNewer(versionCode, existing[0] ?? null);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const sizeBytes = statSync(apk).size;
const sha256 = await sha256Of(apk);
const notes = cleanNotes(args.notes);
console.log(`${packageName} ${versionName} (versionCode ${versionCode}), ${sizeBytes} bytes, sha256 ${sha256}`);
if (args.dryRun) {
  console.log("Dry run: nothing uploaded and nothing recorded.");
} else {
  const key = buildKey(versionCode);
  wrangler(["r2", "object", "put", `${BUCKET}/${key}`, "--remote", "--file", apk, "--content-type", "application/vnd.android.package-archive"]);
  console.log(`Uploaded ${key}.`);
  wrangler(["d1", "execute", DATABASE, "--remote", "--command", insertStatement({ versionCode, versionName, sizeBytes, sha256, notes, publishedAt: new Date().toISOString() })]);
  console.log(`Published: GET /api/app/latest now answers versionCode ${versionCode}.`);
}

const { remove } = planRetention(existing, versionCode);
if (remove.length) {
  console.log("Only the newest 3 builds are meant to stay. These older ones would be removed (this script removes nothing):");
  for (const code of remove) console.log(`  versionCode ${code}: R2 object ${BUCKET}/${buildKey(code)} and its app_builds row`);
} else {
  console.log("Nothing older to remove (3 builds or fewer).");
}
