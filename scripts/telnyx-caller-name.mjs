// Sets the outbound caller name (CNAM listing) on one phone number.
// Run with: pass-env run -- node scripts/telnyx-caller-name.mjs <last 4 digits> "<NAME>"
// The name is at most 15 characters: capital letters, digits and spaces.
// Telnyx lists this as free; it can take up to 72 hours to reach the caller-name databases.

const BASE = "https://api.telnyx.com/v2";
const key = process.env.TELNYX_API_KEY;
const [last4, rawName] = process.argv.slice(2);
const name = (rawName ?? "").trim().toUpperCase();
if (!key || !/^\d{4}$/.test(last4 ?? "") || !/^[A-Z0-9 ]{1,15}$/.test(name)) {
  console.error('Usage: pass-env run -- node scripts/telnyx-caller-name.mjs <last4> "<NAME, up to 15 letters, digits or spaces>"');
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
  body: JSON.stringify({ cnam_listing: { cnam_listing_enabled: true, cnam_listing_details: name } }),
});
if (!res.ok) {
  console.error(`HTTP ${res.status} ${(await res.text()).slice(0, 600)}`);
  process.exit(1);
}

const after = (await (await fetch(`${BASE}/phone_numbers/${number.id}/voice`, { headers })).json()).data;
const listing = after?.cnam_listing ?? {};
const ok = listing.cnam_listing_enabled === true && listing.cnam_listing_details === name;
console.log(`Number ...${last4} caller name: ${listing.cnam_listing_details ?? "none"} (enabled: ${listing.cnam_listing_enabled}) ${ok ? "OK" : "NOT SET"}`);
process.exit(ok ? 0 : 1);
