// Starts the real Worker locally with the fictional dataset, for the Playwright tests:
//   1. a fresh local D1 database and R2 bucket in web/.e2e/state (never the real ones),
//   2. a small server for the Access public keys on 127.0.0.1:8871,
//   3. `wrangler dev` on 127.0.0.1:8862, which also builds the web app first.
// Everything here is local. Stop it with Ctrl+C (Playwright stops it when the run ends).

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { buildSeed } from "../scripts/seed.mjs";
import { AUD, E2E_DIR, JWKS_PORT, OWNER, TEAM, WORKER_PORT, jwks } from "./keys.mjs";

const workerDir = join(E2E_DIR, "..", "..");
const state = join(E2E_DIR, "state");
const files = join(E2E_DIR, "files");

rmSync(state, { recursive: true, force: true });
rmSync(files, { recursive: true, force: true });
mkdirSync(files, { recursive: true });

const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };

function wrangler(args) {
  const r = spawnSync("npx", ["--no-install", "wrangler", ...args], { cwd: workerDir, env, encoding: "utf8" });
  if (r.status !== 0) {
    process.stderr.write(r.stdout + r.stderr);
    throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed`);
  }
}

const seed = buildSeed(new Date(), { deviceToken: process.env.HUB_E2E_DEVICE_TOKEN });
writeFileSync(join(files, "seed.sql"), seed.sql);
wrangler(["d1", "migrations", "apply", "comms-hub-calls", "--local", "--persist-to", state]);
wrangler(["d1", "execute", "comms-hub-calls", "--local", "--persist-to", state, "--file", join(files, "seed.sql")]);
for (const r of seed.recordings) {
  const file = join(files, r.key.replace(/\//g, "_"));
  writeFileSync(file, r.wav);
  wrangler(["r2", "object", "put", `comms-hub-recordings/${r.key}`, "--local", "--persist-to", state, "--file", file, "--content-type", "audio/wav"]);
}

const keys = JSON.stringify(jwks());
const jwksServer = createServer((req, res) => {
  if (req.url === "/cdn-cgi/access/certs") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(keys);
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(JWKS_PORT, "127.0.0.1");

const fake = (name, value) => ["--var", `${name}:${value}`];
const dev = spawn(
  "npx",
  [
    "--no-install",
    "wrangler",
    "dev",
    // Remote bindings off: the Workers AI binding is marked remote in wrangler.jsonc, and a test run
    // must never reach Cloudflare. Voicemail transcripts are off here anyway.
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    String(WORKER_PORT),
    "--persist-to",
    state,
    "--show-interactive-dev-session=false",
    // A run beside another (parallel worktrees) also needs its own debugger port.
    ...(process.env.HUB_E2E_INSPECTOR_PORT ? ["--inspector-port", process.env.HUB_E2E_INSPECTOR_PORT] : []),
    ...fake("ACCESS_TEAM_DOMAIN", TEAM),
    ...fake("ACCESS_AUD", AUD),
    ...fake("OWNER_EMAIL", OWNER),
    ...(process.env.HUB_E2E_CALLING === "1" ? fake("WEBRTC_CREDENTIAL_ID", "e2e-credential") : []),
    // Obviously fake values for the Worker's required secrets; nothing here reaches Telnyx.
    ...fake("TELNYX_PUBLIC_KEY", ""),
    ...fake("TELNYX_API_KEY", "e2e-not-a-key"),
    ...fake("ASSISTANT_ID", "assistant-e2e"),
    ...fake("EMAIL_TO", "owner@example.test"),
    ...fake("EMAIL_FROM", "calls@example.test"),
    ...fake("LINK_SECRET", "e2e-link-secret-0123456789"),
    ...fake("HEALTH_TOKEN", "e2e-health-token"),
  ],
  // Same process group as this script: Playwright (or Ctrl+C) stops the whole group, workerd included.
  { cwd: workerDir, env, stdio: ["ignore", "inherit", "inherit"] },
);

const stop = () => {
  dev.kill("SIGTERM");
  jwksServer.close();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
process.on("SIGHUP", stop);
process.on("exit", stop);
dev.on("exit", (code) => {
  jwksServer.close();
  process.exit(code ?? 0);
});
