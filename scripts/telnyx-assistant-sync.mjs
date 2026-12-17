// Creates or updates one line's AI receptionist (Hazel) on Telnyx from its two files in assistant/, and reads it
// back to check that Telnyx stored what was asked. It never points a number at the assistant: a line's calls reach
// its assistant through the Worker (lines.assistant_id, set with scripts/line-set.mjs).
//
//   node scripts/telnyx-assistant-sync.mjs <line> --dry-run       prints what would be sent; no key, no network
//   pass-env run -- node scripts/telnyx-assistant-sync.mjs <line>  creates or updates it on Telnyx
//
// <line> is a line id: n8builds (assistant/receptionist.json + receptionist-instructions.md) or techforpros
// (assistant/receptionist-techforpros.json + receptionist-instructions-techforpros.md). Safe to run again: an
// assistant with the same name is updated, never duplicated. The id it prints is what line-set.mjs stores:
//   pass-env run -- node scripts/line-set.mjs <line> --assistant-id <id>
// Creating the Tech for Pros assistant waits for the owner's word (worker/README.md, "Lines").

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { fillTemplate, missingMessage } from "./lib/assistant-template.mjs";

const FILES = {
  n8builds: { settings: "receptionist.json", instructions: "receptionist-instructions.md" },
  techforpros: { settings: "receptionist-techforpros.json", instructions: "receptionist-instructions-techforpros.md" },
};

const BASE = "https://api.telnyx.com/v2";
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const lineId = args.find((a) => !a.startsWith("--"));
const files = lineId ? FILES[lineId] : undefined;
if (!files) {
  console.error(`Usage: node scripts/telnyx-assistant-sync.mjs <${Object.keys(FILES).join("|")}> [--dry-run]`);
  process.exit(1);
}

const root = new URL("../assistant/", import.meta.url);
// The files hold <<PLACEHOLDERS>> for everything specific to one person (name, Worker address, public contact);
// they are filled from the environment here (see .env.example), never written into the repository.
const settingsText = fillTemplate(await readFile(fileURLToPath(new URL(files.settings, root)), "utf8"), process.env);
const instructionsText = fillTemplate(await readFile(fileURLToPath(new URL(files.instructions, root)), "utf8"), process.env);
const missing = [...new Set([...settingsText.missing, ...instructionsText.missing])];
if (missing.length > 0) {
  console.error(missingMessage(missing));
  process.exit(1);
}
const settings = JSON.parse(settingsText.text);
const instructions = instructionsText.text.trim();
const definition = { ...settings, instructions };

// The checks that need no network: the tools and variables point at this Worker, and the name is set.
const problems = [];
if (typeof definition.name !== "string" || definition.name.trim() === "") problems.push("the assistant has no name");
for (const tool of definition.tools ?? []) {
  if (tool.type === "webhook" && tool.webhook?.preset_body_fields?.call_control_id !== "{{call_control_id}}") {
    problems.push(`tool ${tool.webhook?.name} does not send the call control id`);
  }
}
if (!/\/telnyx\/variables$/.test(definition.dynamic_variables_webhook_url ?? "")) problems.push("the dynamic variables webhook is not the Worker's");
if (problems.length > 0) {
  console.error(`Not sent: ${problems.join("; ")}.`);
  process.exit(1);
}

if (dryRun) {
  console.log(`Dry run for line ${lineId}: nothing is sent.`);
  console.log(`  name: ${definition.name}`);
  console.log(`  model: ${definition.model}`);
  console.log(`  voice: ${definition.voice_settings?.voice}`);
  console.log(`  greeting: ${definition.greeting}`);
  console.log(`  tools: ${(definition.tools ?? []).map((t) => t.webhook?.name ?? t.type).join(", ")}`);
  console.log(`  instructions: ${instructions.length} characters from assistant/${files.instructions}`);
  console.log("  Telnyx: GET /ai/assistants, then POST /ai/assistants (create) or POST /ai/assistants/<id> (update) with these settings.");
  process.exit(0);
}

const key = process.env.TELNYX_API_KEY;
if (!key) {
  console.error("TELNYX_API_KEY is missing: run it as pass-env run -- node scripts/telnyx-assistant-sync.mjs <line>.");
  process.exit(1);
}
const headers = { Authorization: `Bearer ${key}`, Accept: "application/json", "Content-Type": "application/json" };

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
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

const existing = await call("GET", "/ai/assistants");
const list = Array.isArray(existing) ? existing : (existing?.data ?? []);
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

// Read back: what Telnyx stored must equal what the files asked for.
const mismatches = [];
function expectEqual(label, got, want) {
  const same = JSON.stringify(got ?? null) === JSON.stringify(want ?? null);
  console.log(`  ${label}: ${same ? "OK" : "MISMATCH"}`);
  if (!same) mismatches.push(label);
}
expectEqual("name", assistant.name, definition.name);
expectEqual("greeting", assistant.greeting, definition.greeting);
expectEqual("voice", assistant.voice_settings?.voice, definition.voice_settings?.voice);
expectEqual("dynamic variables webhook", assistant.dynamic_variables_webhook_url, definition.dynamic_variables_webhook_url);
expectEqual("dynamic variable defaults", assistant.dynamic_variables, definition.dynamic_variables);
for (const want of definition.tools ?? []) {
  const name = want.webhook?.name ?? want.type;
  const got = (assistant.tools ?? []).find((t) => t.type === want.type && (t.webhook?.name ?? t.type) === name);
  expectEqual(`tool ${name} present`, Boolean(got), true);
  if (want.type === "webhook") {
    expectEqual(`tool ${name} url`, got?.webhook?.url, want.webhook.url);
    expectEqual(`tool ${name} preset_body_fields`, got?.webhook?.preset_body_fields, want.webhook.preset_body_fields);
  }
}
if (mismatches.length > 0) {
  console.error(`Telnyx did not store: ${mismatches.join(", ")}`);
  process.exit(1);
}
console.log(`Next: pass-env run -- node scripts/line-set.mjs ${lineId} --assistant-id ${assistant.id} --dry-run`);
