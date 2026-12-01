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
  timeout: 30_000,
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
