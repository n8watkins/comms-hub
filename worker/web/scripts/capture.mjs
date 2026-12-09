// Records what the real Worker answers for the fictional dataset, for the single-file preview.
// Needs the local end-to-end Worker running (node e2e/server.mjs). Writes src/preview/fixtures.json.
//
// The preview then shows exactly what the API sends, with no second copy of the server's logic. One
// addition is made here and marked: two calls on the "human" route (answered by the owner), which the
// human-first routing lane adds to the schema; this branch's database cannot hold them yet.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WORKER_PORT, accessToken } from "../e2e/keys.mjs";

const base = `http://127.0.0.1:${WORKER_PORT}`;
const headers = { "cf-access-jwt-assertion": accessToken(1) };

async function get(path) {
  const res = await fetch(`${base}${path}`, { headers });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

const FILTERS = ["all", "missed", "voicemail", "assistant", "human", "blocked", "flagged"];
const calls = {};
for (const f of FILTERS) calls[f] = (await get(`/api/calls?filter=${f}&limit=100`)).calls;

// The audio itself is not stored here: the preview build makes the same files from the dataset
// (virtual:preview-audio in vite.config.ts), which keeps this file small enough to commit.
const details = {};
for (const c of calls.all) details[c.id] = (await get(`/api/calls/${c.id}`)).call;

// -- The marked addition: calls the owner answered himself (route "human"). --
const minutes = (m) => new Date(Date.now() - m * 60_000).toISOString();
const human = [
  {
    id: "demo-h001-answered",
    from: "+19495550121",
    callerIdName: null,
    name: "Marco Example",
    organization: "Fabrikam Dental",
    callerType: null,
    callerTypeLabel: null,
    gist: null,
    startedAt: minutes(38),
    durationSecs: 412,
    route: "human",
    kind: "human",
    fallbackReason: null,
    flags: [],
    isSpam: false,
    audio: "none",
    recordingSecs: null,
  },
  {
    id: "demo-h002-answered",
    from: "+14155550166",
    callerIdName: "S TESTWELL",
    name: "S TESTWELL",
    organization: null,
    callerType: null,
    callerTypeLabel: null,
    gist: null,
    startedAt: minutes(60 * 27),
    durationSecs: 1268,
    route: "human",
    kind: "human",
    fallbackReason: null,
    flags: [],
    isSpam: false,
    audio: "none",
    recordingSecs: null,
  },
];
for (const h of human) {
  details[h.id] = { ...h, to: "+15555550199", answeredAt: h.startedAt, screening: "clear", endedBy: null, summary: null, transcript: [], blocked: false };
}
const byTime = (a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0);
calls.all = [...calls.all, ...human].sort(byTime);
calls.human = human;

const fixtures = {
  capturedAt: new Date().toISOString(),
  session: await get("/api/session"),
  status: (await get("/api/status")).status,
  calls,
  details,
  blocked: (await get("/api/blocked")).blocked,
  devices: (await get("/api/devices")).devices,
};
fixtures.session.calling = { configured: true };
fixtures.status.calling = { configured: true };
// The marked addition, continued: the ringing settings as the human-first lane configures them.
fixtures.status.ringing = { mode: "app_then_cell", quietStart: "21:00", quietEnd: "08:00", doNotDisturb: false };

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "preview", "fixtures.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(fixtures, null, 1)}\n`);
console.log(`wrote ${out} (${Math.round(JSON.stringify(fixtures).length / 1024)} KB)`);
