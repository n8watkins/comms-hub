// Moves a Google OAuth client's id and secret from the JSON file Google's console downloads into pass,
// without printing either value. Only names, lengths and yes/no checks are printed.
// Run with: node scripts/import-google-client.mjs <path to client_secret_....json> [--force]
// --force replaces entries that already exist (rotation).
//
// Afterwards, uncomment the two GOOGLE_CLIENT lines in .env.pass and remove the downloaded file.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// The call Worker's own address (WORKER_URL, see .env.example) plus the path Google sends the owner back to.
const WORKER_URL = (process.env.WORKER_URL ?? "").trim().replace(/\/+$/, "");
if (!/^https:\/\/[^/\s]+$/.test(WORKER_URL)) {
  console.error("WORKER_URL is missing or not https://host (the call Worker's address, no path). See .env.example.");
  process.exit(1);
}
const REDIRECT = `${WORKER_URL}/google/callback`;

const args = process.argv.slice(2);
const force = args.includes("--force");
const file = args.find((a) => !a.startsWith("--"));
if (!file) {
  console.error("Usage: node scripts/import-google-client.mjs <path to client_secret_....json> [--force]");
  process.exit(1);
}

let client;
try {
  client = JSON.parse(readFileSync(file, "utf8")).web;
} catch {
  console.error("Could not read that file as JSON.");
  process.exit(1);
}
if (!client) {
  console.error('The file has no "web" section: the client must be of type "Web application".');
  process.exit(1);
}
const { client_id: id, client_secret: secret, redirect_uris: redirects = [] } = client;
if (typeof id !== "string" || !id || typeof secret !== "string" || !secret) {
  console.error("The file has no client id or no client secret.");
  process.exit(1);
}

const redirectOk = redirects.length === 1 && redirects[0] === REDIRECT;
console.log(`Client id: ${id.length} characters, ends with .apps.googleusercontent.com: ${id.endsWith(".apps.googleusercontent.com") ? "yes" : "no"}`);
console.log(`Client secret: ${secret.length} characters`);
console.log(`Redirect address is exactly the Worker's callback: ${redirectOk ? "yes" : "NO"}`);
if (!redirectOk) {
  console.error(`Expected one redirect address, ${REDIRECT}. Fix the client in the Google console, download it again, and rerun.`);
  process.exit(1);
}

for (const [entry, value] of [
  ["comms-hub/GOOGLE_CLIENT_ID", id],
  ["comms-hub/GOOGLE_CLIENT_SECRET", secret],
]) {
  const result = spawnSync("pass-env", ["set", entry, ...(force ? ["--force"] : [])], { input: value, stdio: ["pipe", "inherit", "inherit"] });
  if (result.status !== 0) {
    console.error(`pass-env set ${entry} failed.`);
    process.exit(1);
  }
}
