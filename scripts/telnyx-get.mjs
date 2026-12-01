// Read one Telnyx API path. GET only, sensitive fields redacted.
// Run with: pass-env run -- node scripts/telnyx-get.mjs "/ai/assistants"
// The output can contain phone numbers and account details: do not commit it.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const path = process.argv[2];
if (!key || !path || !path.startsWith("/")) {
  console.error('Usage: pass-env run -- node scripts/telnyx-get.mjs "/path?query"');
  process.exit(1);
}

const SENSITIVE = /pass|secret|token|api_key|private|credential_json|sip_username|user_name/i;
function redact(value, name = "") {
  if (Array.isArray(value)) return value.map((v) => redact(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  if (name && SENSITIVE.test(name) && value !== null && value !== "") return "[redacted]";
  return value;
}

const res = await fetch(`${BASE}${path}`, {
  method: "GET",
  headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
});
const text = await res.text();
console.log(`HTTP ${res.status}`);
try {
  console.log(JSON.stringify(redact(JSON.parse(text)), null, 1));
} catch {
  console.log(text.slice(0, 2000));
}
process.exit(res.ok ? 0 : 1);
