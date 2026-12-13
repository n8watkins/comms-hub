// Shows, and on request sets up, what Telnyx needs for texting on the business number (worker/README.md,
// "Texting (built, switched off)"). Texting stays off in the Worker (TEXTING=off) until the owner turns it on.
// Only these are touched:
//   - a messaging profile "Comms Hub texting": US and Canada only, its webhook at the Worker's
//     /telnyx/messaging (API version 2), and a daily spending cap at Telnyx as a second guard;
//   - the business number's messaging settings: attached to that profile.
// Carrier registration (10DLC, sole proprietor) is never done here: it needs the owner's own details and a
// code sent to his mobile, in the portal. This script only reports its state when the API shows it.
//
// Run with:
//   pass-env run -- node scripts/telnyx-setup-texting.mjs
//       Prints the current state and what would change. Changes nothing.
//   pass-env run -- node scripts/telnyx-setup-texting.mjs apply https://<the Worker's workers.dev address>
//       Creates (or corrects) the profile, sets its webhook and attaches the number, then reads it all back.
//   pass-env run -- node scripts/telnyx-setup-texting.mjs profile-id | pass-env set comms-hub/TELNYX_MESSAGING_PROFILE_ID
//       Only the profile's id, only into a pipe (the Worker sends texts with it).
// Needs TELNYX_API_KEY and BUSINESS_NUMBER (both in .env.pass). Prints no phone number and no key.
//
// Attaching the number does not send or receive anything by itself, but once it is attached, texts to the
// number reach the Worker's webhook; with TEXTING off the Worker acknowledges them and keeps nothing.

const BASE = "https://api.telnyx.com/v2";
const PROFILE_NAME = "Comms Hub texting";
const WEBHOOK_PATH = "/telnyx/messaging";
const DESTINATIONS = ["US", "CA"];
// USD a day, enforced by Telnyx on the profile. The Worker's own caps (TEXT_DAILY_CAP) come first; at about
// a cent a text, 50 texts a day is far below this.
const DAILY_SPEND_LIMIT = "2.00";

const key = process.env.TELNYX_API_KEY;
const business = (process.env.BUSINESS_NUMBER ?? "").trim();
const args = process.argv.slice(2);
const applying = args[0] === "apply";
const idMode = args[0] === "profile-id";
const usage = () => {
  console.error("Run with: pass-env run -- node scripts/telnyx-setup-texting.mjs [apply https://<worker address> | profile-id]");
  console.error("Needs TELNYX_API_KEY and BUSINESS_NUMBER in the environment (see .env.pass).");
  process.exit(1);
};
if (!key || !/^\+1\d{10}$/.test(business) || !(args.length === 0 || (applying && args.length === 2) || (idMode && args.length === 1))) usage();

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

/** One API request. `soft`: answer null on an error instead of stopping (for the reports that may not exist). */
async function call(method, path, body, soft = false) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    if (soft) return null;
    console.error(`${method} ${path.split("?")[0]} -> HTTP ${res.status}`);
    console.error(JSON.stringify((json?.errors ?? []).map((e) => ({ code: e.code, title: e.title, detail: e.detail }))).slice(0, 1500));
    process.exit(1);
  }
  return json?.data ?? json;
}

const pathOf = (value) => {
  if (!value) return "not set";
  try {
    const u = new URL(value);
    return `${u.host}${u.pathname}`;
  } catch {
    return "not a URL";
  }
};

async function findProfile() {
  const list = await call("GET", `/messaging_profiles?filter[name]=${encodeURIComponent(PROFILE_NAME)}&page[size]=250`);
  return (Array.isArray(list) ? list : []).find((p) => p.name === PROFILE_NAME) ?? null;
}

async function findNumber() {
  const list = await call("GET", `/phone_numbers?filter[phone_number]=${encodeURIComponent(business)}&page[size]=10`);
  const number = (Array.isArray(list) ? list : []).find((n) => n.phone_number === business) ?? null;
  if (!number) {
    console.error("The business number is not on this Telnyx account.");
    process.exit(1);
  }
  const messaging = await call("GET", `/phone_numbers/${encodeURIComponent(number.id)}/messaging`, undefined, true);
  return { id: number.id, messaging };
}

/** 10DLC state, read-only, when the API shows it. Never fails the script. */
async function registration() {
  const brands = await call("GET", "/10dlc/brand?recordsPerPage=50", undefined, true);
  const brandList = Array.isArray(brands?.records) ? brands.records : Array.isArray(brands) ? brands : null;
  const campaigns = await call("GET", "/10dlc/campaign?recordsPerPage=50", undefined, true);
  const campaignList = Array.isArray(campaigns?.records) ? campaigns.records : Array.isArray(campaigns) ? campaigns : null;
  const assignment = await call("GET", `/10dlc/phone_number_campaigns?filter[telephone_number]=${encodeURIComponent(business)}`, undefined, true);
  const assigned = Array.isArray(assignment?.records) ? assignment.records : Array.isArray(assignment) ? assignment : null;
  return { brandList, campaignList, assigned };
}

async function read() {
  const [profile, number, reg] = await Promise.all([findProfile(), findNumber(), registration()]);
  return { profile, number, reg };
}

function show({ profile, number, reg }) {
  if (!profile) console.log(`Messaging profile "${PROFILE_NAME}": none yet`);
  else {
    console.log(`Messaging profile "${PROFILE_NAME}":`);
    console.log(`  Enabled:                 ${profile.enabled !== false ? "yes" : "no"}`);
    console.log(`  Allowed destinations:    ${(profile.whitelisted_destinations ?? []).join(", ") || "none"}`);
    console.log(`  Webhook URL:             ${pathOf(profile.webhook_url)}`);
    console.log(`  Webhook API version:     ${profile.webhook_api_version ?? "not set"}`);
    console.log(`  Daily spending cap:      ${profile.daily_spend_limit_enabled ? `${profile.daily_spend_limit} USD` : "off"}`);
  }
  const attachedTo = number.messaging?.messaging_profile_id ?? null;
  console.log(`Business number:`);
  console.log(`  Messaging profile:       ${!attachedTo ? "none" : profile && attachedTo === profile.id ? `"${PROFILE_NAME}"` : "another profile (not printed)"}`);
  if (number.messaging?.messaging_product) console.log(`  Messaging product:       ${number.messaging.messaging_product}`);
  console.log("Carrier registration (10DLC):");
  if (reg.brandList === null) console.log("  Brands:                  not shown by the API (check the portal, Messaging > Compliance)");
  else if (reg.brandList.length === 0) console.log("  Brands:                  none registered");
  else for (const b of reg.brandList) console.log(`  Brand:                   ${b.entityType ?? "?"}, identity ${b.identityStatus ?? "?"}${b.status ? `, ${b.status}` : ""}`);
  if (reg.campaignList === null) console.log("  Campaigns:               not shown by the API");
  else if (reg.campaignList.length === 0) console.log("  Campaigns:               none");
  else for (const c of reg.campaignList) console.log(`  Campaign:                ${c.usecase ?? "?"}, ${c.campaignStatus ?? c.status ?? "?"}`);
  if (reg.assigned === null) console.log("  Number on a campaign:    not shown by the API");
  else console.log(`  Number on a campaign:    ${reg.assigned.length > 0 ? `yes (${reg.assigned[0].status ?? reg.assigned[0].assignmentStatus ?? "status unknown"})` : "no"}`);
}

function wanted({ profile, number }) {
  const changes = [];
  if (!profile) return ["create the messaging profile", "attach the business number to it"];
  if (profile.enabled === false) changes.push("enable the profile");
  const dest = [...(profile.whitelisted_destinations ?? [])].sort().join(",");
  if (dest !== [...DESTINATIONS].sort().join(",")) changes.push(`allowed destinations ${DESTINATIONS.join(", ")}`);
  if (workerOrigin && profile.webhook_url !== `${workerOrigin}${WEBHOOK_PATH}`) changes.push(`webhook URL to ${WEBHOOK_PATH}`);
  if (!workerOrigin && !String(profile.webhook_url ?? "").endsWith(WEBHOOK_PATH)) changes.push(`webhook URL to <worker>${WEBHOOK_PATH}`);
  if (String(profile.webhook_api_version ?? "") !== "2") changes.push("webhook API version 2");
  if (!profile.daily_spend_limit_enabled || Number(profile.daily_spend_limit) !== Number(DAILY_SPEND_LIMIT)) changes.push(`daily spending cap ${DAILY_SPEND_LIMIT} USD`);
  if (number.messaging?.messaging_profile_id !== profile.id) changes.push("attach the business number to the profile");
  return changes;
}

// -- profile-id: only the id, only into a pipe -------------------------------------------------------
if (idMode) {
  if (process.stdout.isTTY) {
    console.error("Refusing to print on a terminal. Pipe it: ... profile-id | pass-env set comms-hub/TELNYX_MESSAGING_PROFILE_ID");
    process.exit(1);
  }
  const profile = await findProfile();
  if (!profile) {
    console.error(`No messaging profile "${PROFILE_NAME}" yet. Run with apply first.`);
    process.exit(1);
  }
  process.stdout.write(profile.id);
  process.exit(0);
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

const settings = {
  name: PROFILE_NAME,
  enabled: true,
  whitelisted_destinations: DESTINATIONS,
  webhook_url: `${workerOrigin}${WEBHOOK_PATH}`,
  webhook_failover_url: "",
  webhook_api_version: "2",
  daily_spend_limit: DAILY_SPEND_LIMIT,
  daily_spend_limit_enabled: true,
};
const profile = before.profile
  ? await call("PATCH", `/messaging_profiles/${encodeURIComponent(before.profile.id)}`, settings)
  : await call("POST", "/messaging_profiles", settings);
await call("PATCH", `/phone_numbers/${encodeURIComponent(before.number.id)}/messaging`, { messaging_profile_id: profile.id });

console.log("");
console.log("Read back:");
const after = await read();
show(after);
const left = wanted(after);
console.log(left.length ? `Still not as wanted: ${left.join("; ")}.` : "All set.");
console.log("");
console.log("Next: store the profile id for the Worker (it is never printed here):");
console.log("  pass-env run -- node scripts/telnyx-setup-texting.mjs profile-id | pass-env set comms-hub/TELNYX_MESSAGING_PROFILE_ID");
process.exit(left.length ? 1 : 0);
