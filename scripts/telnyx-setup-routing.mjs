// Points one phone number at the Comms Hub call Worker and sets up the call summary.
// Run with: pass-env run -- node scripts/telnyx-setup-routing.mjs <Worker base URL> <last 4 digits of the number> [failover Worker base URL]
// Example base URL: https://comms-hub-calls.<your-subdomain>.workers.dev (https only, no trailing path).
// The optional third argument is the safety-net Worker (https://comms-hub-failover.<your-subdomain>.workers.dev).
// When given, its /telnyx/events becomes the application's failover webhook (webhook_event_failover_url):
// Telnyx sends an event there when the primary URL does not resolve or does not answer 200 OK.
// When left out, the failover webhook already on the application is not touched.
// Needs TELNYX_API_KEY. Safe to run again: everything is found by name and updated, never duplicated.
//
// What it does, in order:
//   1. Creates or updates the Voice API (Call Control) application "<prefix> Calls": webhook API version 2,
//      every event sent to the Worker's /telnyx/events (Telnyx signs them; the Worker checks the signature),
//      the carrier's SHAKEN/STIR data on inbound calls (inbound.shaken_stir_enabled), and, if a failover
//      URL was given, the failover webhook.
//   2. Creates or updates the insight "<prefix> Call Summary" (a strict JSON schema for the owner's summary email and call page).
//      Every field is written in English; spoken_language names the language the caller spoke, so the
//      email and call page can say "Spoken in Spanish, translated".
//   3. Creates or updates the insight group "<prefix> Call Summaries" whose webhook is the Worker's /telnyx/insight,
//      and puts the insight in it.
//   4. Attaches the insight group to every line's assistant: "<prefix> Receptionist" (it must already exist) and
//      any assistants named in EXTRA_ASSISTANT_NAMES (when they exist), so every line's calls get a summary.
//   5. Points the number at the Call Control application (the Worker then decides: assistant or voicemail).
//   6. Reads everything back and exits non-zero if anything is not as intended.
// To undo step 5, run scripts/telnyx-setup-receptionist.mjs <last4>, which points the number straight at the assistant again.
// No outbound voice profile is set: the application only receives and answers inbound calls.

import { resourcePrefix } from "./lib/assistant-template.mjs";

const PREFIX = resourcePrefix(process.env);
const BASE = "https://api.telnyx.com/v2";
const APP_NAME = `${PREFIX} Calls`;
const INSIGHT_NAME = `${PREFIX} Call Summary`;
const GROUP_NAME = `${PREFIX} Call Summaries`;
const ASSISTANT_NAME = `${PREFIX} Receptionist`;
// The other lines' assistants (scripts/telnyx-assistant-sync.mjs makes them); each gets the summaries too when it exists.
// Comma-separated names of other assistants (for example one made from assistant/examples/) that get the summaries too.
const OTHER_ASSISTANT_NAMES = (process.env.EXTRA_ASSISTANT_NAMES ?? "").split(",").map((n) => n.trim()).filter(Boolean);

const key = process.env.TELNYX_API_KEY;
const [rawBase, last4, rawFailover] = process.argv.slice(2);

function httpsOrigin(raw) {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol !== "https:" || url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}
const workerBase = httpsOrigin(rawBase);
const failoverBase = rawFailover === undefined ? undefined : httpsOrigin(rawFailover);
if (!key || !workerBase || !/^\d{4}$/.test(last4 ?? "") || failoverBase === null) {
  console.error("Usage: pass-env run -- node scripts/telnyx-setup-routing.mjs <https Worker base URL> <last4> [https failover Worker base URL]");
  console.error("Needs TELNYX_API_KEY in the environment (see .env.pass).");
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
let failed = false;
function check(label, ok, detail = "") {
  if (!ok) failed = true;
  console.log(`  ${ok ? "OK      " : "NOT SET "} ${label}${detail ? `: ${detail}` : ""}`);
}

const eventsUrl = `${workerBase}/telnyx/events`;
const failoverUrl = failoverBase ? `${failoverBase}/telnyx/events` : null;
// Telnyx signs insight webhooks with its Ed25519 key, just like call events.
const insightUrl = `${workerBase}/telnyx/insight`;

// 1. Voice API (Call Control) application.
const appBody = {
  application_name: APP_NAME,
  active: true,
  webhook_event_url: eventsUrl,
  webhook_api_version: "2",
  ...(failoverUrl ? { webhook_event_failover_url: failoverUrl } : {}),
};
const apps = asList(await call("GET", "/call_control_applications?page[size]=250"));
const existingApp = apps.find((a) => a.application_name === APP_NAME);
// The carrier's STIR/SHAKEN verdict on each new inbound call (shaken_stir_attestation and
// shaken_stir_validated on call.initiated), which the Worker stores and shows beside the caller's
// number. The API reference (Update a call control application, CallControlApplicationInbound):
// "shaken_stir_enabled: When enabled Telnyx will include Shaken/Stir data in the Webhook for new
// inbound calls", default false. The other inbound settings already set are sent back unchanged.
const currentApp = existingApp ? await call("GET", `/call_control_applications/${existingApp.id}`) : null;
const keptInbound = Object.fromEntries(Object.entries(currentApp?.inbound ?? {}).filter(([, v]) => v !== null && v !== undefined));
appBody.inbound = { ...keptInbound, shaken_stir_enabled: true };
let appId;
if (existingApp) {
  appId = existingApp.id;
  await call("PATCH", `/call_control_applications/${appId}`, appBody);
  console.log(`Call Control application updated: ${appId}`);
} else {
  const created = await call("POST", "/call_control_applications", appBody);
  appId = created.id;
  console.log(`Call Control application created: ${appId}`);
}

// 2. Insight: what the owner wants to know about each call.
const str = (description) => ({ type: "string", description });
// Telnyx accepts only a strict schema: additionalProperties false and every property listed in required.
const insightProperties = {
  caller_name: str('Who the caller said they are, or "not given".'),
  caller_title: str(
    'The caller\'s own job title, in English, as they said it (for example "Talent partner" or "Office manager"), or "not given". Not the job being discussed: that goes in role.',
  ),
  spoken_language: str(
    'The language the caller mostly spoke, as its English name with a capital letter, for example "English", "Spanish" or "Vietnamese". "English" when the caller spoke English or said nothing.',
  ),
  caller_type: {
    type: "string",
    enum: ["recruiter", "client", "meetup_contact", "collaborator", "personal", "sales", "robocall_or_scam", "other"],
    description:
      "recruiter: a recruiter or agency about a job. client: someone who wants to hire the owner or buy work. meetup_contact: someone from a meetup or event. collaborator: someone proposing to work together. personal: a friend or family. sales: a vendor selling something. robocall_or_scam: an automated call, a recorded message or an obvious scam. other: anything else.",
  },
  organization: str("The caller's own company or agency, as said. \"not given\" if they named none. Never invent one."),
  hiring_company: str('For recruiters: the company that is hiring, if named. "not given" if unnamed or not a recruiter call.'),
  role: str('The job or role discussed, as said. "not given" if none.'),
  work_arrangement: str('One of: remote, hybrid, on site, not given.'),
  employment_type: str('One of: full-time, part-time, contract, not given.'),
  pay_mentioned: str('Pay or rate as said, or "not given".'),
  gist: str("One or two sentences: why they called, stated factually."),
  wants: str('What the caller asked for or wants from the owner, or "not given".'),
  good_times: str('When they said they can be reached, or "not given".'),
  callback: str('Phone number and/or email exactly as the caller gave it, or "not given".'),
  email_given: str('An email address the caller gave, exactly as said, or "not given".'),
  missing: {
    type: "array",
    items: { type: "string" },
    description: "Short phrases naming important things the caller did not provide, such as a callback number, the company or the pay. Empty if nothing important is missing.",
  },
  suggested_next_step: str("One concrete action for the owner."),
  is_spam: { type: "boolean", description: "True only for automated robocalls, recorded messages and obvious scams." },
  flags: {
    type: "array",
    items: {
      type: "string",
      enum: [
        "sales_pitch",
        "robocall",
        "refused_to_identify",
        "abusive",
        "off_topic",
        "unintelligible",
        "silent",
        "wrong_number",
        "legal_or_official",
        "crisis",
        "possible_ai_caller",
        "recording_objection",
        "deletion_request",
        "asked_for_private_details",
        "claimed_authority_or_urgency",
        "asked_about_codes",
      ],
    },
    description:
      "Flags for what actually happened in the call; an empty array is normal. sales_pitch: the caller tried to sell something. robocall: an automated or recorded call. refused_to_identify: the caller was asked who they are and would not say. abusive: the caller used insults, threats or harassment. off_topic: the caller kept asking about things unrelated to leaving a message. unintelligible: the assistant could not understand the caller. silent: the caller said nothing. wrong_number: the caller said they dialed the wrong number. legal_or_official: the caller said they are from a court, law enforcement, a government agency or a law firm. crisis: the caller described an emergency or said they are in distress. possible_ai_caller: the caller appeared to be another AI or automated agent. recording_objection: the caller objected to being recorded. deletion_request: the caller asked for their data or the call to be deleted. asked_for_private_details: the caller asked for personal or private information about the owner or others. claimed_authority_or_urgency: the caller claimed authority or urgency without giving a way to check it. asked_about_codes: the caller asked about verification codes, passwords or PINs.",
  },
  ended_by: {
    type: "string",
    enum: ["message_taken", "assistant_ended_early", "caller_hung_up", "timed_out"],
    description:
      "message_taken: the caller left a message and the call ended normally. assistant_ended_early: the assistant ended the call by rule before a message was taken. caller_hung_up: the caller hung up without finishing. timed_out: the call ended because of the time limit or silence.",
  },
};
const insightBody = {
  name: INSIGHT_NAME,
  instructions: [
    `Summarize this phone call for the owner${(process.env.OWNER_NAME ?? "").trim() ? `, ${(process.env.OWNER_NAME ?? "").trim()}` : ""}, who could not take it.`,
    "The caller spoke with the owner's AI receptionist.",
    "Describe the call factually and briefly, using only what the caller actually said.",
    "Write every field in English, whatever language the caller spoke: translate what they said faithfully, and keep names, company names, phone numbers and email addresses exactly as given.",
    "Set spoken_language to the language the caller mostly spoke, as its English name.",
    "Never judge whether the caller is legitimate or a good lead.",
    'If something was not said, write "not given" instead of guessing.',
    "Never invent an organization, a company, a role or a job title.",
    "Write the callback field exactly as the caller gave it (phone number, email, or both).",
    "Set is_spam to true only for automated robocalls, recorded messages and obvious scams.",
    "A human who is vague, brief or gives little detail is NOT spam.",
    "Set flags only for what actually happened in the call, using the one-line definitions in the flags field; an empty flags array is normal and most calls have none.",
    "Do not set a flag because the caller was vague, brief or unusual; a vague human is not spam and gets no flag.",
    "Set ended_by to how the call ended.",
    "List in missing the important things the caller did not provide.",
    "Give one concrete suggested next step.",
  ].join(" "),
  json_schema: {
    type: "object",
    additionalProperties: false,
    properties: insightProperties,
    required: Object.keys(insightProperties),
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

// 4. Attach the group to every line's assistant.
const assistants = asList(await call("GET", "/ai/assistants"));
const assistant = assistants.find((a) => a.name === ASSISTANT_NAME);
if (!assistant) {
  console.error(`No assistant named "${ASSISTANT_NAME}". Run scripts/telnyx-setup-receptionist.mjs --no-assign first.`);
  process.exit(1);
}
const lineAssistants = [assistant];
for (const name of OTHER_ASSISTANT_NAMES) {
  const other = assistants.find((a) => a.name === name);
  if (other) lineAssistants.push(other);
  else console.log(`No assistant named "${name}" yet: skipped.`);
}
for (const a of lineAssistants) {
  await call("POST", `/ai/assistants/${a.id}`, { insight_settings: { insight_group_id: groupId } });
  console.log(`Insight group attached to assistant ${a.name} (${a.id}).`);
}

// 5. Point the number at the Call Control application.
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
const appAfter = await call("GET", `/call_control_applications/${appId}`);
check("Application webhook URL", appAfter.webhook_event_url === eventsUrl, appAfter.webhook_event_url ?? "missing");
if (failoverUrl) {
  check("Application failover webhook URL", appAfter.webhook_event_failover_url === failoverUrl, appAfter.webhook_event_failover_url || "missing");
} else {
  console.log(`  (failover webhook not changed, it is: ${appAfter.webhook_event_failover_url || "not set"})`);
}
check("Application webhook API version", String(appAfter.webhook_api_version) === "2", String(appAfter.webhook_api_version));
check("Application active", appAfter.active !== false);
check("Application inbound SHAKEN/STIR data", appAfter.inbound?.shaken_stir_enabled === true, String(appAfter.inbound?.shaken_stir_enabled ?? "missing"));

const groupAfter = await call("GET", `/ai/conversations/insight-groups/${groupId}`);
check("Insight group webhook", groupAfter.webhook === insightUrl, groupAfter.webhook ?? "missing");
const inGroup = (groupAfter.insights ?? []).find((i) => i.id === insightId);
check("Insight in group", Boolean(inGroup), inGroup?.name ?? "missing");

for (const a of lineAssistants) {
  const assistantAfter = await call("GET", `/ai/assistants/${a.id}`);
  check(
    `${a.name} insight group`,
    assistantAfter.insight_settings?.insight_group_id === groupId,
    assistantAfter.insight_settings?.insight_group_id ?? "missing",
  );
  check(
    `${a.name} recording still on`,
    assistantAfter.telephony_settings?.recording_settings?.enabled === true,
    JSON.stringify(assistantAfter.telephony_settings?.recording_settings),
  );
}

const numberAfter = await call("GET", `/phone_numbers/${number.id}`);
check(
  `Number ...${last4} points at the Call Control app`,
  String(numberAfter.connection_id) === String(appId),
  `${numberAfter.connection_id || "nothing"} (${numberAfter.connection_name ?? "no name"})`,
);

const voice = await call("GET", `/phone_numbers/${number.id}/voice`);
check("Number call screening is flag_calls", voice?.inbound_call_screening === "flag_calls", voice?.inbound_call_screening);

process.exit(failed ? 1 : 0);
