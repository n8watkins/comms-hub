// Creates or updates the AI receptionist from assistant/receptionist.json and
// assistant/receptionist-instructions.md, then points one phone number at it.
// Run with: pass-env run -- node scripts/telnyx-setup-receptionist.mjs <last 4 digits of the number>
// Add --no-assign to update the assistant without touching any number.
// Safe to run again: it updates the assistant with the same name instead of making a second one.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const args = process.argv.slice(2);
const noAssign = args.includes("--no-assign");
const last4 = args.find((a) => /^\d{4}$/.test(a));
if (!key || (!last4 && !noAssign)) {
  console.error("Usage: pass-env run -- node scripts/telnyx-setup-receptionist.mjs <last4> | --no-assign");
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

const root = new URL("../assistant/", import.meta.url);
const settings = JSON.parse(await readFile(fileURLToPath(new URL("receptionist.json", root)), "utf8"));
const instructions = (await readFile(fileURLToPath(new URL("receptionist-instructions.md", root)), "utf8")).trim();
const definition = { ...settings, instructions };

// 1. Create or update the assistant.
const existing = await call("GET", "/ai/assistants");
const list = Array.isArray(existing) ? existing : existing?.data ?? [];
const match = list.find((a) => a.name === definition.name);
let assistant;
if (match) {
  await call("POST", `/ai/assistants/${match.id}`, definition);
  assistant = await call("GET", `/ai/assistants/${match.id}`);
  console.log(`Assistant updated: ${assistant.id}`);
} else {
  const created = await call("POST", "/ai/assistants", definition);
  assistant = await call("GET", `/ai/assistants/${created.id}`);
  console.log(`Assistant created: ${assistant.id}`);
}
console.log(`  model: ${assistant.model}`);
console.log(`  voice: ${assistant.voice_settings?.voice}`);
console.log(`  recording: ${JSON.stringify(assistant.telephony_settings?.recording_settings)}`);

const appId = assistant.telephony_settings?.default_texml_app_id;
console.log(`  call app id: ${appId ?? "MISSING"}`);
if (noAssign) process.exit(0);
if (!appId) {
  console.error("The assistant has no call app, so no number can be pointed at it.");
  process.exit(1);
}

// 2. Point the number at the assistant's call app.
const numbers = await call("GET", "/phone_numbers?page[size]=50");
const number = numbers.find((n) => n.phone_number.endsWith(last4));
if (!number) {
  console.error(`No number ending in ${last4} on this account.`);
  process.exit(1);
}
if (number.connection_id === appId) {
  console.log(`Number ...${last4} already points at the assistant.`);
} else {
  if (number.connection_id) {
    console.log(`Number ...${last4} was pointing at ${number.connection_id} (${number.connection_name}).`);
  }
  await call("PATCH", `/phone_numbers/${number.id}`, { connection_id: appId });
}

// 3. Read it back.
const after = await call("GET", `/phone_numbers/${number.id}`);
const ok = after.connection_id === appId;
console.log(`Number ...${last4} -> ${after.connection_id || "nothing"} (${after.connection_name ?? "no name"}): ${ok ? "OK" : "NOT SET"}`);
process.exit(ok ? 0 : 1);
