// The single-file preview (dist-preview/index.html, built by `npm run e2e` first), wrapped in a page
// the way its host wraps it. Checks what only the preview has (plain hash routes, the fragment shape,
// preview wording) and layout that needs simulated calling (the in-call bar on a phone held sideways).

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { checkCallDetail, checkCallsList, checkPulseClear, checkRowsUncut, checkSettings, checkSinglePane } from "./layout";

const dir = resolve(import.meta.dirname, "../dist-preview");
const harness = resolve(dir, "harness-e2e.html");

test.beforeAll(() => {
  const fragment = readFileSync(resolve(dir, "index.html"), "utf8");
  writeFileSync(
    harness,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>${fragment}</body></html>`,
  );
});

async function open(page: Page, hash = "calls", start: Record<string, string> = {}, setup?: () => void): Promise<void> {
  await page.addInitScript((s) => {
    (window as unknown as { __HUB_START: unknown }).__HUB_START = s;
  }, start);
  if (setup) await page.addInitScript(setup);
  await page.goto(`${pathToFileURL(harness).href}#${hash}`);
}

async function dial(page: Page, digits: string): Promise<void> {
  for (const d of digits) await page.getByRole("button", { name: d === "0" ? "0, hold for plus" : d, exact: true }).click();
}

/** True when the element's whole box is inside the viewport and it is the topmost thing at its center. */
async function reachable(page: Page, locator: ReturnType<Page["locator"]>): Promise<boolean> {
  const box = await locator.boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) return false;
  const inside = box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width + 0.5 && box.y + box.height <= vp.height + 0.5;
  const onTop = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });
  return inside && onTop;
}

test.describe("preview build on a desktop", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1024, "desktop only");

  test("the rail and the panes reach the screen edges; the gutter is inside them", async ({ page }) => {
    await open(page, "call-demo-0001-recruiter");
    await expect(page.locator("#call-title")).toBeVisible();
    const vp = page.viewportSize() ?? { width: 0, height: 0 };
    const rail = await page.locator(".rail").boundingBox();
    const detail = await page.locator(".pane-detail").boundingBox();
    expect(rail?.x).toBe(0);
    expect(Math.round((rail?.y ?? 0) + (rail?.height ?? 0))).toBe(vp.height);
    expect(Math.round((detail?.x ?? 0) + (detail?.width ?? 0))).toBe(vp.width);
    const railColor = await page.locator(".rail").evaluate((el) => getComputedStyle(el).backgroundColor);
    const atEdge = await page.evaluate(() => {
      const el = document.elementFromPoint(1, 300);
      return el?.closest(".rail") !== null;
    });
    expect(atEdge, `the rail (${railColor}) is under the first pixel column`).toBe(true);
  });
});

test.describe("preview build", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) >= 1024, "phone layouts only");

  test("is a fragment for its host: no document wrapper, title and meta first", () => {
    const html = readFileSync(resolve(dir, "index.html"), "utf8");
    expect(html.startsWith("<title>Comms Hub Preview</title>\n<meta")).toBe(true);
    expect(html).toContain('<meta name="claude:viewport-fit-sides" content="cover">');
    expect(html).not.toMatch(/<!doctype|<html[\s>]|<head[\s>]|<body[\s>]|<meta charset|name="viewport"/i);
    expect(html).not.toMatch(/(src|href)="https?:/);
  });

  test("routes on plain hash names, Settings included, and never on a name the host keeps", async ({ page }) => {
    await open(page, "calls");
    const tabs = page.getByRole("navigation", { name: "Main" }).last();
    await expect(page.getByRole("link", { name: /^Priya Sample, new, Hazel answered/ })).toBeVisible();
    await tabs.getByRole("link", { name: /^Voicemail/ }).click();
    await expect(page).toHaveURL(/#voicemail$/);
    await tabs.getByRole("link", { name: "Calls" }).click();
    await page.getByRole("link", { name: /^Priya Sample, new, Hazel answered/ }).click();
    await expect(page).toHaveURL(/#call-demo-0001-recruiter$/);
    expect(new URL(page.url()).hash).toMatch(/^#[A-Za-z0-9-]+$/);
    await tabs.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/#hub-settings$/);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("link", { name: /Contacts and calendar/ }).click();
    await expect(page).toHaveURL(/#hub-settings-google$/);
    await expect(page.getByRole("region", { name: "Contacts and calendar" }).getByText("Connected", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page).toHaveURL(/#hub-settings$/);
    // The host may set the hash from its own address bar.
    await page.evaluate(() => {
      window.location.hash = "blocked";
    });
    await expect(page.getByRole("heading", { name: "3 numbers" })).toBeVisible();
  });

  test("every screen's title, content and rows share the gutter, and rows cut nothing", async ({ page }) => {
    const go = async (hash: string) => {
      await page.evaluate((h) => {
        window.location.hash = h;
      }, hash);
    };
    await open(page, "calls");
    await checkCallsList(page);
    await checkRowsUncut(page);
    await go("call-demo-0001-recruiter");
    await checkCallDetail(page);
    await go("voicemail");
    await checkSinglePane(page, ".vm-item");
    await go("blocked");
    await checkSinglePane(page, "form.card");
    await go("keypad");
    await checkSinglePane(page, ".single-pane > .notice");
    await go("hub-settings");
    await checkSettings(page, "#hub-settings-line");
  });

  test("switching screens shows each screen at once, with no loading rows", async ({ page }) => {
    await open(page, "calls");
    const tabs = page.getByRole("navigation", { name: "Main" }).last();
    await expect(page.locator(".call-row").first()).toBeVisible();
    // Give the idle prefetch its moment, as a person reading the list would.
    await page.waitForTimeout(1200);
    for (const [tab, ready] of [
      [/^Voicemail/, ".vm-item"],
      [/^Screening$/, ".rows li"],
      [/^Settings$/, ".settings-nav a"],
      [/^Calls$/, ".call-row"],
    ] as const) {
      await tabs.getByRole("link", { name: tab }).click();
      // The very next frame already has the content: no skeleton in between.
      const shown = await page.evaluate((sel) => new Promise<boolean>((r) => requestAnimationFrame(() => r(document.querySelector(sel) !== null && document.querySelector(".skeleton-row, .sk") === null))), ready);
      expect(shown, `${String(tab)} shows ${ready} at once`).toBe(true);
    }
    // Every call in the list, and every Settings section, opens with nothing left to load.
    await page.waitForTimeout(2600);
    const ids = await page.locator(".call-row").evaluateAll((rows) => rows.map((r) => (r.getAttribute("href") ?? "").slice(1)));
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) {
      await page.evaluate((h) => (window.location.hash = h), id);
      const ready = await page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => r(document.querySelector(".detail .trace") !== null && document.querySelector(".sk") === null))));
      expect(ready, `${id} opens with its details`).toBe(true);
    }
    for (const section of ["line", "google", "calling", "devices", "data", "display", "account"]) {
      await page.evaluate((h) => (window.location.hash = h), `hub-settings-${section}`);
      const ready = await page.evaluate(() => new Promise<boolean>((r) => requestAnimationFrame(() => r(document.querySelector(".settings-panel section") !== null && document.querySelector(".sk") === null))));
      expect(ready, `Settings ${section} has nothing to load`).toBe(true);
    }
  });

  test("the five tabs have evenly spaced centers, whole labels, and nothing closer to an edge than the gutter", async ({ page }) => {
    for (const size of [page.viewportSize() ?? { width: 390, height: 844 }, { width: 360, height: 640 }, { width: 568, height: 320 }, { width: 667, height: 375 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(size);
      await open(page, "calls");
      await expect(page.locator(".tab").first()).toBeVisible();
      const tabs = await page.locator(".tab").evaluateAll((els) =>
        els.map((t) => {
          const r = t.getBoundingClientRect();
          // What shows of the tab: its icon and, when it is visible, its label.
          const parts = [...t.querySelectorAll<HTMLElement>(".tab-icon, .tab-label, .tab-count")]
            .filter((p) => p.getBoundingClientRect().width > 2)
            .map((p) => p.getBoundingClientRect());
          const label = t.querySelector<HTMLElement>(".tab-label");
          return {
            center: r.left + r.width / 2,
            left: Math.min(...parts.map((p) => p.left)),
            right: Math.max(...parts.map((p) => p.right)),
            cut: label !== null && label.getBoundingClientRect().width > 2 && label.scrollWidth > label.clientWidth + 1,
          };
        }),
      );
      const steps = tabs.slice(1).map((t, i) => t.center - (tabs[i]?.center ?? 0));
      expect(Math.max(...steps) - Math.min(...steps), `tab centers at ${size.width}: ${steps.map(Math.round).join(", ")}`).toBeLessThanOrEqual(1);
      expect(tabs[0]?.left ?? 0, `first tab from the left edge at ${size.width}`).toBeGreaterThanOrEqual(16);
      expect(size.width - (tabs[tabs.length - 1]?.right ?? size.width), `last tab from the right edge at ${size.width}`).toBeGreaterThanOrEqual(16);
      expect(tabs.some((t) => t.cut), `a label is cut at ${size.width}`).toBe(false);
    }
  });

  test("the incoming call's pulse ring keeps at least 8 px from its label", async ({ page }) => {
    await open(page, "calls");
    await expect(page.getByRole("link", { name: /^Priya Sample(, new)?, Hazel answered/ })).toBeVisible();
    await page.evaluate(() => (window as unknown as { __hubDemo: { simulateIncoming: (n: string, m: string) => void } }).__hubDemo.simulateIncoming("+12135550142", "Priya Sample"));
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await checkPulseClear(page);
  });

  test("opens straight onto a call from its hash name", async ({ page }) => {
    await open(page, "call-demo-0002-voicemail");
    await expect(page.getByRole("heading", { level: 1, name: "Dana Fictive" })).toBeVisible();
  });

  test("Sign out in the preview returns to Calls, and Account says it is a preview", async ({ page }) => {
    await open(page, "hub-settings-account");
    const section = page.getByRole("region", { name: "Account" });
    await expect(section.getByText(/this is a preview with made-up calls\. The real Hub signs in with Google through Cloudflare Access/)).toBeVisible();
    await section.getByRole("link", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/#calls$/);
  });

  test("marks the made-up device token as fake", async ({ page }) => {
    await open(page, "hub-settings-devices");
    await page.getByLabel("Device name").fill("Test phone");
    await page.getByRole("button", { name: "Create token" }).click();
    await expect(page.getByText("Preview: a made-up token. It works nowhere.")).toBeVisible();
    await expect(page.locator(".token-box code")).toHaveText(/^chd_PREVIEW_FAKE_/);
  });

  test("when the clipboard refuses, Copy number selects the number and says why", async ({ page }) => {
    await open(page, "call-demo-0001-recruiter", {}, () => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("blocked")) }, configurable: true });
    });
    await page.getByRole("button", { name: "Copy number" }).click();
    await expect(page.getByText("Copying is blocked here.", { exact: false })).toBeVisible();
    const input = page.getByLabel("Number", { exact: true });
    await expect(input).toHaveValue("(213) 555-0142");
    expect(await input.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0))).toBe("(213) 555-0142");
  });

  test("the keypad and its Call button fit above the tab bar", async ({ page }) => {
    await open(page, "keypad");
    await dial(page, "2135550199");
    const call = page.getByRole("button", { name: /^Call \(/ });
    const tabTop = (await page.locator(".tabbar").boundingBox())?.y ?? 0;
    const box = await call.boundingBox();
    expect(box && box.y + box.height <= tabTop).toBe(true);
    expect(await reachable(page, call)).toBe(true);
    expect(await reachable(page, page.getByRole("button", { name: "#", exact: true }))).toBe(true);
    // The number shows once: the display, not a second copy under it.
    await expect(page.getByText("(213) 555-0199")).toHaveCount(0);
    await expect(page.locator("#dial")).toHaveValue("(213) 555-0199");
  });

  test("held sideways with a notch, the in-call bar and Settings stay clear of both side insets", async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) <= (viewport?.height ?? 0), "sideways only");
    // A notched phone held sideways: 47 px insets on both sides (the browser has none, so the page's
    // env() values are written in).
    const fragment = readFileSync(resolve(dir, "index.html"), "utf8").replace(/env\(\s*safe-area-inset-(left|right)\s*(?:,\s*[^)]*)?\)/g, "47px");
    const notched = resolve(dir, "harness-notched.html");
    writeFileSync(notched, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body>${fragment}</body></html>`);
    await page.goto(`${pathToFileURL(notched).href}#keypad`);
    await dial(page, "2135550199");
    await page.getByRole("button", { name: /^Call \(/ }).click();
    const bar = page.getByRole("region", { name: "Current call" });
    await expect(bar).toBeVisible();
    const vp = page.viewportSize() ?? { width: 0, height: 0 };
    const box = await bar.boundingBox();
    expect(box?.x ?? 0).toBeGreaterThanOrEqual(47);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(vp.width - 47);
    await bar.getByRole("button", { name: "Hang up" }).click();
    await page.evaluate(() => (window.location.hash = "hub-settings-line"));
    for (const sel of [".settings-panel .group-body", ".settings-panel .section-title"]) {
      const b = await page.locator(sel).first().boundingBox();
      expect(b?.x ?? 0, `${sel} left`).toBeGreaterThanOrEqual(47);
      expect((b?.x ?? 0) + (b?.width ?? 0), `${sel} right`).toBeLessThanOrEqual(vp.width - 47);
    }
  });

  for (const small of [false, true]) {
    test(`in a call with the keypad open, every key, Hang up and the controls are whole on screen${small ? " (568 by 320)" : ""}`, async ({ page, viewport }) => {
      if (small) {
        test.skip((viewport?.width ?? 0) <= (viewport?.height ?? 0), "sideways only");
        await page.setViewportSize({ width: 568, height: 320 });
      }
      await open(page, "keypad");
      await dial(page, "2135550199");
      await page.getByRole("button", { name: /^Call \(/ }).click();
      const bar = page.getByRole("region", { name: "Current call" });
      await expect(bar).toContainText(/0:0\d/, { timeout: 6000 });
      await bar.getByRole("button", { name: "Keypad", exact: true }).click();
      const vp = page.viewportSize();
      const barBox = await bar.boundingBox();
      expect(barBox && vp && barBox.y >= 0 && barBox.y + barBox.height <= vp.height).toBe(true);
      for (const name of ["Hang up", "Mute", "Keypad"]) {
        expect(await reachable(page, bar.getByRole("button", { name, exact: true })), name).toBe(true);
      }
      // No key is cut by the panel's own edge, and the panel needs no scrolling.
      const panel = bar.locator(".callbar-panel");
      const p = await panel.boundingBox();
      expect(await panel.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      for (const key of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"]) {
        const k = await bar.getByRole("button", { name: key, exact: true }).boundingBox();
        expect(k && p && k.y >= p.y - 0.5 && k.y + k.height <= p.y + p.height + 0.5, `key ${key} whole`).toBe(true);
        expect(await reachable(page, bar.getByRole("button", { name: key, exact: true })), `key ${key} reachable`).toBe(true);
      }
      await bar.getByRole("button", { name: "Hang up" }).click();
      await expect(bar).toContainText("Call ended");
    });
  }
});
