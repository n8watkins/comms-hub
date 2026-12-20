// Sets the audio formats (codecs) the app's Telnyx line may use, and reads the result back.
// Only the "<prefix> App" credential connection is touched: the leg between Telnyx and the Android app.
// Run with: pass-env run -- node scripts/telnyx-app-line-codecs.mjs OPUS G722 G711U G711A G729
// With no formats it only prints the current list. Prints no number, address or key.

const BASE = "https://api.telnyx.com/v2";
import { resourcePrefix } from "./lib/assistant-template.mjs";

const PREFIX = resourcePrefix(process.env);
const CONNECTION_NAME = `${PREFIX} App`;

const key = process.env.TELNYX_API_KEY;
if (!key) {
  console.error("Run with: pass-env run -- node scripts/telnyx-app-line-codecs.mjs [CODEC ...] (needs TELNYX_API_KEY)");
  process.exit(1);
}
const wanted = process.argv.slice(2);

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data: json?.data, errors: json?.errors };
}
const errorText = (r) => JSON.stringify(r.errors ?? null);

const list = await call("GET", `/credential_connections?filter[connection_name][contains]=${encodeURIComponent(CONNECTION_NAME)}&page[size]=250`);
const before = (list.data ?? []).find((c) => c.connection_name === CONNECTION_NAME);
if (!before) {
  console.error(`Connection "${CONNECTION_NAME}" not found (HTTP ${list.status}).`);
  process.exit(1);
}
console.log(`Current formats: ${(before.inbound?.codecs ?? []).join(", ")}`);
if (wanted.length === 0) process.exit(0);

const patch = await call("PATCH", `/credential_connections/${encodeURIComponent(before.id)}`, { inbound: { codecs: wanted } });
if (!patch.ok) {
  console.error(`The change was refused, nothing changed: HTTP ${patch.status} ${errorText(patch)}`);
  process.exit(1);
}

const read = await call("GET", `/credential_connections/${encodeURIComponent(before.id)}`);
const after = read.data;
console.log(`Formats now: ${(after?.inbound?.codecs ?? []).join(", ")}`);

// A partial update must not reset the line's other inbound settings: say so if any moved.
const moved = Object.keys(before.inbound ?? {}).filter(
  (k) => k !== "codecs" && JSON.stringify(before.inbound[k]) !== JSON.stringify(after?.inbound?.[k]),
);
console.log(moved.length ? `Other inbound settings changed too: ${moved.join(", ")}` : "No other inbound setting changed.");
if (moved.length) process.exit(1);
