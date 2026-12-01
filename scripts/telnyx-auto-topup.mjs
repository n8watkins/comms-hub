// Turns Telnyx automatic top-up on or off, using the payment method already saved on the account.
// Run with: pass-env run -- node scripts/telnyx-auto-topup.mjs on <threshold dollars> <top-up dollars>
//       or: pass-env run -- node scripts/telnyx-auto-topup.mjs off
// "on 5 10" means: when the balance drops below $5, add $10. It adds no money by itself right now.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const [mode, threshold, amount] = process.argv.slice(2);
const money = (v) => /^\d{1,4}(\.\d{1,2})?$/.test(v ?? "");
if (!key || !["on", "off"].includes(mode) || (mode === "on" && (!money(threshold) || !money(amount)))) {
  console.error("Usage: on <threshold dollars> <top-up dollars> | off");
  process.exit(1);
}
const headers = {
  Authorization: `Bearer ${key}`,
  Accept: "application/json",
  "Content-Type": "application/json",
};

const body =
  mode === "on"
    ? { enabled: true, threshold_amount: Number(threshold).toFixed(2), recharge_amount: Number(amount).toFixed(2) }
    : { enabled: false };

const res = await fetch(`${BASE}/payment/auto_recharge_prefs`, { method: "PATCH", headers, body: JSON.stringify(body) });
if (!res.ok) {
  console.error(`HTTP ${res.status} ${(await res.text()).slice(0, 600)}`);
  process.exit(1);
}
const after = (await (await fetch(`${BASE}/payment/auto_recharge_prefs`, { headers })).json()).data;
console.log(
  `Auto top-up: ${after.enabled ? "ON" : "OFF"}, below $${after.threshold_amount} add $${after.recharge_amount}, paid by ${after.preference}`,
);
process.exit(after.enabled === (mode === "on") ? 0 : 1);
