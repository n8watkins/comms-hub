// Read-only inventory of a Telnyx account.
// Run with: pass-env run -- node scripts/telnyx-audit.mjs
// Makes GET requests only and never changes anything.
// The output contains phone numbers and account details: do not commit it.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
if (!key) {
  console.error("TELNYX_API_KEY is not set. Run through pass-env.");
  process.exit(1);
}

const SENSITIVE = /pass|secret|token|api_key|private|credential_json|sip_username|user_name/i;

function redact(value, name = "") {
  if (Array.isArray(value)) return value.map((v) => redact(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redact(v, k)]),
    );
  }
  if (name && SENSITIVE.test(name) && value !== null && value !== "") {
    return "[redacted]";
  }
  return value;
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  return { status: res.status, body };
}

const SECTIONS = [
  ["Balance", "/balance"],
  ["Auto top-up settings", "/payment/auto_recharge_prefs"],
  ["Phone numbers", "/phone_numbers?page[size]=50"],
  ["Phone number voice settings", "/phone_numbers/voice?page[size]=50"],
  ["Phone number messaging settings", "/phone_numbers/messaging?page[size]=50"],
  ["Messaging profiles", "/messaging_profiles?page[size]=50"],
  ["Connections (all types)", "/connections?page[size]=50"],
  ["Credential connections", "/credential_connections?page[size]=50"],
  ["Voice API applications", "/call_control_applications?page[size]=50"],
  ["TeXML applications", "/texml_applications?page[size]=50"],
  ["Outbound voice profiles", "/outbound_voice_profiles?page[size]=50"],
  ["Telephony (SIP/WebRTC) credentials", "/telephony_credentials?page[size]=50"],
  ["Mobile push credentials", "/mobile_push_credentials?page[size]=50"],
  ["AI assistants", "/ai/assistants"],
  ["10DLC brands", "/10dlc/brand?page=1&recordsPerPage=50"],
  ["10DLC number assignments", "/10dlc/phone_number_campaigns?page=1&recordsPerPage=50"],
  ["Number orders", "/number_orders?page[size]=20"],
  ["Requirement groups", "/requirement_groups"],
];

for (const [title, path] of SECTIONS) {
  const { status, body } = await get(path);
  console.log(`\n===== ${title} (GET ${path}) -> HTTP ${status} =====`);
  const data = body?.data ?? body?.records ?? body;
  console.log(JSON.stringify(redact(data), null, 1));
  if (body?.meta) console.log("meta:", JSON.stringify(body.meta));
}

// Campaigns can only be listed per brand.
const brands = await get("/10dlc/brand?page=1&recordsPerPage=50");
for (const brand of brands.body?.records ?? []) {
  const path = `/10dlc/campaign?brandId=${encodeURIComponent(brand.brandId)}&page=1&recordsPerPage=50`;
  const { status, body } = await get(path);
  console.log(`\n===== 10DLC campaigns for brand ${brand.brandId} -> HTTP ${status} =====`);
  console.log(JSON.stringify(redact(body?.records ?? body), null, 1));
}
