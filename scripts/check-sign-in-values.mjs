// Says whether the values behind the Hub's and the Android app's sign-in have the shape the Worker accepts,
// using the same rules as worker/src/access.ts and worker/src/google-signin.ts. Prints yes/no and lengths only.
// Run with: pass-env run -- node scripts/check-sign-in-values.mjs

const read = (name) => (process.env[name] ?? "").trim();
const CLIENT_ID = /^[A-Za-z0-9._-]{1,200}$/;

const email = read("OWNER_EMAIL").toLowerCase();
const server = read("GOOGLE_SERVER_CLIENT_ID");
const android = read("GOOGLE_ANDROID_CLIENT_ID");
const number = read("BUSINESS_NUMBER");

const checks = [
  ["OWNER_EMAIL is set", email !== ""],
  ["OWNER_EMAIL contains @", email.includes("@")],
  ["OWNER_EMAIL has no spaces", !/\s/.test(email)],
  ["OWNER_EMAIL ends with gmail.com", email.endsWith("@gmail.com")],
  ["GOOGLE_SERVER_CLIENT_ID has the client id shape", CLIENT_ID.test(server)],
  ["GOOGLE_ANDROID_CLIENT_ID has the client id shape", CLIENT_ID.test(android)],
  ["the two client ids differ", server !== "" && server !== android],
  ["BUSINESS_NUMBER is E.164", /^\+[1-9]\d{6,14}$/.test(number)],
];
let failed = false;
for (const [label, ok] of checks) {
  if (!ok) failed = true;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
}
console.log(`OWNER_EMAIL length: ${email.length}`);
process.exit(failed ? 1 : 0);
