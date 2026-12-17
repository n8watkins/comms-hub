// Shows, and on request sets, what Telnyx needs so outgoing calls from the phone app (and the Hub's keypad)
// go through the call Worker (worker/README.md, "Outgoing calls"). Only two things are touched:
//   - the credential connection "<prefix> App": park the calls its users place, send their events to the
//     Worker's /telnyx/outbound, and show the business number as caller id on every outbound call;
//   - that connection's outbound voice profile: US and Canada only, and a ceiling on the per-minute rate,
//     so premium destinations are refused by Telnyx too.
//
// Run with:
//   pass-env run -- node scripts/telnyx-app-outbound.mjs
//       Prints the current settings and what would change. Changes nothing.
//   pass-env run -- node scripts/telnyx-app-outbound.mjs apply https://<the Worker's workers.dev address>
//       Makes the changes, then reads everything back.
// Needs TELNYX_API_KEY and BUSINESS_NUMBER (both in .env.pass). Prints no phone number and no key.
//
// Order matters: deploy the Worker with /telnyx/outbound first. Once parking is on, an outgoing call waits
// for the Worker; without it, every outgoing call from the app fails (incoming calls are not affected).
// To undo, set call_parking_enabled back to false in the portal (SIP Connections, "<prefix> App", Outbound,
// "Park outbound calls").

const BASE = "https://api.telnyx.com/v2";
import { resourcePrefix } from "./lib/assistant-template.mjs";

const PREFIX = resourcePrefix(process.env);
const CONNECTION_NAME = `${PREFIX} App`;
const EVENTS_PATH = "/telnyx/outbound";
const DESTINATIONS = ["US", "CA"];
// USD per minute. US and Canadian numbers cost about a cent; premium and Caribbean numbers cost far more.
const MAX_DESTINATION_RATE = 0.05;

const key = process.env.TELNYX_API_KEY;
const business = (process.env.BUSINESS_NUMBER ?? "").trim();
const args = process.argv.slice(2);
const applying = args[0] === "apply";
const usage = () => {
  console.error("Run with: pass-env run -- node scripts/telnyx-app-outbound.mjs [apply https://<worker address>]");
  console.error("Needs TELNYX_API_KEY and BUSINESS_NUMBER in the environment (see .env.pass).");
  process.exit(1);
};
if (!key || !/^\+1\d{10}$/.test(business) || !(args.length === 0 || (applying && args.length === 2))) usage();

let workerOrigin = null;
if (applying) {
  try {
    const url = new URL(args[1]);
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search) throw new Error("not a plain https origin");
    workerOrigin = url.origin;
  } catch {
    console.error("The Worker address must be a plain https origin, like https://<name>.<account>.workers.dev");
    process.exit(1);
  }
}

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    console.error(`${method} ${path.split("?")[0]} -> HTTP ${res.status}`);
    console.error(JSON.stringify((json?.errors ?? []).map((e) => ({ code: e.code, title: e.title, detail: e.detail }))).slice(0, 1500));
    process.exit(1);
  }
  return json?.data ?? json;
}

const callerIdWords = (value) => (!value ? "empty" : value === business ? "the business number" : "another number (not printed)");
const pathOf = (value) => {
  if (!value) return "not set";
  try {
    const u = new URL(value);
    return `${u.host}${u.pathname}`;
  } catch {
    return "not a URL";
  }
};

async function read() {
  const list = await call("GET", `/credential_connections?filter[connection_name][contains]=${encodeURIComponent(CONNECTION_NAME)}&page[size]=250`);
  const connection = (Array.isArray(list) ? list : []).find((c) => c.connection_name === CONNECTION_NAME);
  if (!connection) {
    console.error(`Connection "${CONNECTION_NAME}" not found. Run scripts/telnyx-setup-calling.mjs first.`);
    process.exit(1);
  }
  const profileId = connection.outbound?.outbound_voice_profile_id ?? null;
  const profile = profileId ? await call("GET", `/outbound_voice_profiles/${encodeURIComponent(profileId)}`) : null;
  return { connection, profile };
}

function show({ connection, profile }) {
  const o = connection.outbound ?? {};
  console.log(`Connection "${CONNECTION_NAME}":`);
  console.log(`  Park outbound calls (call_parking_enabled): ${o.call_parking_enabled === true ? "on" : "off"}`);
  console.log(`  Caller id override (ani_override):           ${callerIdWords(o.ani_override)}`);
  console.log(`  Override applies (ani_override_type):        ${o.ani_override_type ?? "not set"}`);
  console.log(`  Webhook URL:                                 ${pathOf(connection.webhook_event_url)}`);
  console.log(`  Webhook API version:                         ${connection.webhook_api_version ?? "not set"}`);
  if (!profile) {
    console.log("  Outbound voice profile:                      none attached");
    return;
  }
  console.log(`Outbound voice profile "${profile.name}":`);
  console.log(`  Enabled:                                     ${profile.enabled !== false ? "yes" : "no"}`);
  console.log(`  Allowed destinations:                        ${(profile.whitelisted_destinations ?? []).join(", ") || "none"}`);
  console.log(`  Highest per-minute rate allowed:             ${profile.max_destination_rate ?? "no limit"}`);
  console.log(
    `  Daily spending cap:                          ${profile.daily_spend_limit_enabled ? `${profile.daily_spend_limit} USD` : "off"}`,
  );
}

function wanted({ connection, profile }) {
  const o = connection.outbound ?? {};
  const changes = [];
  if (o.call_parking_enabled !== true) changes.push("park outbound calls");
  if (o.ani_override !== business) changes.push("caller id override to the business number");
  if (o.ani_override_type !== "always") changes.push('caller id override applies "always"');
  if (workerOrigin && connection.webhook_event_url !== `${workerOrigin}${EVENTS_PATH}`) changes.push(`webhook URL to ${EVENTS_PATH}`);
  if (!workerOrigin && !String(connection.webhook_event_url ?? "").endsWith(EVENTS_PATH)) changes.push(`webhook URL to <worker>${EVENTS_PATH}`);
  if (String(connection.webhook_api_version ?? "") !== "2") changes.push("webhook API version 2");
  if (profile) {
    const dest = [...(profile.whitelisted_destinations ?? [])].sort().join(",");
    if (dest !== [...DESTINATIONS].sort().join(",")) changes.push(`allowed destinations ${DESTINATIONS.join(", ")}`);
    if (Number(profile.max_destination_rate) !== MAX_DESTINATION_RATE) changes.push(`highest per-minute rate ${MAX_DESTINATION_RATE} USD`);
  }
  return changes;
}

const before = await read();
show(before);
const changes = wanted(before);
console.log("");
console.log(changes.length ? `To change: ${changes.join("; ")}.` : "Nothing to change.");
if (!applying) {
  if (changes.length) console.log("Nothing was changed. Run with: apply https://<the Worker's workers.dev address>");
  process.exit(0);
}
if (!before.profile) {
  console.error("The connection has no outbound voice profile. Run scripts/telnyx-setup-calling.mjs first.");
  process.exit(1);
}

await call("PATCH", `/credential_connections/${encodeURIComponent(before.connection.id)}`, {
  webhook_event_url: `${workerOrigin}${EVENTS_PATH}`,
  webhook_api_version: "2",
  outbound: { ...(before.connection.outbound ?? {}), call_parking_enabled: true, ani_override: business, ani_override_type: "always" },
});
await call("PATCH", `/outbound_voice_profiles/${encodeURIComponent(before.profile.id)}`, {
  name: before.profile.name,
  whitelisted_destinations: DESTINATIONS,
  max_destination_rate: MAX_DESTINATION_RATE,
});

console.log("");
console.log("Read back:");
const after = await read();
show(after);
const left = wanted(after);
// The PATCH must not have reset the connection's other outbound settings.
const moved = Object.keys(before.connection.outbound ?? {}).filter(
  (k) => !["call_parking_enabled", "ani_override", "ani_override_type"].includes(k) &&
    JSON.stringify(before.connection.outbound[k]) !== JSON.stringify(after.connection.outbound?.[k]),
);
if (moved.length) console.log(`Other outbound settings changed too: ${moved.join(", ")}`);
console.log(left.length ? `Still not as wanted: ${left.join("; ")}.` : "All set.");
process.exit(left.length || moved.length ? 1 : 0);
