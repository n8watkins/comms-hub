// Read-only: shows the Telnyx balance and the automatic top-up setting, in dollars.
// Run with: pass-env run -- node scripts/telnyx-balance.mjs
// Makes GET requests only. It prints the names of the fields Telnyx answered with, so the Worker's balance
// alert (worker/src/balance.ts) can be checked against the live answer. It never prints the key.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
if (!key) {
  console.error("TELNYX_API_KEY is not set. Run through pass-env.");
  process.exit(1);
}

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
  if (!res.ok) {
    console.error(`GET ${path}: HTTP ${res.status}`);
    process.exit(1);
  }
  return (await res.json()).data ?? {};
}

const balance = await get("/balance");
console.log("GET /balance fields:", Object.keys(balance).join(", "));
for (const name of ["balance", "available_credit", "credit_limit", "pending"]) {
  if (name in balance) console.log(`  ${name}: $${balance[name]}`);
}
console.log(`  currency: ${balance.currency}`);

const topup = await get("/payment/auto_recharge_prefs");
console.log("\nGET /payment/auto_recharge_prefs fields:", Object.keys(topup).join(", "));
console.log(`  automatic top-up: ${topup.enabled ? "ON" : "OFF"}`);
if (topup.threshold_amount !== undefined) console.log(`  recharges below: $${topup.threshold_amount}`);
if (topup.recharge_amount !== undefined) console.log(`  adds: $${topup.recharge_amount}`);
