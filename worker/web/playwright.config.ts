// Smoke tests of the real Worker and the built app, run locally with the fictional dataset.
// `npm run e2e` (e2e/run.mjs) starts e2e/server.mjs (local D1, R2 and a stand-in for Access), then runs
// these headless and muted.

import { defineConfig, devices } from "@playwright/test";
import { WORKER_PORT, accessToken } from "./e2e/keys.mjs";

export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  // These run against a real local Worker (workerd, local D1 and R2) on a shared machine. When the machine
  // is saturated, workerd can stall every request for several seconds at once, static files included (seen
  // in a trace on 2026-12-08: headers after 2 s, bodies still not in after 5 s, while two builds ran). That
  // is the machine, not the app, so each check waits up to 15 s instead of Playwright's default 5 s.
  // Nothing here is retried: a check that is wrong still fails.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: `http://127.0.0.1:${WORKER_PORT}`,
    headless: true,
    // What Cloudflare Access adds to every request after the owner signs in.
    extraHTTPHeaders: { "cf-access-jwt-assertion": accessToken(2) },
    launchOptions: { args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 }, browserName: "chromium" } },
    { name: "phone-small", use: { ...devices["Pixel 7"], viewport: { width: 360, height: 640 }, browserName: "chromium" } },
    { name: "phone-landscape", use: { ...devices["Pixel 7 landscape"], viewport: { width: 844, height: 390 }, browserName: "chromium" } },
    { name: "desktop", use: { viewport: { width: 1440, height: 900 }, browserName: "chromium" } },
  ],
  // The local Worker is started by e2e/run.mjs (`npm run e2e`), not by Playwright; see that file for why.
});
