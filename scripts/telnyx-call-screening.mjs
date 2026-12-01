// Sets Telnyx inbound call screening on one phone number.
// Run with: pass-env run -- node scripts/telnyx-call-screening.mjs <last 4 digits> <disabled|flag_calls|reject_calls>
// flag_calls lets suspected spam through with a "spam likely" label; reject_calls blocks it.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const [last4, mode] = process.argv.slice(2);
const MODES = ["disabled", "flag_calls", "reject_calls"];
if (!key || !/^\d{4}$/.test(last4 ?? "") || !MODES.includes(mode)) {
  console.error(`Usage: pass-env run -- node scripts/telnyx-call-screening.mjs <last4> <${MODES.join("|")}>`);
  process.exit(1);
}
const headers = {
  Authorization: `Bearer ${key}`,
  Accept: "application/json",
  "Content-Type": "application/json",
};

const numbers = (await (await fetch(`${BASE}/phone_numbers?page[size]=50`, { headers })).json()).data ?? [];
const number = numbers.find((n) => n.phone_number.endsWith(last4));
if (!number) {
  console.error(`No number ending in ${last4} on this account.`);
  process.exit(1);
}

const res = await fetch(`${BASE}/phone_numbers/${number.id}/voice`, {
  method: "PATCH",
  headers,
  body: JSON.stringify({ inbound_call_screening: mode }),
});
if (!res.ok) {
  console.error(`HTTP ${res.status} ${(await res.text()).slice(0, 500)}`);
  process.exit(1);
}

const after = (await (await fetch(`${BASE}/phone_numbers/${number.id}/voice`, { headers })).json()).data;
const ok = after?.inbound_call_screening === mode;
console.log(`Number ...${last4} call screening: ${after?.inbound_call_screening} (${ok ? "OK" : "NOT SET"})`);
process.exit(ok ? 0 : 1);
