// Turns on Telnyx's deletion lock for every phone number on the account,
// so a number cannot be released by accident.
// Run with: pass-env run -- node scripts/telnyx-lock-numbers.mjs
// Changes one setting per number (deletion_lock_enabled) and nothing else.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
if (!key) {
  console.error("TELNYX_API_KEY is not set. Run through pass-env.");
  process.exit(1);
}
const headers = {
  Authorization: `Bearer ${key}`,
  Accept: "application/json",
  "Content-Type": "application/json",
};

const list = await fetch(`${BASE}/phone_numbers?page[size]=50`, { headers });
const numbers = (await list.json()).data ?? [];
let failed = 0;

for (const n of numbers) {
  const last4 = n.phone_number.slice(-4);
  if (n.deletion_lock_enabled) {
    console.log(`...${last4}: already locked`);
    continue;
  }
  const res = await fetch(`${BASE}/phone_numbers/${n.id}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ deletion_lock_enabled: true }),
  });
  const body = await res.json().catch(() => ({}));
  const now = body?.data?.deletion_lock_enabled;
  if (res.ok && now === true) {
    console.log(`...${last4}: locked`);
  } else {
    failed += 1;
    console.log(`...${last4}: NOT locked (HTTP ${res.status}) ${JSON.stringify(body?.errors ?? body).slice(0, 300)}`);
  }
}
process.exit(failed ? 1 : 0);
