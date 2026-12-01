// Measured layout checks shared by the real-app and the preview tests: every screen's title, content and
// list rows share one left and one right edge (the gutter), nothing in a call row is cut, the chip row
// bleeds to the screen edges, and the incoming-call pulse keeps clear of its label.

import { expect, type Page } from "@playwright/test";

/** The gutter at these sizes: max(16 px, safe-area inset), and the test browsers have no insets. */
export const GUTTER = 16;

/** Left and right of an element's text (not its box), or of its box when it has no text. */
async function edges(page: Page, selector: string): Promise<{ left: number; right: number }> {
  const el = page.locator(selector).first();
  await expect(el, selector).toBeVisible();
  return el.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    const box = node.getBoundingClientRect();
    const text = (node.textContent ?? "").trim() !== "" && rects.length > 0;
    return text ? { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) } : { left: box.left, right: box.right };
  });
}

async function boxOf(page: Page, selector: string): Promise<{ left: number; right: number }> {
  const el = page.locator(selector).first();
  await expect(el, selector).toBeVisible();
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return { left: r.left, right: r.right };
  });
}

function width(page: Page): number {
  return page.viewportSize()?.width ?? 0;
}

const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} vs ${b}`).toBeLessThanOrEqual(1);

/** Calls list: the title, the day label, the first row's content, and the chip row's edges. */
export async function checkCallsList(page: Page): Promise<void> {
  await expect(page.locator(".call-row").first()).toBeVisible();
  const right = width(page) - GUTTER;
  near((await edges(page, ".topbar .title")).left, GUTTER, "title left");
  near((await edges(page, ".day")).left, GUTTER, "day label left");
  near((await boxOf(page, ".call-row .kind-glyph")).left, GUTTER, "first row content left");
  near((await boxOf(page, ".call-row .row-meta")).right, right, "first row content right");
  near((await boxOf(page, ".topbar .line-chip")).right, right, "header right");
  // The search rests on the gutter. The chip row reaches the right screen edge and scrolls; under the
  // search it also reaches the left edge with its first chip on the gutter, and beside the search (a
  // phone held sideways) it starts after it.
  const search = await boxOf(page, ".pane-list .search");
  near(search.left, GUTTER, "search left");
  const chips = page.locator(".pane-list .chips");
  const box = await boxOf(page, ".pane-list .chips");
  near(box.right, width(page), "chip row right");
  const beside = box.left > search.right - 1;
  if (beside) {
    expect(box.left - search.right, "space between the search and the chips").toBeGreaterThanOrEqual(8);
  } else {
    near(search.right, right, "search right");
    near(box.left, 0, "chip row left");
    near((await boxOf(page, ".pane-list .chip")).left, GUTTER, "first chip left");
  }
  const scroll = await chips.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  if (scroll.sw > scroll.cw) {
    await chips.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    const last = await page.locator(".pane-list .chip").last().evaluate((el) => el.getBoundingClientRect().right);
    near(last, width(page) - GUTTER, "last chip right when scrolled to the end");
    await chips.evaluate((el) => el.scrollTo({ left: 0 }));
  }
}

/** A call: its heading, actions and cards on the gutter. */
export async function checkCallDetail(page: Page): Promise<void> {
  await expect(page.locator("#call-title")).toBeVisible();
  const right = width(page) - GUTTER;
  near((await edges(page, "#call-title")).left, GUTTER, "heading left");
  near((await boxOf(page, ".detail .actions .btn")).left, GUTTER, "first action left");
  near((await boxOf(page, ".detail .card")).left, GUTTER, "card left");
  near((await boxOf(page, ".detail .card")).right, right, "card right");
}

/** A single-column page (Voicemail, Blocked numbers, Keypad): title and first content block on the gutter. */
export async function checkSinglePane(page: Page, content: string): Promise<void> {
  const right = width(page) - GUTTER;
  near((await edges(page, ".topbar .title")).left, GUTTER, "title left");
  const box = await boxOf(page, content);
  near(box.left, GUTTER, `${content} left`);
  near(box.right, right, `${content} right`);
}

/**
 * Settings: the list of sections laid out like the call list (each row's icon and chevron on the
 * gutter, no card around it), and then a section's first group on the gutter.
 */
export async function checkSettings(page: Page, lineHref: string): Promise<void> {
  const right = width(page) - GUTTER;
  near((await edges(page, ".topbar .title")).left, GUTTER, "title left");
  near((await boxOf(page, ".settings-row .kind-glyph")).left, GUTTER, "first section icon left");
  near((await boxOf(page, ".settings-row .nav-chevron")).right, right, "first section chevron right");
  const card = await page.locator(".settings-nav").evaluate((el) => {
    const s = getComputedStyle(el.querySelector("ul") as HTMLElement);
    return `${s.borderTopWidth} ${s.backgroundColor}`;
  });
  expect(card.startsWith("0px"), `the sections list has no card around it (${card})`).toBe(true);
  await page.locator(`.settings-nav a[href="${lineHref}"]`).click();
  const group = await boxOf(page, ".settings-panel .group-body");
  near(group.left, GUTTER, "settings group left");
  near(group.right, right, "settings group right");
  near((await edges(page, ".settings-panel .section-title")).left, GUTTER, "section title left");
}

/** No call row cuts the caller's name, organization or number, and the number is complete. */
export async function checkRowsUncut(page: Page): Promise<void> {
  await expect(page.locator(".call-row").first()).toBeVisible();
  const report = await page.locator(".call-row").evaluateAll((rows) =>
    rows.map((row) => {
      const name = row.querySelector<HTMLElement>(".row-name strong");
      const org = row.querySelector<HTMLElement>(".row-sub .org");
      const tel = row.querySelector<HTMLElement>(".row-sub .tel");
      const main = (row.querySelector(".row-main") as HTMLElement).getBoundingClientRect();
      const cut = (el: HTMLElement | null) => (el ? el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > main.right + 1 : false);
      return { name: name?.textContent ?? "", nameCut: cut(name), org: org?.textContent ?? null, orgCut: cut(org), tel: tel?.textContent ?? null, telCut: cut(tel) };
    }),
  );
  for (const r of report) {
    expect(r.nameCut, `name cut: ${r.name}`).toBe(false);
    // Organizations wrap like names do; none is shortened.
    expect(r.orgCut, `organization cut: ${r.org}`).toBe(false);
    expect(r.telCut, `number cut: ${r.tel}`).toBe(false);
    if (r.tel !== null) expect(r.tel).toMatch(/^\(\d{3}\) \d{3}-\d{4}$/);
  }
  expect(report.some((r) => r.name === "Maximiliana Featherstonehaugh-Example")).toBe(true);
}

/** The pulse (its ring included) and the label never touch: at least 8 px between their boxes. */
export async function checkPulseClear(page: Page): Promise<void> {
  const pulse = await page.locator(".incoming .pulse").boundingBox();
  const text = await page.locator(".incoming .ring-text").evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  expect(pulse).not.toBeNull();
  if (!pulse) return;
  const gap = text.x - (pulse.x + pulse.width);
  expect(gap, "space between the ring and the label").toBeGreaterThanOrEqual(8);
}
