// Deploys the Worker together with its secrets, without writing the secrets to disk.
// Needed for the first deploy (a Worker that does not exist yet cannot take `wrangler secret put`),
// and usable any time the secrets should be refreshed from pass.
// Run with: pass-env run -- node scripts/worker-deploy-with-secrets.mjs
//
// Wrangler only takes secrets from a file path, so they are handed over through a named pipe
// in a private temporary folder: the values pass through memory and are never stored.

import { execFileSync, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NAMES = ["TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM"];
const missing = NAMES.filter((n) => !process.env[n]);
if (missing.length) {
  console.error(`Missing: ${missing.join(", ")}. Run through pass-env.`);
  process.exit(1);
}
const secrets = JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, process.env[n]])));

// The child must not inherit the secrets as environment variables; it reads them from the pipe only.
const env = { ...process.env };
for (const n of NAMES) delete env[n];

const dir = await mkdtemp(join(tmpdir(), "comms-hub-deploy-"));
const pipe = join(dir, "secrets.json");
execFileSync("mkfifo", ["-m", "600", pipe]);

const child = spawn("npx", ["wrangler", "deploy", "--secrets-file", pipe], {
  cwd: fileURLToPath(new URL("../worker/", import.meta.url)),
  env,
  stdio: ["ignore", "inherit", "inherit"],
});
// Opening a named pipe for writing waits until wrangler opens it for reading.
const writer = createWriteStream(pipe);
writer.on("error", () => {});
writer.end(secrets);

child.on("exit", async (code) => {
  writer.destroy();
  await rm(dir, { recursive: true, force: true });
  process.exit(code ?? 1);
});
