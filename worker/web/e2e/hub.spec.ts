// The Hub end to end: the built app, the real Worker and its API, local D1 and R2 with the fictional
// dataset, and a stand-in for Cloudflare Access (signed tokens checked against a local key set).

import { expect, test } from "@playwright/test";
import { checkCallDetail, checkCallsList, checkRowsUncut, checkSinglePane } from "./layout";

test.describe("phone layout, measured", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 1024, "phone sizes only");

  test("every screen's title, content and rows share the gutter, and rows cut nothing", async ({ page }) => {
    await page.goto("/");
    await checkCallsList(page);
    await checkRowsUncut(page);
    await page.goto("/call/demo-0001-recruiter");
    await checkCallDetail(page);
    await page.goto("/voicemail");
    await checkSinglePane(page, ".vm-item");
    await page.goto("/blocked");
    await checkSinglePane(page, "form.card");
    await page.goto("/keypad");
    await checkSinglePane(page, ".single-pane > .notice");
  });
});

test("lists the calls from the server and opens one", async ({ page }) => {
  await page.goto("/");
  const first = page.getByRole("link", { name: /^Priya Sample, Hazel answered/ });
  await expect(first).toBeVisible();
  await expect(page.getByRole("link", { name: /^Tailspin Media, Hazel answered/ })).toContainText("Sales pitch");
  await first.click();
  await expect(page).toHaveURL(/\/call\/demo-0001-recruiter$/);
  const detail = page.getByRole("article");
  await expect(detail.getByRole("heading", { level: 1, name: "Priya Sample" })).toBeVisible();
  await expect(detail.getByText("Call Priya back before Thursday to book the screen.")).toBeVisible();
  await expect(detail.getByText(/Hi Hazel, this is Priya/)).toBeVisible();
});

test("plays a voicemail through the authenticated audio route", async ({ page }) => {
  await page.goto("/voicemail");
  const play = page.getByRole("button", { name: "Play voicemail from Dana Fictive" });
  await expect(play).toBeVisible();
  const audio = page.waitForResponse((r) => r.url().includes("/api/calls/demo-0002-voicemail/audio"));
  await play.click();
  const response = await audio;
  expect([200, 206]).toContain(response.status());
  expect(response.headers()["content-type"]).toBe("audio/wav");
  await expect(page.getByRole("button", { name: "Pause voicemail from Dana Fictive" })).toBeVisible();
});

test("blocks and unblocks a number, and the server's list follows", async ({ page, request }) => {
  await page.goto("/blocked");
  await page.getByRole("textbox", { name: "Number" }).fill("(555) 555-0177");
  await page.getByLabel("Note (optional)").fill("End-to-end test");
  await page.getByRole("button", { name: "Block number" }).click();
  const row = page.getByRole("listitem").filter({ hasText: "(555) 555-0177" });
  await expect(row).toContainText("End-to-end test");
  const listed = (await (await request.get("/api/blocked")).json()) as { blocked: Array<{ number: string; note: string | null }> };
  expect(listed.blocked.find((b) => b.number === "+15555550177")?.note).toBe("End-to-end test");

  // Unblocking is undone in place: the row stays and says what happened.
  await row.getByRole("button", { name: /^Unblock/ }).click();
  await expect(row).toContainText("Unblocked. Calls from it ring through again.");
  await expect(row.getByRole("button", { name: "Block again" })).toBeVisible();
  const after = (await (await request.get("/api/blocked")).json()) as { blocked: Array<{ number: string }> };
  expect(after.blocked.some((b) => b.number === "+15555550177")).toBe(false);
});

test("says calling is not set up yet when the server has no credential", async ({ page }) => {
  await page.goto("/keypad");
  await expect(page.getByText("Calling from the browser is not set up yet.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Call", exact: true })).toBeDisabled();
});

test("shows the line's status on the Settings page, also from an old settings link", async ({ page }) => {
  await page.goto("/?settings=line");
  await expect(page).toHaveURL(/\/\?settings=line$/);
  const section = page.getByRole("region", { name: "Line" });
  await expect(section.getByText(/^(Yes|None lately), the last .+ ago$|^None received yet$/)).toBeVisible();
  await expect(section.getByText(/of \$3\.00/)).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/settings/line");
  await expect(page.getByRole("region", { name: "Line" }).getByText(/of \$3\.00/)).toBeVisible();
});

test("on a Worker without the planned endpoints, contacts, holds and new marks stay out of the way", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: /^Priya Sample, Hazel answered/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /^Meetings/ })).toHaveCount(0);
  await expect(page.locator(".unseen-dot")).toHaveCount(0);
  // No carrier verification sent by this Worker: no verification words, rather than a wrong "No verification sent".
  await page.goto("/call/demo-0001-recruiter");
  await expect(page.locator("#call-title")).toBeVisible();
  await expect(page.locator(".verify")).toHaveCount(0);
  await page.goto("/meetings");
  await expect(page.getByText("This server does not report meetings yet.", { exact: false })).toBeVisible();
  await page.goto("/settings/google");
  await expect(page.getByText("This server does not report its Google connection yet.", { exact: false })).toBeVisible();
  // No voicemail list on this Worker: the screen is the block list alone.
  await page.goto("/blocked?list=voicemail");
  await expect(page.getByRole("heading", { name: "Blocked numbers", level: 1 })).toBeAttached();
  await expect(page.getByRole("heading", { name: /^\d+ numbers?$/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Voicemail only" })).toHaveCount(0);
});

test("switching screens shows each screen at once from what is kept", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".call-row").first()).toBeVisible();
  await page.waitForTimeout(1200);
  // The tab bar on a phone, the rail on a desktop.
  const tabs = page.getByRole("navigation", { name: "Main" }).filter({ visible: true });
  for (const [tab, ready] of [
    [/^Voicemail/, ".vm-item"],
    [/^Screening$/, ".rows li"],
    [/^Calls$/, ".call-row"],
  ] as const) {
    await tabs.getByRole("link", { name: tab }).click();
    const shown = await page.evaluate((sel) => new Promise<boolean>((r) => requestAnimationFrame(() => r(document.querySelector(sel) !== null && document.querySelector(".skeleton-row") === null))), ready);
    expect(shown, `${String(tab)} shows ${ready} at once`).toBe(true);
  }
});

test("without a sign-in, no data is shown and the API answers 401", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: {} });
  const page = await context.newPage();
  const api = await page.request.get("/api/calls");
  expect(api.status()).toBe(401);
  expect(api.headers()["cache-control"]).toBe("no-store");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to your line" })).toBeVisible();
  await expect(page.getByText("Priya")).toHaveCount(0);
  await context.close();
});

test("refuses a write that does not come from the Hub's own pages", async ({ request }) => {
  const res = await request.post("/api/blocked", { data: { number: "+15555550178" }, headers: { origin: "https://elsewhere.example.test", "sec-fetch-site": "cross-site" } });
  expect(res.status()).toBe(403);
});

test("answers an unknown address with the app's not-found screen and a real 404", async ({ page }) => {
  const response = await page.goto("/no/such/place");
  expect(response?.status()).toBe(404);
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'self'");
  await expect(page.getByText("There is nothing at this address")).toBeVisible();
});

test("keeps the Worker's own routes", async ({ request }) => {
  expect(await (await request.get("/health")).text()).toBe("ok");
  expect((await request.post("/telnyx/events", { data: {} })).status()).toBe(401);
});
