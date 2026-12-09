// Looks up two values the Hub's Keypad and the Android app need, and stores them in pass without printing them:
//   comms-hub/WEBRTC_CREDENTIAL_ID  the id of the telephony credential "N8 Builds Phone App" (tag comms-hub-app)
//   comms-hub/BUSINESS_NUMBER       the professional number in E.164, found by its last digits
// Run with: pass-env run -- node scripts/store-calling-values.mjs <last digits of the number> [--force]
// Needs TELNYX_API_KEY. Read-only on Telnyx. --force replaces entries that already exist.

import { spawnSync } from "node:child_process";

const BASE = "https://api.telnyx.com/v2";
const CREDENTIAL_TAG = "comms-hub-app";

const key = process.env.TELNYX_API_KEY;
const args = process.argv.slice(2);
const force = args.includes("--force");
const suffix = args.find((a) => /^\d{4,}$/.test(a));
if (!key || !suffix) {
  console.error("Usage: pass-env run -- node scripts/store-calling-values.mjs <last digits of the number> [--force]");
  process.exit(1);
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
  if (!res.ok) {
    console.error(`GET ${path.split("?")[0]} -> HTTP ${res.status}`);
    process.exit(1);
  }
  return (await res.json()).data ?? [];
}

const credentials = await get(`/telephony_credentials?filter[tag]=${encodeURIComponent(CREDENTIAL_TAG)}&page[size]=250`);
if (credentials.length !== 1) {
  console.error(`Expected one telephony credential tagged ${CREDENTIAL_TAG}, found ${credentials.length}. Run scripts/telnyx-setup-calling.mjs first.`);
  process.exit(1);
}

const numbers = (await get("/phone_numbers?page[size]=250")).filter((n) => String(n.phone_number ?? "").endsWith(suffix));
if (numbers.length !== 1 || !/^\+[1-9]\d{7,14}$/.test(numbers[0].phone_number)) {
  console.error(`Expected one number ending in ${suffix}, found ${numbers.length}.`);
  process.exit(1);
}

for (const [entry, value] of [
  ["comms-hub/WEBRTC_CREDENTIAL_ID", String(credentials[0].id)],
  ["comms-hub/BUSINESS_NUMBER", numbers[0].phone_number],
]) {
  const result = spawnSync("pass-env", ["set", entry, ...(force ? ["--force"] : [])], { input: value, stdio: ["pipe", "inherit", "inherit"] });
  if (result.status !== 0) {
    console.error(`pass-env set ${entry} failed.`);
    process.exit(1);
  }
}
