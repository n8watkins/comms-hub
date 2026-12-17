// Places one real test call to the business number from the account's other Telnyx number, so the whole
// incoming path can be checked with one phone: the app rings first, then the cell, then the receptionist.
// Whoever answers hears a short "test caller" line, twice, so a receptionist call has caller words in its
// transcript (which is what makes the app's Messages entry and its notification appear). Then it hangs up.
// Run with: pass-env run -- node scripts/telnyx-test-call-business.mjs [last 4 digits of another line's number]
// With the digits, it calls that line (from the business number) instead, to test a second line the same way.
// Needs TELNYX_API_KEY and BUSINESS_NUMBER. Prints no number.
// Costs a little: one outgoing and one incoming leg, each billed by the minute, for about a minute.
// The Worker treats the incoming leg as a normal call. It ignores the outgoing leg placed here: it only
// acts on incoming calls and on legs that carry its own client_state.

const BASE = "https://api.telnyx.com/v2";
import { resourcePrefix } from "./lib/assistant-template.mjs";

const PREFIX = resourcePrefix(process.env);
const APP_NAME = `${PREFIX} Calls`;
// Long enough for the app step, the cell step and the receptionist picking up.
const RING_SECS = 75;
const WORDS = "Hi, this is a test caller. I need help building a booking website for my small business. Please have him call me back when he can. Thank you.";
// A plain stock voice, deliberately not the receptionist's, so the two sides are easy to tell apart.
const CALLER_VOICE = { voice: "female", language: "en-US" };
const SECOND_LINE_AFTER_SECS = 14;
const STAY_SECS = 30;

const { TELNYX_API_KEY: key, BUSINESS_NUMBER: businessNumber } = process.env;
// Optional: the last 4 digits of another line's number to call instead (for example a second business line).
const targetLast4 = process.argv[2];
if (!key || !businessNumber || (targetLast4 !== undefined && !/^\d{4}$/.test(targetLast4))) {
  console.error("Run with: pass-env run -- node scripts/telnyx-test-call-business.mjs [last 4 digits of the line to call] (needs TELNYX_API_KEY and BUSINESS_NUMBER)");
  process.exit(1);
}

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data: json?.data, errors: json?.errors };
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errorText = (r) => (Array.isArray(r.errors) ? r.errors.map((e) => `${e.code ?? ""} ${e.title ?? ""} ${e.detail ?? ""}`.trim()).join("; ") : "");

const apps = await call("GET", `/call_control_applications?filter[application_name][contains]=${encodeURIComponent(APP_NAME)}&page[size]=250`);
const app = (apps.data ?? []).find((a) => a.application_name === APP_NAME);
if (!app) {
  console.error(`Call Control application "${APP_NAME}" not found.`);
  process.exit(1);
}

const numbers = await call("GET", "/phone_numbers?page[size]=250");
let to = businessNumber;
if (targetLast4) {
  const target = (numbers.data ?? []).find((n) => n.status === "active" && n.phone_number.endsWith(targetLast4));
  if (!target) {
    console.error(`No active number ending in ${targetLast4} on this account.`);
    process.exit(1);
  }
  to = target.phone_number;
}
const others = (numbers.data ?? []).filter((n) => n.status === "active" && n.phone_number !== to);
if (others.length === 0) {
  console.error("The account has no second active number to call from.");
  process.exit(1);
}
const from = others[0].phone_number;

const dial = await call("POST", "/calls", { connection_id: app.id, to, from, timeout_secs: RING_SECS });
if (!dial.ok || !dial.data?.call_control_id) {
  console.error(`The dial was refused: HTTP ${dial.status} ${errorText(dial)}`);
  process.exit(1);
}
const id = dial.data.call_control_id;
const speakPath = `/calls/${encodeURIComponent(id)}/actions/speak`;
console.log(`Calling ${targetLast4 ? `the line ending in ${targetLast4}` : "the business number"} now, for up to ${RING_SECS} seconds.`);

// There is no webhook here, so "answered" is found by trying to speak: Telnyx refuses until the call is up.
const started = Date.now();
let spoke = false;
let lastRefusal = "";
while (Date.now() - started < (RING_SECS + 5) * 1000) {
  await wait(2000);
  const speak = await call("POST", speakPath, { payload: WORDS, ...CALLER_VOICE });
  if (speak.ok) {
    spoke = true;
    break;
  }
  lastRefusal = `HTTP ${speak.status} ${errorText(speak)}`;
  if (speak.status === 404 || /ended|no longer active|not found/i.test(errorText(speak))) break;
}

if (!spoke) {
  await call("POST", `/calls/${encodeURIComponent(id)}/actions/hangup`, {});
  console.log("Nobody answered: not the app, not the cell, not the receptionist.");
  if (lastRefusal) console.log(`Last answer from Telnyx to "speak": ${lastRefusal}`);
  process.exit(1);
}

console.log(`Answered after about ${Math.round((Date.now() - started) / 1000)} seconds; the test caller is speaking.`);
// Said again once any greeting is over, so the words land in the transcript.
await wait(SECOND_LINE_AFTER_SECS * 1000);
const again = await call("POST", speakPath, { payload: WORDS, ...CALLER_VOICE });
if (!again.ok) console.log("The call ended before the second line (the other side hung up).");
else await wait((STAY_SECS - SECOND_LINE_AFTER_SECS) * 1000);
await call("POST", `/calls/${encodeURIComponent(id)}/actions/hangup`, {});
console.log("Hung up.");
