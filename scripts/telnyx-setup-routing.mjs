// Points one phone number at the Comms Hub call Worker and sets up the call summary.
// Run with: pass-env run -- node scripts/telnyx-setup-routing.mjs <Worker base URL> <last 4 digits of the number>
// Example base URL: https://comms-hub-calls.<your-subdomain>.workers.dev (https only, no trailing path).
// Needs TELNYX_API_KEY and WEBHOOK_TOKEN (the same value the Worker has as its WEBHOOK_TOKEN secret).
// Safe to run again: everything is found by name and updated, never duplicated.
//
// What it does, in order:
//   1. Creates or updates the TeXML application "N8 Builds Calls": voice URL and status callback on the Worker.
//   2. Creates or updates the insight "N8 Builds Call Summary" (a JSON schema for the owner's summary email).
//   3. Creates or updates the insight group "N8 Builds Call Summaries" whose webhook is the Worker's /telnyx/insight,
//      and puts the insight in it.
//   4. Attaches the insight group to the assistant "N8 Builds Receptionist" (it must already exist).
//   5. Points the number at the TeXML application (the Worker then decides: assistant or voicemail).
//   6. Reads everything back and exits non-zero if anything is not as intended.
// To undo step 5, run scripts/telnyx-setup-receptionist.mjs <last4>, which points the number straight at the assistant again.

const BASE = "https://api.telnyx.com/v2";
const APP_NAME = "N8 Builds Calls";
const INSIGHT_NAME = "N8 Builds Call Summary";
const GROUP_NAME = "N8 Builds Call Summaries";
const ASSISTANT_NAME = "N8 Builds Receptionist";

const key = process.env.TELNYX_API_KEY;
const token = process.env.WEBHOOK_TOKEN;
const [rawBase, last4] = process.argv.slice(2);

let workerBase;
try {
  const url = new URL(rawBase ?? "");
  if (url.protocol !== "https:" || url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "") throw new Error();
  workerBase = url.origin;
} catch {
  workerBase = null;
}
if (!key || !token || !workerBase || !/^\d{4}$/.test(last4 ?? "")) {
  console.error("Usage: pass-env run -- node scripts/telnyx-setup-routing.mjs <https Worker base URL> <last4>");
  console.error("Needs TELNYX_API_KEY and WEBHOOK_TOKEN in the environment (see .env.pass).");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${key}`,
  Accept: "application/json",
  "Content-Type": "application/json",
};

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    console.error(`${method} ${path} -> HTTP ${res.status}`);
    console.error(JSON.stringify(json?.errors ?? json, null, 1).slice(0, 1500));
    process.exit(1);
  }
  return json?.data ?? json;
}

const asList = (value) => (Array.isArray(value) ? value : (value?.data ?? []));
const redact = (url) => url.replace(token, "***");
let failed = false;
function check(label, ok, detail = "") {
  if (!ok) failed = true;
  console.log(`  ${ok ? "OK      " : "NOT SET "} ${label}${detail ? `: ${detail}` : ""}`);
}

const voiceUrl = `${workerBase}/telnyx/voice?k=${token}`;
const statusUrl = `${workerBase}/telnyx/status?k=${token}`;
// Telnyx signs insight webhooks with its Ed25519 key, so this URL needs no token.
const insightUrl = `${workerBase}/telnyx/insight`;

// 1. TeXML application.
const appBody = {
  friendly_name: APP_NAME,
  active: true,
  voice_url: voiceUrl,
  voice_method: "post",
  status_callback: statusUrl,
  status_callback_method: "post",
};
const apps = asList(await call("GET", "/texml_applications?page[size]=250"));
const existingApp = apps.find((a) => a.friendly_name === APP_NAME);
let appId;
if (existingApp) {
  appId = existingApp.id;
  await call("PATCH", `/texml_applications/${appId}`, appBody);
  console.log(`TeXML application updated: ${appId}`);
} else {
  const created = await call("POST", "/texml_applications", appBody);
  appId = created.id;
  console.log(`TeXML application created: ${appId}`);
}

// 2. Insight: what the owner wants to know about each call.
const insightBody = {
  name: INSIGHT_NAME,
  instructions: [
    "Summarize this phone call for the owner, Nathan Watkins, who could not take it.",
    "The caller spoke with his AI receptionist.",
    "Be factual and brief; use only what the caller actually said.",
    'If something was not said, write "not given" instead of guessing.',
    "Write the callback field exactly as the caller gave it (phone number, email, or both).",
    "Set is_spam to true only for robocalls, scams, or unsolicited automated sales calls.",
  ].join(" "),
  json_schema: {
    type: "object",
    properties: {
      caller_name: { type: "string", description: "Who the caller said they are." },
      company: { type: "string", description: "Their company or organization." },
      caller_type: {
        type: "string",
        enum: ["recruiter", "potential_client", "vendor_or_sales", "colleague_or_friend", "other"],
      },
      reason: { type: "string", description: "Why they called, in one or two sentences." },
      callback: { type: "string", description: "How to reach them, as given." },
      good_times: { type: "string", description: "When they said they can be reached." },
      suggested_next_step: { type: "string", description: "The most sensible next action for the owner." },
      is_spam: { type: "boolean" },
    },
    required: [
      "caller_name",
      "company",
      "caller_type",
      "reason",
      "callback",
      "good_times",
      "suggested_next_step",
      "is_spam",
    ],
  },
};
const insights = asList(await call("GET", "/ai/conversations/insights?page[size]=50"));
const existingInsight = insights.find((i) => i.name === INSIGHT_NAME);
let insightId;
if (existingInsight) {
  insightId = existingInsight.id;
  await call("PUT", `/ai/conversations/insights/${insightId}`, insightBody);
  console.log(`Insight updated: ${insightId}`);
} else {
  insightId = (await call("POST", "/ai/conversations/insights", insightBody)).id;
  console.log(`Insight created: ${insightId}`);
}

// 3. Insight group with the Worker webhook, containing the insight.
const groupBody = {
  name: GROUP_NAME,
  description: "Call summary emailed to the owner after each assistant call.",
  webhook: insightUrl,
};
const groups = asList(await call("GET", "/ai/conversations/insight-groups?page[size]=50"));
const existingGroup = groups.find((g) => g.name === GROUP_NAME);
let groupId;
if (existingGroup) {
  groupId = existingGroup.id;
  await call("PUT", `/ai/conversations/insight-groups/${groupId}`, groupBody);
  console.log(`Insight group updated: ${groupId}`);
} else {
  groupId = (await call("POST", "/ai/conversations/insight-groups", { name: GROUP_NAME, webhook: insightUrl })).id;
  console.log(`Insight group created: ${groupId}`);
}
const groupNow = await call("GET", `/ai/conversations/insight-groups/${groupId}`);
if (!(groupNow.insights ?? []).some((i) => i.id === insightId)) {
  await call("POST", `/ai/conversations/insight-groups/${groupId}/insights/${insightId}/assign`);
  console.log("Insight added to the group.");
}

// 4. Attach the group to the assistant.
const assistants = asList(await call("GET", "/ai/assistants"));
const assistant = assistants.find((a) => a.name === ASSISTANT_NAME);
if (!assistant) {
  console.error(`No assistant named "${ASSISTANT_NAME}". Run scripts/telnyx-setup-receptionist.mjs --no-assign first.`);
  process.exit(1);
}
await call("POST", `/ai/assistants/${assistant.id}`, { insight_settings: { insight_group_id: groupId } });
console.log(`Insight group attached to assistant ${assistant.id}.`);

// 5. Point the number at the TeXML application.
const numbers = asList(await call("GET", "/phone_numbers?page[size]=50"));
const number = numbers.find((n) => n.phone_number.endsWith(last4));
if (!number) {
  console.error(`No number ending in ${last4} on this account.`);
  process.exit(1);
}
if (number.connection_id && String(number.connection_id) !== String(appId)) {
  console.log(`Number ...${last4} was pointing at ${number.connection_id} (${number.connection_name}).`);
}
if (String(number.connection_id) !== String(appId)) {
  await call("PATCH", `/phone_numbers/${number.id}`, { connection_id: appId });
}

// 6. Read everything back.
console.log("Read back:");
const appAfter = await call("GET", `/texml_applications/${appId}`);
check("TeXML app voice URL", appAfter.voice_url === voiceUrl, redact(appAfter.voice_url ?? "missing"));
check("TeXML app voice method", String(appAfter.voice_method).toLowerCase() === "post", appAfter.voice_method);
check("TeXML app status callback", appAfter.status_callback === statusUrl, redact(appAfter.status_callback ?? "missing"));
check("TeXML app active", appAfter.active !== false);

const groupAfter = await call("GET", `/ai/conversations/insight-groups/${groupId}`);
check("Insight group webhook", groupAfter.webhook === insightUrl, groupAfter.webhook ?? "missing");
const inGroup = (groupAfter.insights ?? []).find((i) => i.id === insightId);
check("Insight in group", Boolean(inGroup), inGroup?.name ?? "missing");

const assistantAfter = await call("GET", `/ai/assistants/${assistant.id}`);
check(
  "Assistant insight group",
  assistantAfter.insight_settings?.insight_group_id === groupId,
  assistantAfter.insight_settings?.insight_group_id ?? "missing",
);
check(
  "Assistant recording still on",
  assistantAfter.telephony_settings?.recording_settings?.enabled === true,
  JSON.stringify(assistantAfter.telephony_settings?.recording_settings),
);

const numberAfter = await call("GET", `/phone_numbers/${number.id}`);
check(
  `Number ...${last4} points at the TeXML app`,
  String(numberAfter.connection_id) === String(appId),
  `${numberAfter.connection_id || "nothing"} (${numberAfter.connection_name ?? "no name"})`,
);

const voice = await call("GET", `/phone_numbers/${number.id}/voice`);
check("Number call screening is flag_calls", voice?.inbound_call_screening === "flag_calls", voice?.inbound_call_screening);

process.exit(failed ? 1 : 0);
