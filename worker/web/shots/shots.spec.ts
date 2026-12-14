// Every screen and state of the Hub, from the preview build, for review. Each test saves one picture
// per size and theme into HUB_SHOTS_DIR; the file name says the state, the size and the theme.
//
// The preview file is a fragment its host wraps in a page; harness.html does the same here. Its address
// carries only a view name (`#calls`), so start states (loading, empty, Google off) are handed in
// before the page loads through `window.__HUB_START`.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test, type Page } from "@playwright/test";

const harness = resolve(import.meta.dirname, "../dist-preview/harness.html");
const out = process.env.HUB_SHOTS_DIR ?? resolve(import.meta.dirname, "../test-results/shots");

test.beforeAll(() => {
  const fragment = readFileSync(resolve(import.meta.dirname, "../dist-preview/index.html"), "utf8");
  writeFileSync(
    harness,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>${fragment}</body></html>`,
  );
});

interface Start {
  demo?: string;
}

async function open(page: Page, hash: string, start: Start = {}): Promise<void> {
  await page.addInitScript((s) => {
    (window as unknown as { __HUB_START: unknown }).__HUB_START = s;
  }, start);
  await page.goto(`${pathToFileURL(harness).href}#${hash}`);
  await page.waitForTimeout(700);
}

async function shot(page: Page, name: string, project: string): Promise<void> {
  await page.screenshot({ path: `${out}/${name}__${project}.png` });
}

interface State {
  name: string;
  hash: string;
  start?: Start;
  act?: (page: Page) => Promise<void>;
}

const incoming = (p: Page) =>
  p.evaluate(() => (window as unknown as { __hubDemo: { simulateIncoming: (n: string, m: string) => void } }).__hubDemo.simulateIncoming("+12135550142", "Priya Sample"));

async function dial(p: Page, digits: string): Promise<void> {
  for (const d of digits) await p.getByRole("button", { name: d === "0" ? "0, hold for plus" : d, exact: true }).click();
}

const STATES: State[] = [
  { name: "01-calls", hash: "calls" },
  { name: "02-calls-loading", hash: "calls", start: { demo: "loading" } },
  { name: "03-calls-filter-flagged", hash: "calls-flagged" },
  { name: "04-calls-empty", hash: "calls", start: { demo: "empty" } },
  { name: "05-calls-error", hash: "calls", start: { demo: "error" } },
  { name: "06-call-assistant", hash: "call-demo-0001-recruiter" },
  { name: "07-call-flagged-block-first", hash: "call-demo-0003-sales" },
  { name: "08-call-voicemail", hash: "call-demo-0002-voicemail" },
  {
    name: "09-call-voicemail-playing",
    hash: "call-demo-0002-voicemail",
    act: async (p) => {
      await p.getByRole("button", { name: /^Play voicemail/ }).click();
      await p.waitForTimeout(1600);
    },
  },
  { name: "10-call-missed", hash: "call-demo-0004-missed" },
  { name: "11-call-blocked", hash: "call-demo-0005-blocked" },
  { name: "12-call-answered-by-you", hash: "call-demo-h001-answered" },
  {
    name: "13-call-blocked-toast",
    hash: "call-demo-0003-sales",
    act: async (p) => {
      await p.getByRole("button", { name: "Block this number" }).click();
      await p.waitForTimeout(600);
    },
  },
  { name: "14-voicemail", hash: "voicemail" },
  { name: "15-blocked", hash: "blocked" },
  {
    name: "16-blocked-invalid",
    hash: "blocked",
    act: async (p) => {
      await p.getByLabel("Number", { exact: true }).fill("555-01");
      await p.getByRole("button", { name: "Block number" }).click();
    },
  },
  { name: "17-keypad", hash: "keypad" },
  { name: "18-keypad-number", hash: "keypad", act: (p) => dial(p, "2135550142") },
  { name: "19-keypad-calling-not-set-up", hash: "keypad", start: { demo: "nocalling" } },
  {
    name: "20-incoming-call",
    hash: "calls",
    act: async (p) => {
      await incoming(p);
      await p.waitForTimeout(300);
    },
  },
  {
    name: "21-in-call",
    hash: "call-demo-0001-recruiter",
    act: async (p) => {
      await incoming(p);
      await p.getByRole("button", { name: "Answer" }).click();
      await p.waitForTimeout(2200);
    },
  },
  {
    name: "22-in-call-keypad",
    hash: "keypad",
    act: async (p) => {
      // The reviewer's repro: dial, call, then open the keypad in the call bar.
      await dial(p, "2135550199");
      await p.getByRole("button", { name: /^Call \(/ }).click();
      await p.waitForTimeout(3600);
      await p.getByRole("region", { name: "Current call" }).getByRole("button", { name: "Keypad", exact: true }).click();
      await p.getByRole("region", { name: "Current call" }).getByRole("button", { name: "1", exact: true }).click();
      await p.waitForTimeout(300);
    },
  },
  {
    name: "23-outgoing-ringing",
    hash: "keypad",
    act: async (p) => {
      await dial(p, "2135550199");
      await p.getByRole("button", { name: /^Call \(/ }).click();
      await p.waitForTimeout(1500);
    },
  },
  { name: "24-settings-line", hash: "hub-settings-line" },
  { name: "25-settings-calling", hash: "hub-settings-calling" },
  { name: "26-settings-devices", hash: "hub-settings-devices" },
  {
    name: "27-settings-device-token",
    hash: "hub-settings-devices",
    act: async (p) => {
      await p.getByLabel("Device name").fill("Pixel 9 Pro");
      await p.getByRole("button", { name: "Create token" }).click();
      await p.waitForTimeout(500);
    },
  },
  { name: "27b-settings-data", hash: "hub-settings-data" },
  { name: "28-settings-display", hash: "hub-settings-display" },
  { name: "29-settings-account", hash: "hub-settings-account" },
  { name: "30-settings", hash: "hub-settings" },
  { name: "30b-settings-google", hash: "hub-settings-google" },
  { name: "30c-settings-google-off", hash: "hub-settings-google", start: { demo: "nogoogle" } },
  { name: "30d-call-in-contacts", hash: "call-demo-0006-client" },
  {
    name: "30e-call-save-contact",
    hash: "call-demo-0008-meetup",
    act: async (p) => {
      await p.getByRole("button", { name: "Save contact" }).click();
      await p.waitForTimeout(200);
    },
  },
  {
    name: "30f-calls-search",
    hash: "calls",
    act: async (p) => {
      await p.getByRole("searchbox", { name: "Search calls" }).fill("recruit");
      await p.waitForTimeout(200);
    },
  },
  { name: "30g-voicemail-list", hash: "blocked-voicemail" },
  { name: "30h-meetings", hash: "meetings" },
  { name: "30i-call-silent", hash: "call-demo-0017-silent" },
  { name: "31-signed-out", hash: "calls", start: { demo: "signedout" } },
  { name: "32-not-found", hash: "no-such-page" },
  {
    name: "33-offline",
    hash: "calls",
    act: async (p) => {
      await p.context().setOffline(true);
      await p.waitForTimeout(300);
    },
  },
  { name: "34-calls-one-line", hash: "calls", start: { demo: "oneline" } },
  { name: "35-calls-line-techforpros", hash: "calls-line-techforpros" },
  { name: "36-call-with-line", hash: "call-demo-0001-recruiter" },
  { name: "37-settings-lines", hash: "hub-settings-lines" },
  { name: "38-keypad-from-line", hash: "keypad", act: (p) => dial(p, "2135550142") },
];

for (const s of STATES) {
  test(s.name, async ({ page }, info) => {
    await open(page, s.hash, s.start);
    if (s.act) await s.act(page);
    await shot(page, s.name, info.project.name);
  });
}
