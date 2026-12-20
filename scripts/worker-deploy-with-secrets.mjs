// Deploys a Worker together with its secrets, without writing the secrets to disk.
// Needed for the first deploy (a Worker that does not exist yet cannot take `wrangler secret put`),
// and usable any time the secrets should be refreshed from pass.
// Run with: pass-env run -- node scripts/worker-deploy-with-secrets.mjs [calls|failover]
// (or, without pass-env: node --env-file=.env scripts/worker-deploy-with-secrets.mjs [calls|failover]; see .env.example)
// "calls" (the default) is the main call Worker in worker/, "failover" is the safety-net Worker in failover/.
//
// Required and optional secrets:
// - Every REQUIRED secret must be set (in pass, listed in .env.pass); otherwise nothing is deployed.
//   The list must equal `secrets.required` in the Worker's wrangler.jsonc, which this script checks.
// - An OPTIONAL secret is sent only when it is set. One that is not set is left out of the file.
//
// What `wrangler deploy --secrets-file` does with secrets that are not in the file (checked in the
// Wrangler docs on 2026-12-01, "Commands > Workers > deploy" and "Configuration > Secrets"): "Existing
// secrets not included in the file are preserved from the previous version", and "Secrets are never
// deleted by a deployment". So leaving an optional secret out never removes one that is already set on
// the Worker (for example with `wrangler secret put`). To remove a secret, run `wrangler secret delete`.
//
// Wrangler only takes secrets from a file path, so they are handed over through a named pipe in a
// private temporary folder: the values pass through memory and are never stored. Only names are printed.

import { execFileSync, spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TARGETS = {
  calls: {
    folder: "../worker/",
    required: ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM", "LINK_SECRET", "HEALTH_TOKEN"],
    // Must equal the names declared in worker/src/optional-secrets.d.ts (checked below).
    optional: [
      "APP_SIP_URI",
      "OWNER_CELL",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_REFRESH_TOKEN",
      "ACCESS_TEAM_DOMAIN",
      "ACCESS_AUD",
      "OWNER_EMAIL",
      "WEBRTC_CREDENTIAL_ID",
      "GOOGLE_SERVER_CLIENT_ID",
      "GOOGLE_ANDROID_CLIENT_ID",
      "BUSINESS_NUMBER",
      "FCM_SERVICE_ACCOUNT",
      "TELNYX_MESSAGING_PROFILE_ID",
      "GOOGLE_CALENDAR_ID",
      "GOOGLE_BUSY_CALENDAR_IDS",
    ],
    // Optional secrets not declared in the file above because wrangler.jsonc already has a var of the same
    // name (typed there). When set in pass, the secret replaces the var's value ("primary").
    optionalOverridingVars: ["GOOGLE_CALENDAR_ID"],
    optionalDeclarations: "src/optional-secrets.d.ts",
  },
  failover: {
    folder: "../failover/",
    required: ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM", "HEALTH_TOKEN"],
    optional: [],
  },
};

const targetName = process.argv[2] ?? "calls";
const target = TARGETS[targetName];
if (!target) {
  console.error("Usage: pass-env run -- node scripts/worker-deploy-with-secrets.mjs [calls|failover]");
  process.exit(1);
}
const cwd = fileURLToPath(new URL(target.folder, import.meta.url));

// The committed wrangler.jsonc is a template with placeholder ids. Your own values live in wrangler.local.jsonc
// (gitignored, a copy of the template); it is used whenever it exists, and a template with placeholders is never deployed.
const configFile = existsSync(join(cwd, "wrangler.local.jsonc")) ? "wrangler.local.jsonc" : "wrangler.jsonc";
const config = readFileSync(join(cwd, configFile), "utf8");
if (/"(?:database_id|id)"\s*:\s*"0{8}(?:-0{4}){3}-0{12}"|"(?:database_id|id)"\s*:\s*"0{32}"|"MAIN_URL"\s*:\s*"[^"]*your-subdomain/.test(config)) {
  console.error(`${target.folder}${configFile} still has the template's placeholder ids or addresses.`);
  console.error(`Copy it to ${target.folder}wrangler.local.jsonc, fill in your own ids (README, "Run it on your own Telnyx account"), and run again.`);
  process.exit(1);
}
console.log(`Deploying with ${target.folder}${configFile}.`);

// The required list here must match the config: Wrangler refuses a deploy while a required secret is
// missing on the Worker, and a name missing here would never be sent.
const block = /"secrets"\s*:\s*\{\s*"required"\s*:\s*\[([^\]]*)\]/.exec(config);
const declared = block ? [...block[1].matchAll(/"([A-Z0-9_]+)"/g)].map((m) => m[1]).sort() : null;
if (!declared || declared.join(",") !== [...target.required].sort().join(",")) {
  console.error(`The required secrets here do not match secrets.required in ${target.folder}${configFile}. Update this script, or your local copy of the template.`);
  process.exit(1);
}

// The optional list must match the Worker's own declaration of its optional secrets, so a secret added
// there is never silently left out of a deploy.
if (target.optionalDeclarations) {
  const source = readFileSync(join(cwd, target.optionalDeclarations), "utf8");
  const names = [...source.matchAll(/^\s*([A-Z][A-Z0-9_]*)\?:\s*string;/gm)].map((m) => m[1]).sort();
  const declaredHere = target.optional.filter((n) => !(target.optionalOverridingVars ?? []).includes(n));
  if (names.join(",") !== [...declaredHere].sort().join(",")) {
    console.error(`The optional secrets here do not match ${target.folder}${target.optionalDeclarations}. Update this script.`);
    process.exit(1);
  }
}

const set = (name) => typeof process.env[name] === "string" && process.env[name] !== "";
const missing = target.required.filter((n) => !set(n));
if (missing.length) {
  console.error(`Missing required secrets: ${missing.join(", ")}. Put them in the environment (see .env.example), for example with node --env-file=.env.`);
  process.exit(1);
}
const optionalSent = target.optional.filter(set);
const optionalKept = target.optional.filter((n) => !set(n));
const sending = [...target.required, ...optionalSent];
console.log(`Sending ${sending.length} secrets: ${sending.join(", ")}.`);
if (optionalKept.length) console.log(`Not in pass, so left as they are on the Worker (set or not): ${optionalKept.join(", ")}.`);

const secrets = JSON.stringify(Object.fromEntries(sending.map((n) => [n, process.env[n]])));

// The child must not inherit the secrets as environment variables; it reads them from the pipe only.
const env = { ...process.env };
for (const n of [...target.required, ...target.optional]) delete env[n];

const dir = await mkdtemp(join(tmpdir(), "comms-hub-deploy-"));
const pipe = join(dir, "secrets.json");
execFileSync("mkfifo", ["-m", "600", pipe]);

const child = spawn("npx", ["wrangler", "deploy", "--config", configFile, "--secrets-file", pipe], { cwd, env, stdio: ["ignore", "inherit", "inherit"] });
// Opening a named pipe for writing waits until wrangler opens it for reading.
const writer = createWriteStream(pipe);
writer.on("error", () => {});
writer.end(secrets);

child.on("exit", async (code) => {
  writer.destroy();
  await rm(dir, { recursive: true, force: true });
  process.exit(code ?? 1);
});
