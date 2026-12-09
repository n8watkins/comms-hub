// Gives Telnyx the Firebase service-account key it needs to wake the Android app for a call, as an
// "Android push credential", without printing the key. Prints only the credential's id and alias.
// Run with: pass-env run -- node scripts/telnyx-create-push-credential.mjs <path to ...firebase-adminsdk....json>
// Needs TELNYX_API_KEY. Safe to run again: a credential with the same alias is reused, never duplicated.
//
// Telnyx API (checked 2026-12-09, "Creates a new mobile push credential"): POST /v2/mobile_push_credentials
// with { type: "android", alias, project_account_json_file: <the service-account JSON as an object> }.
//
// Afterwards attach it to the app's SIP connection:
//   pass-env run -- node scripts/telnyx-setup-calling.mjs --android-push-credential <id>
// and remove the key file from the PC: Telnyx keeps its own copy.

import { readFileSync } from "node:fs";

const BASE = "https://api.telnyx.com/v2";
const ALIAS = "Comms Hub Android";

const key = process.env.TELNYX_API_KEY;
const file = process.argv[2];
if (!key || !file) {
  console.error("Usage: pass-env run -- node scripts/telnyx-create-push-credential.mjs <path to the service-account JSON>");
  process.exit(1);
}

let account;
try {
  account = JSON.parse(readFileSync(file, "utf8"));
} catch {
  console.error("Could not read that file as JSON.");
  process.exit(1);
}
if (account.type !== "service_account" || !account.private_key || !account.client_email || !account.project_id) {
  console.error("That file is not a Firebase service-account key.");
  process.exit(1);
}
console.log(`Service-account key for Firebase project: ${account.project_id}`);

async function call(method, path, body, tolerate422 = false) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (res.status === 422 && tolerate422) return null;
  if (!res.ok) {
    // Error details only: Telnyx does not echo the key back in errors, and nothing else is printed.
    // `errors` is a list for most failures and an object keyed by field for validation failures.
    // Anything that could be key material is dropped before printing.
    const raw = JSON.stringify(json?.errors ?? json ?? "").slice(0, 600);
    const detail = /PRIVATE KEY|private_key/.test(raw) ? "(details withheld: they quote the key)" : raw;
    console.error(`${method} ${path} -> HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
    process.exit(1);
  }
  return json?.data;
}

const existing = (await call("GET", "/mobile_push_credentials?filter[type]=android&page[size]=250")) ?? [];
const match = existing.find((c) => c.alias === ALIAS);
if (match) {
  console.log(`An Android push credential named "${ALIAS}" already exists: ${match.id}`);
  console.log("Nothing was sent. To replace its key, delete that credential in the Telnyx portal first and run this again.");
  process.exit(0);
}

// The reference documents an object, but the API answered 422 "is invalid" for one on 2026-12-09, so the
// JSON text is tried as a second form before giving up.
let created = await call("POST", "/mobile_push_credentials", { type: "android", alias: ALIAS, project_account_json_file: account }, true);
if (!created?.id) {
  console.log("Telnyx refused the key as an object; trying it as JSON text.");
  created = await call("POST", "/mobile_push_credentials", { type: "android", alias: ALIAS, project_account_json_file: JSON.stringify(account) });
}
if (!created?.id) {
  console.error("Telnyx answered without a credential id.");
  process.exit(1);
}
console.log(`Created Android push credential "${created.alias}": ${created.id}`);
