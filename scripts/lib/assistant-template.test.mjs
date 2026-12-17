// Run with: node --test scripts/lib/
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fillTemplate, missingMessage, placeholdersIn, speakEmail } from "./assistant-template.mjs";

const ENV = {
  WORKER_URL: "https://comms-hub-calls.example.workers.dev/",
  OWNER_NAME: "Alex Example",
  OWNER_FIRST_NAME: "Alex",
  OWNER_DESCRIPTION: "a freelance photographer",
  PUBLIC_CONTACT_EMAIL: "hello@example.com",
  PUBLIC_FACTS: "example.com and hello at example dot com",
};
const FILES = [
  "receptionist.json",
  "receptionist-techforpros.json",
  "receptionist-instructions.md",
  "receptionist-instructions-techforpros.md",
];
const read = (name) => readFileSync(fileURLToPath(new URL(`../../assistant/${name}`, import.meta.url)), "utf8");

test("speakEmail reads an address the way a voice says it", () => {
  assert.equal(speakEmail("contact@mail.example.org"), "contact at mail dot example dot org");
});

test("fillTemplate fills every placeholder and drops a trailing slash on the Worker address", () => {
  const { text, missing } = fillTemplate("<<WORKER_URL>>/x for <<OWNER_NAME>> at <<PUBLIC_CONTACT_EMAIL_SPOKEN>>", ENV);
  assert.deepEqual(missing, []);
  assert.equal(text, "https://comms-hub-calls.example.workers.dev/x for Alex Example at hello at example dot com");
});

test("fillTemplate leaves Telnyx's own {{variables}} alone", () => {
  const { text } = fillTemplate("{{call_control_id}} {{telnyx_end_user_target}}", ENV);
  assert.equal(text, "{{call_control_id}} {{telnyx_end_user_target}}");
});

test("fillTemplate names what is missing and refuses a Worker address with a path", () => {
  assert.deepEqual(fillTemplate("<<OWNER_NAME>> <<OWNER_FIRST_NAME>>", { OWNER_NAME: "A" }).missing, ["OWNER_FIRST_NAME"]);
  const bad = fillTemplate("<<WORKER_URL>>", { WORKER_URL: "https://x.example.dev/path" });
  assert.equal(bad.missing.length, 1);
  assert.match(missingMessage(bad.missing), /WORKER_URL/);
});

for (const name of FILES) {
  test(`assistant/${name} is fully filled by the documented settings`, () => {
    const raw = read(name);
    const { text, missing } = fillTemplate(raw, ENV);
    assert.deepEqual(missing, []);
    assert.deepEqual(placeholdersIn(text), []);
    if (name.endsWith(".json")) assert.doesNotThrow(() => JSON.parse(text));
  });

  test(`assistant/${name} holds no one's name or address`, () => {
    const raw = read(name);
    assert.doesNotMatch(raw, /Nathan|Watkins|n8builds\.workers\.dev|n8watkins/);
  });
}
