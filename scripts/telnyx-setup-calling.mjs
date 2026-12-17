// Sets up what Telnyx needs before the call Worker can ring the owner first (RING_MODE, see worker/README.md,
// "Ringing the owner first"). It never touches the phone number, the assistant or the Worker.
//
// Run with:
//   pass-env run -- node scripts/telnyx-setup-calling.mjs [--android-push-credential <push credential id>]
//   pass-env run -- node scripts/telnyx-setup-calling.mjs password | pass-env set comms-hub/APP_SIP_PASSWORD
// Needs TELNYX_API_KEY. Safe to run again: everything is found by name and updated, never duplicated.
//
// What it does, in order:
//   1. Creates or updates the outbound voice profile "<prefix> Outbound" (US only, a daily spending cap).
//      Telnyx needs one for every outbound leg the Worker dials, to the app as well as to the cell.
//   2. Attaches it to the Call Control application "<prefix> Calls" (which must exist: telnyx-setup-routing.mjs).
//   3. Creates or updates the credential SIP connection "<prefix> App" for the phone app, with the same
//      outbound profile, and SIP URI calls allowed only from this account's own connections.
//   4. Creates the telephony credential "<prefix> Phone App" on that connection if there is none, and prints
//      its SIP username and the matching APP_SIP_URI. The password is never printed (see "password" below).
//   5. With --android-push-credential <id>: checks that push credential exists and attaches it to the connection.
//   6. Reads everything back and exits non-zero if anything is not as intended.
//
// The "password" command writes only the credential's SIP password to standard output, for piping straight
// into pass. It refuses to run when standard output is a terminal, so the password is never shown.
//
// None of these resources has a listed price of its own; calls placed through them are billed per minute
// (see the README for the rates).

import { randomBytes } from "node:crypto";
import { resourcePrefix } from "./lib/assistant-template.mjs";

const BASE = "https://api.telnyx.com/v2";
const PREFIX = resourcePrefix(process.env);
const APP_NAME = `${PREFIX} Calls`;
const PROFILE_NAME = `${PREFIX} Outbound`;
const CONNECTION_NAME = `${PREFIX} App`;
const CREDENTIAL_NAME = `${PREFIX} Phone App`;
const CREDENTIAL_TAG = "comms-hub-app";
// A cap on outbound spending per day, in USD, enforced by Telnyx (a few dollars covers many forwarded calls).
const DAILY_SPEND_LIMIT = "5.00";

const key = process.env.TELNYX_API_KEY;
const args = process.argv.slice(2);
const passwordMode = args[0] === "password";
const pushFlag = args.indexOf("--android-push-credential");
const pushCredentialId = pushFlag >= 0 ? args[pushFlag + 1] : undefined;
const known = passwordMode ? args.length === 1 : args.length === 0 || (pushFlag === 0 && args.length === 2 && /^[\w-]+$/.test(pushCredentialId ?? ""));
if (!key || !known) {
  console.error("Usage: pass-env run -- node scripts/telnyx-setup-calling.mjs [--android-push-credential <id>]");
  console.error("       pass-env run -- node scripts/telnyx-setup-calling.mjs password | pass-env set comms-hub/APP_SIP_PASSWORD");
  console.error("Needs TELNYX_API_KEY in the environment (see .env.pass).");
  process.exit(1);
}

const headers = { Authorization: `Bearer ${key}`, Accept: "application/json", "Content-Type": "application/json" };

// Errors are printed without the request body, so a password sent to Telnyx can never end up in a log.
async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    console.error(`${method} ${path.split("?")[0]} -> HTTP ${res.status}`);
    console.error(JSON.stringify((json?.errors ?? []).map((e) => ({ code: e.code, title: e.title, detail: e.detail })), null, 1).slice(0, 1500));
    process.exit(1);
  }
  return json?.data ?? json;
}

const asList = (value) => (Array.isArray(value) ? value : (value?.data ?? []));
const q = encodeURIComponent;

async function findCredentialConnection() {
  const list = asList(await call("GET", `/credential_connections?filter[connection_name][contains]=${q(CONNECTION_NAME)}&page[size]=250`));
  return list.find((c) => c.connection_name === CONNECTION_NAME) ?? null;
}

async function findCredential(connectionId) {
  const list = asList(await call("GET", `/telephony_credentials?filter[tag]=${q(CREDENTIAL_TAG)}&page[size]=250`));
  return list.find((c) => c.name === CREDENTIAL_NAME && String(c.resource_id ?? "").endsWith(String(connectionId)) && !c.expired) ?? null;
}

// -- password: only the SIP password, only into a pipe ------------------------------------------
if (passwordMode) {
  if (process.stdout.isTTY) {
    console.error("Refusing to print the password on a terminal. Pipe it: ... password | pass-env set comms-hub/APP_SIP_PASSWORD");
    process.exit(1);
  }
  const connection = await findCredentialConnection();
  const credential = connection ? await findCredential(connection.id) : null;
  if (!credential) {
    console.error(`No credential "${CREDENTIAL_NAME}" yet. Run the script without "password" first.`);
    process.exit(1);
  }
  // GET /telephony_credentials/{id} returns sip_password (OpenAPI schema TelephonyCredential).
  const full = await call("GET", `/telephony_credentials/${q(credential.id)}`);
  if (typeof full.sip_password !== "string" || full.sip_password === "") {
    console.error("Telnyx returned no sip_password for the credential.");
    process.exit(1);
  }
  process.stdout.write(full.sip_password);
  process.exit(0);
}

let failed = false;
function check(label, ok, detail = "") {
  if (!ok) failed = true;
  console.log(`  ${ok ? "OK      " : "NOT SET "} ${label}${detail ? `: ${detail}` : ""}`);
}

// 1. Outbound voice profile.
const profileBody = {
  name: PROFILE_NAME,
  enabled: true,
  traffic_type: "conversational",
  service_plan: "global",
  whitelisted_destinations: ["US"],
  daily_spend_limit: DAILY_SPEND_LIMIT,
  daily_spend_limit_enabled: true,
};
const profiles = asList(await call("GET", `/outbound_voice_profiles?filter[name][contains]=${q(PROFILE_NAME)}&page[size]=250`));
let profile = profiles.find((p) => p.name === PROFILE_NAME);
if (profile) {
  profile = await call("PATCH", `/outbound_voice_profiles/${profile.id}`, profileBody);
  console.log(`Outbound voice profile updated: ${profile.id}`);
} else {
  profile = await call("POST", "/outbound_voice_profiles", profileBody);
  console.log(`Outbound voice profile created: ${profile.id}`);
}
const profileId = String(profile.id);

// 2. Attach it to the Call Control application. PATCH needs the name and webhook URL, so the current
// values are sent back unchanged; only the outbound profile changes.
const apps = asList(await call("GET", "/call_control_applications?page[size]=250"));
const app = apps.find((a) => a.application_name === APP_NAME);
if (!app) {
  console.error(`No Call Control application named "${APP_NAME}". Run scripts/telnyx-setup-routing.mjs first.`);
  process.exit(1);
}
if (String(app.outbound?.outbound_voice_profile_id ?? "") !== profileId) {
  await call("PATCH", `/call_control_applications/${app.id}`, {
    application_name: app.application_name,
    webhook_event_url: app.webhook_event_url,
    outbound: { ...(app.outbound ?? {}), outbound_voice_profile_id: profileId },
  });
  console.log("Outbound voice profile attached to the Call Control application.");
}

// 3. Credential SIP connection for the phone app.
const connectionSettings = {
  connection_name: CONNECTION_NAME,
  active: true,
  anchorsite_override: "Latency",
  // Only this account's own connections (the Call Control application) may call the app by SIP address.
  sip_uri_calling_preference: "internal",
  outbound: { outbound_voice_profile_id: profileId },
  ...(pushCredentialId ? { android_push_credential_id: pushCredentialId } : {}),
};
if (pushCredentialId) {
  // Fails (and stops the script) when there is no such push credential.
  await call("GET", `/mobile_push_credentials/${q(pushCredentialId)}`);
}
let connection = await findCredentialConnection();
if (connection) {
  connection = await call("PATCH", `/credential_connections/${connection.id}`, connectionSettings);
  console.log(`Credential connection updated: ${connection.id}`);
} else {
  // The connection's own user name and password are required by the API but unused: the app signs in with
  // the telephony credential below. They are random, never printed and never stored.
  connection = await call("POST", "/credential_connections", {
    ...connectionSettings,
    user_name: `n8app${randomBytes(8).toString("hex")}`,
    password: randomBytes(32).toString("base64url"),
  });
  console.log(`Credential connection created: ${connection.id}`);
}
const connectionId = String(connection.id);

// 4. Telephony credential for the phone app (one per device).
let credential = await findCredential(connectionId);
if (!credential) {
  credential = await call("POST", "/telephony_credentials", { connection_id: connectionId, name: CREDENTIAL_NAME, tag: CREDENTIAL_TAG });
  console.log(`Telephony credential created: ${credential.id}`);
} else {
  console.log(`Telephony credential found: ${credential.id}`);
}

// 6. Read back.
console.log("Read back:");
const profileAfter = await call("GET", `/outbound_voice_profiles/${profileId}`);
check("Outbound voice profile enabled", profileAfter.enabled !== false);
check("Outbound voice profile allows US", (profileAfter.whitelisted_destinations ?? []).includes("US"), JSON.stringify(profileAfter.whitelisted_destinations));
check(
  "Outbound voice profile daily spend limit",
  profileAfter.daily_spend_limit_enabled === true && String(profileAfter.daily_spend_limit) === DAILY_SPEND_LIMIT,
  `${profileAfter.daily_spend_limit} USD, enabled ${profileAfter.daily_spend_limit_enabled}`,
);

const appAfter = await call("GET", `/call_control_applications/${app.id}`);
check("Call Control application outbound profile", String(appAfter.outbound?.outbound_voice_profile_id ?? "") === profileId, appAfter.outbound?.outbound_voice_profile_id ?? "missing");
check("Call Control application webhook URL unchanged", appAfter.webhook_event_url === app.webhook_event_url, appAfter.webhook_event_url ?? "missing");
// An unanswered caller waits while the owner's phones ring; a first-command timeout shorter than that would drop the call.
check(
  "Call Control application first-command timeout off",
  appAfter.first_command_timeout !== true,
  appAfter.first_command_timeout ? `on, ${appAfter.first_command_timeout_secs} seconds` : "off",
);

const connectionAfter = await call("GET", `/credential_connections/${connectionId}`);
check("App connection active", connectionAfter.active !== false);
check("App connection outbound profile", String(connectionAfter.outbound?.outbound_voice_profile_id ?? "") === profileId, connectionAfter.outbound?.outbound_voice_profile_id ?? "missing");
check("App connection SIP URI calls internal only", connectionAfter.sip_uri_calling_preference === "internal", connectionAfter.sip_uri_calling_preference ?? "missing");
if (pushCredentialId) {
  check("App connection Android push credential", connectionAfter.android_push_credential_id === pushCredentialId, connectionAfter.android_push_credential_id ?? "missing");
} else {
  console.log(`  (Android push credential not changed, it is: ${connectionAfter.android_push_credential_id || "not set"})`);
}

const credentialAfter = await call("GET", `/telephony_credentials/${q(credential.id)}`);
const username = credentialAfter.sip_username;
check("Telephony credential on the app connection", String(credentialAfter.resource_id ?? "").endsWith(connectionId), credentialAfter.resource_id ?? "missing");
check("Telephony credential not expired", credentialAfter.expired !== true);
check("Telephony credential has a SIP username", typeof username === "string" && username.length > 0, username ?? "missing");

console.log("");
console.log(`SIP username: ${username}`);
console.log(`APP_SIP_URI:  sip:${username}@sip.telnyx.com`);
console.log("Next steps (each is one command; nothing secret is printed):");
console.log("  pass-env set comms-hub/APP_SIP_URI      (paste the APP_SIP_URI above)");
console.log("  pass-env run -- node scripts/telnyx-setup-calling.mjs password | pass-env set comms-hub/APP_SIP_PASSWORD");
console.log("  cd worker && pass-env pipe comms-hub/APP_SIP_URI -- npx wrangler secret put APP_SIP_URI");

process.exit(failed ? 1 : 0);
