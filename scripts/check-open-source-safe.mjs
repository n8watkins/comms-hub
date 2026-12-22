// Fails when the repository holds something that belongs to one person: a real Cloudflare id or address, a
// phone number outside the reserved test ranges, an email address that is not an example, a home-folder path, a
// file that must stay local (settings, keys, recordings), or the name of a brand or person the project is not
// about (it is just "Comms Hub": brand names, owner names and business facts come from configuration).
//
//   node scripts/check-open-source-safe.mjs
//
// It reads the files git tracks, so it checks what would be published, not what happens to be on disk. It is a
// guard, not a proof: run gitleaks over the history as well (see README, "Before you publish").

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  .split("\0")
  .filter(Boolean);

const problems = [];
const problem = (file, line, what) => problems.push(`${file}${line ? `:${line}` : ""}  ${what}`);

// 1. Files that must never be tracked.
const FORBIDDEN_FILE = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$|pass$)[^/]+$/,
  /(^|\/)\.dev\.vars/,
  /(^|\/)wrangler\.local\.jsonc$/,
  /(^|\/)google-services\.json$/,
  /^brand\/local\//,
  /\.(jks|keystore|p12|pem)$/,
  /\.(mp3|wav|m4a|sqlite3?|db)$/,
];
for (const file of tracked) {
  if (FORBIDDEN_FILE.some((re) => re.test(file))) problem(file, 0, "must stay local and never be committed");
}

// 2. The templates must hold placeholders only.
function readTracked(file) {
  return tracked.includes(file) ? readFileSync(`${root}${file}`, "utf8") : null;
}
const worker = readTracked("worker/wrangler.jsonc");
if (worker !== null) {
  if (!/"database_id"\s*:\s*"0{8}(-0{4}){3}-0{12}"/.test(worker)) problem("worker/wrangler.jsonc", 0, "database_id is not the placeholder (put your own id in wrangler.local.jsonc)");
  for (const name of ["HUB_URL", "WORKER_URL", "OWNER_FIRST_NAME"]) {
    if (!new RegExp(`"${name}"\\s*:\\s*""`).test(worker)) problem("worker/wrangler.jsonc", 0, `${name} must be empty in the template`);
  }
}
const failover = readTracked("failover/wrangler.jsonc");
if (failover !== null) {
  if (!/"id"\s*:\s*"0{32}"/.test(failover)) problem("failover/wrangler.jsonc", 0, "the KV namespace id is not the placeholder");
  if (!/"MAIN_URL"\s*:\s*"https:\/\/comms-hub-calls\.your-subdomain\.workers\.dev"/.test(failover)) problem("failover/wrangler.jsonc", 0, "MAIN_URL is not the placeholder");
}

// 3. Text files: addresses, numbers, emails and paths.
const SKIP = [/package-lock\.json$/, /\.(png|webp|jpg|jpeg|gif|ico|woff2?|ttf|jar|apk|aab|zip|gz|svg)$/, /(^|\/)node_modules\//, /worker-configuration\.d\.ts$/, /^scripts\/check-open-source-safe\.mjs$/];
// Numbers that are documented as fictional: the 555-01xx block, and the examples the phone libraries use.
const FAKE_E164_PREFIXES = ["+12129760", "+1234567", "+33123", "+442071", "+442079", "+447700900", "+49151", "+49301", "+1900", "+1800", "+1888"];
const EMAIL_DOMAIN_OK = /(^|\.)(example\.(com|org|net|test|dev)|example|test|invalid|localhost|sip\.telnyx\.com|team\.cloudflareaccess\.com|users\.noreply\.github\.com)$/i;

// Names that must not appear anywhere in the repository (case-insensitive), with the three places that may.
const BRAND = [
  [/n8\s*builds/i, "a brand name"],
  [/tech\s*for\s*pros/i, "a brand name"],
  [/\bn8watkins\b/i, "a personal handle"],
  [/\bnathan\b/i, "a personal name"],
  [/\bwatkins\b/i, "a personal name"],
];
const BRAND_ALLOWED = new Set([
  "LICENSE", // the copyright holder, as MIT asks
  "worker/migrations/0024_lines.sql", // applied on the first deployment, so it cannot change: it seeds the first default line
  "worker/test/migrations.test.ts", // checks that seed
]);

for (const file of tracked) {
  if (!BRAND_ALLOWED.has(file)) {
    for (const [re, what] of BRAND) if (re.test(file)) problem(file, 0, `${what} in the file name`);
  }
}

for (const file of tracked) {
  if (SKIP.some((re) => re.test(file))) continue;
  const brandAllowed = BRAND_ALLOWED.has(file);
  let text;
  try {
    text = readFileSync(`${root}${file}`, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const at = index + 1;
    if (!brandAllowed) {
      for (const [re, what] of BRAND) {
        const m = re.exec(line);
        if (m) problem(file, at, `${what} (${m[0]}); the project is brand-agnostic, so this belongs in your own configuration`);
      }
    }
    for (const m of line.matchAll(/\b[a-z0-9-]+\.([a-z0-9-]+)\.workers\.dev\b/gi)) {
      if (!/^(your-subdomain|example|subdomain)$/i.test(m[1])) problem(file, at, `a real workers.dev address (${m[0].replace(/^[^.]+\./, "*.")})`);
    }
    for (const m of line.matchAll(/(?<![\w+])\+\d{10,15}\b/g)) {
      if (m[0].includes("555")) continue;
      if (FAKE_E164_PREFIXES.some((p) => m[0].startsWith(p))) continue;
      problem(file, at, `a phone number that is not in a reserved test range (${m[0].slice(0, 5)}...${m[0].slice(-2)})`);
    }
    for (const m of line.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
      if (EMAIL_DOMAIN_OK.test(m[1])) continue;
      problem(file, at, `an email address on a real domain (@${m[1]})`);
    }
    if (/\/home\/[a-z][a-z0-9_-]*\/|\/Users\/[A-Za-z][A-Za-z0-9_-]*\/|\/mnt\/c\/Users\/[A-Za-z]/.test(line)) problem(file, at, "a home-folder path");
  });
}

if (problems.length > 0) {
  console.error(`Not safe to publish: ${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`Checked ${tracked.length} tracked files: no personal ids, addresses, numbers, paths or brand names found.`);
