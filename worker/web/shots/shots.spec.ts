// Every screen and state of the Hub, from the preview build, for review. Each test saves one picture
// per size and theme into HUB_SHOTS_DIR; the file name says the state, the size and the theme.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { test, type Page } from "@playwright/test";

const file = pathToFileURL(resolve(import.meta.dirname, "../dist-preview/index.html")).href;
const out = process.env.HUB_SHOTS_DIR ?? resolve(import.meta.dirname, "../test-results/shots");

async function open(page: Page, route: string): Promise<void> {
  await page.goto(`${file}#${route}`);
  await page.waitForTimeout(700);
}

async function shot(page: Page, name: string, project: string): Promise<void> {
  await page.screenshot({ path: `${out}/${name}__${project}.png` });
}

interface State {
  name: string;
  route: string;
  act?: (page: Page) => Promise<void>;
}

const STATES: State[] = [
  { name: "01-calls", route: "/" },
  { name: "02-calls-loading", route: "/?demo=loading" },
  { name: "03-calls-filter-flagged", route: "/?filter=flagged" },
  { name: "04-calls-empty", route: "/?demo=empty" },
  { name: "05-calls-error", route: "/?demo=error" },
  { name: "06-call-assistant", route: "/call/demo-0001-recruiter" },
  { name: "07-call-flagged-block-first", route: "/call/demo-0003-sales" },
  { name: "08-call-voicemail", route: "/call/demo-0002-voicemail" },
  {
    name: "09-call-voicemail-playing",
    route: "/call/demo-0002-voicemail",
    act: async (p) => {
      await p.getByRole("button", { name: /^Play voicemail/ }).click();
      await p.waitForTimeout(1600);
    },
  },
  { name: "10-call-missed", route: "/call/demo-0004-missed" },
  { name: "11-call-blocked", route: "/call/demo-0005-blocked" },
  { name: "12-call-answered-by-you", route: "/call/demo-h001-answered" },
  {
    name: "13-call-blocked-toast",
    route: "/call/demo-0003-sales",
    act: async (p) => {
      await p.getByRole("button", { name: "Block this number" }).click();
      await p.waitForTimeout(600);
    },
  },
  { name: "14-voicemail", route: "/voicemail" },
  { name: "15-blocked", route: "/blocked" },
  {
    name: "16-blocked-invalid",
    route: "/blocked",
    act: async (p) => {
      await p.getByLabel("Number", { exact: true }).fill("555-01");
      await p.getByRole("button", { name: "Block number" }).click();
    },
  },
  { name: "17-keypad", route: "/keypad" },
  {
    name: "18-keypad-number",
    route: "/keypad",
    act: async (p) => {
      for (const d of "2135550142") await p.getByRole("button", { name: d === "0" ? "0, hold for plus" : d, exact: true }).click();
    },
  },
  { name: "19-keypad-calling-not-set-up", route: "/keypad?demo=nocalling" },
  {
    name: "20-incoming-call",
    route: "/",
    act: async (p) => {
      await p.evaluate(() => (window as unknown as { __hubDemo: { simulateIncoming: (n: string, m: string) => void } }).__hubDemo.simulateIncoming("+12135550142", "Priya Sample"));
      await p.waitForTimeout(300);
    },
  },
  {
    name: "21-in-call",
    route: "/call/demo-0001-recruiter",
    act: async (p) => {
      await p.evaluate(() => (window as unknown as { __hubDemo: { simulateIncoming: (n: string, m: string) => void } }).__hubDemo.simulateIncoming("+12135550142", "Priya Sample"));
      await p.getByRole("button", { name: "Answer" }).click();
      await p.waitForTimeout(2200);
    },
  },
  {
    name: "22-in-call-keypad",
    route: "/",
    act: async (p) => {
      await p.evaluate(() => (window as unknown as { __hubDemo: { simulateIncoming: (n: string, m: string) => void } }).__hubDemo.simulateIncoming("+12135550142", "Priya Sample"));
      await p.getByRole("button", { name: "Answer" }).click();
      await p.getByRole("button", { name: "Keypad", exact: true }).click();
      await p.getByRole("button", { name: "1", exact: true }).click();
      await p.waitForTimeout(300);
    },
  },
  {
    name: "23-outgoing-ringing",
    route: "/keypad?number=2135550199",
    act: async (p) => {
      await p.getByRole("button", { name: /^Call \(/ }).click();
      await p.waitForTimeout(1500);
    },
  },
  { name: "24-settings-line", route: "/?settings=line" },
  { name: "25-settings-calling", route: "/?settings=calling" },
  { name: "26-settings-devices", route: "/?settings=devices" },
  {
    name: "27-settings-device-token",
    route: "/?settings=devices",
    act: async (p) => {
      await p.getByLabel("Device name").fill("Pixel 9 Pro");
      await p.getByRole("button", { name: "Create token" }).click();
      await p.waitForTimeout(500);
    },
  },
  { name: "28-settings-display", route: "/?settings=display" },
  { name: "29-settings-account", route: "/?settings=account" },
  {
    name: "30-account-menu",
    route: "/",
    act: async (p) => {
      await p.locator(".avatar-btn:visible").first().click();
      await p.waitForTimeout(200);
    },
  },
  { name: "31-signed-out", route: "/?demo=signedout" },
  { name: "32-not-found", route: "/no/such/page" },
  {
    name: "33-offline",
    route: "/",
    act: async (p) => {
      await p.context().setOffline(true);
      await p.evaluate(() => window.dispatchEvent(new Event("offline")));
      await p.waitForTimeout(300);
    },
  },
];

for (const s of STATES) {
  test(s.name, async ({ page }, info) => {
    await open(page, s.route);
    if (s.act) await s.act(page);
    await shot(page, s.name, info.project.name);
  });
}
