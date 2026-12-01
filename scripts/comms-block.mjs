// Prints a freshly signed link that blocks or unblocks a phone number on the Comms Hub call Worker.
// Run with: pass-env run -- node scripts/comms-block.mjs <block|unblock> <number in E.164> <Worker base URL> [days valid]
// Example:  pass-env run -- node scripts/comms-block.mjs block +15555550100 https://comms-hub-calls.<your-subdomain>.workers.dev
// Needs LINK_SECRET in the environment (see .env.pass). It calls no network service: it only computes
// the signature. Open the printed link on a phone or computer and press the button on the page; the
// link alone changes nothing. The link works for 30 days unless a number of days (1 to 365) is given.
//
// The signature must match worker/src/links.ts:
//   base64url( HMAC_SHA256(LINK_SECRET, `${action}\n${number}\n${expiry}`) ), expiry in unix seconds.

import { createHmac } from "node:crypto";

const [action, number, rawBase, rawDays = "30"] = process.argv.slice(2);
const secret = process.env.LINK_SECRET ?? "";

let origin = null;
try {
  const url = new URL(rawBase ?? "");
  if (url.protocol === "https:" && !url.search && !url.hash && url.pathname.replace(/\/+$/, "") === "") origin = url.origin;
} catch {
  // Reported below.
}
const days = Number(rawDays);

if (
  !["block", "unblock"].includes(action) ||
  !/^\+[1-9]\d{6,14}$/.test(number ?? "") ||
  !origin ||
  !Number.isInteger(days) ||
  days < 1 ||
  days > 365
) {
  console.error("Usage: pass-env run -- node scripts/comms-block.mjs <block|unblock> <number in E.164, like +15555550100> <https Worker base URL> [days valid, 1-365]");
  process.exit(1);
}
if (secret.length < 16) {
  console.error("LINK_SECRET is missing or too short. Run through pass-env (see .env.pass).");
  process.exit(1);
}

const expiry = Math.floor(Date.now() / 1000) + days * 24 * 60 * 60;
const signature = createHmac("sha256", secret).update(`${action}\n${number}\n${expiry}`).digest("base64url");
const query = new URLSearchParams({ action, number, exp: String(expiry), sig: signature });
console.log(`${origin}/blocklist?${query.toString()}`);
