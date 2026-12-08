// Makes the one-time link that starts the Google consent flow (it opens on a phone).
// Run with: pass-env run -- node worker/scripts/google-connect-link.mjs https://<your worker address>
// The link is valid for one hour. It is signed with LINK_SECRET the same way src/links.ts signs Google
// links: signature = base64url( HMAC_SHA256(LINK_SECRET, "google:connect\nowner\n<expiry>") ), and
// test/google-oauth.test.ts pins both to one test vector.

import { createHmac } from "node:crypto";

const origin = (process.argv[2] ?? "").replace(/\/+$/, "");
const secret = process.env.LINK_SECRET ?? "";
if (!/^https:\/\/[^/\s]+$/.test(origin) || secret.length < 16) {
  console.error("Usage: pass-env run -- node worker/scripts/google-connect-link.mjs https://<worker address>");
  process.exit(1);
}
const expiry = Math.floor(Date.now() / 1000) + 60 * 60;
const signature = createHmac("sha256", secret).update(`google:connect\nowner\n${expiry}`).digest("base64url");
console.log(`${origin}/google/connect/owner/${expiry}/${signature}`);
