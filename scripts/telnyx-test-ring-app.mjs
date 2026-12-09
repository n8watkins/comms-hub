// Places one short test call to the owner's Android app, the same way the Worker rings it (a Call Control
// dial to APP_SIP_URI), so push, ringing, answering and sound can be checked with one phone.
// When the call is answered it says one sentence and hangs up. Unanswered, it stops ringing after 30 seconds.
// Run with: pass-env run -- node scripts/telnyx-test-ring-app.mjs
// Needs TELNYX_API_KEY, APP_SIP_URI and BUSINESS_NUMBER. Prints no number and no address.
// The Worker ignores this call: it only acts on incoming calls and on legs that carry its own client_state.

const BASE = "https://api.telnyx.com/v2";
const APP_NAME = "N8 Builds Calls";
const RING_SECS = 30;
const WORDS = "This is a test call from Comms Hub. If you can hear this, calling works. Goodbye.";

const { TELNYX_API_KEY: key, APP_SIP_URI: to, BUSINESS_NUMBER: from } = process.env;
if (!key || !to || !from) {
  console.error("Run with: pass-env run -- node scripts/telnyx-test-ring-app.mjs (needs TELNYX_API_KEY, APP_SIP_URI and BUSINESS_NUMBER)");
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
const errorText = (r) => (Array.isArray(r.errors) ? r.errors.map((e) => `${e.code ?? ""} ${e.title ?? ""}`.trim()).join("; ") : "");

const apps = await call("GET", `/call_control_applications?filter[application_name][contains]=${encodeURIComponent(APP_NAME)}&page[size]=250`);
const app = (apps.data ?? []).find((a) => a.application_name === APP_NAME);
if (!app) {
  console.error(`Call Control application "${APP_NAME}" not found.`);
  process.exit(1);
}

const dial = await call("POST", "/calls", { connection_id: app.id, to, from, timeout_secs: RING_SECS });
if (!dial.ok || !dial.data?.call_control_id) {
  console.error(`The dial was refused: HTTP ${dial.status} ${errorText(dial)}`);
  process.exit(1);
}
const id = dial.data.call_control_id;
console.log(`Ringing the app now, for up to ${RING_SECS} seconds.`);

// There is no webhook here, so "answered" is found by trying to speak: Telnyx refuses until the call is up.
const started = Date.now();
let spoke = false;
while (Date.now() - started < (RING_SECS + 5) * 1000) {
  await wait(2000);
  const speak = await call("POST", `/calls/${encodeURIComponent(id)}/actions/speak`, { payload: WORDS, voice: "female", language: "en-US" });
  if (speak.ok) {
    spoke = true;
    break;
  }
  // 404 or "call has already ended" means nobody answered or it was declined.
  if (speak.status === 404 || /ended|no longer active|not found/i.test(errorText(speak))) break;
}

if (spoke) {
  console.log(`Answered after about ${Math.round((Date.now() - started) / 1000)} seconds; speaking the test sentence.`);
  await wait(9000);
  await call("POST", `/calls/${encodeURIComponent(id)}/actions/hangup`, {});
  console.log("Hung up.");
} else {
  await call("POST", `/calls/${encodeURIComponent(id)}/actions/hangup`, {});
  console.log("Not answered: the app did not pick up, declined, or never rang.");
  process.exit(1);
}
