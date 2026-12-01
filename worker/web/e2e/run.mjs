// `npm run e2e`: starts the local Worker (e2e/server.mjs), waits until it answers, runs Playwright
// against it, and stops it again, whatever the result.
//
// Playwright's own webServer option is not used: on some machines (WSL among them) a connection to a
// closed local port hangs instead of being refused, and Playwright's first "is it already up?" check
// then waits minutes. Here every check has a short timeout.

import { spawn, spawnSync } from "node:child_process";
import { WORKER_PORT } from "./keys.mjs";

// e2e/preview.spec.ts tests the single-file preview, so it is built first (it takes a second).
const built = spawnSync("npx", ["--no-install", "vite", "build", "--mode", "preview", "--logLevel", "error"], { stdio: "inherit" });
if (built.status !== 0) process.exit(built.status ?? 1);

const server = spawn("node", ["e2e/server.mjs"], { stdio: ["ignore", "ignore", "inherit"], detached: true });
const stop = () => {
  try {
    if (server.pid) process.kill(-server.pid, "SIGTERM");
  } catch {
    // Already stopped.
  }
};
process.on("SIGINT", () => {
  stop();
  process.exit(130);
});

const deadline = Date.now() + 180_000;
let ready = false;
while (Date.now() < deadline && server.exitCode === null) {
  try {
    const res = await fetch(`http://127.0.0.1:${WORKER_PORT}/health`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      ready = true;
      break;
    }
  } catch {
    // Not up yet.
  }
  await new Promise((r) => setTimeout(r, 1000));
}
if (!ready) {
  stop();
  console.error("The local Worker did not start.");
  process.exit(1);
}

const tests = spawn("npx", ["--no-install", "playwright", "test", ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, HUB_E2E_REUSE: "1" } });
const code = await new Promise((resolve) => tests.on("exit", (c) => resolve(c ?? 1)));
stop();
process.exit(code);
