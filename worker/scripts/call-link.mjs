// Prints a signed link to the call page of one call, for a call that sent no email (one the owner
// answered himself) or an email that is gone.
// Run with: pass-env run -- node worker/scripts/call-link.mjs <call session id> https://<your worker address>
// Find the session id with:
//   npx wrangler d1 execute comms-hub-calls --remote --command "SELECT call_session_id, route, received_at FROM calls ORDER BY received_at DESC LIMIT 5"
// The link is valid for one day. It is signed with LINK_SECRET the same way src/links.ts signs call links:
// signature = base64url( HMAC_SHA256(LINK_SECRET, "view\n<session id>\n<expiry>") ), and
// test/callpage.test.ts pins both to one test vector. It calls no network service.

import { createHmac } from "node:crypto";

const [sessionId = "", rawOrigin = ""] = process.argv.slice(2);
const origin = rawOrigin.replace(/\/+$/, "");
const secret = process.env.LINK_SECRET ?? "";
// The same rule as isSessionId in src/links.ts.
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(sessionId) || !/^https:\/\/[^/\s]+$/.test(origin) || secret.length < 16) {
  console.error("Usage: pass-env run -- node worker/scripts/call-link.mjs <call session id> https://<worker address>");
  process.exit(1);
}
const expiry = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
const signature = createHmac("sha256", secret).update(`view\n${sessionId}\n${expiry}`).digest("base64url");
console.log(`${origin}/calls/${sessionId}/${expiry}/${signature}`);
