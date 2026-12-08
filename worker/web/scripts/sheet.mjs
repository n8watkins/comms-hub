// Contact sheets for reviewing screenshots: node scripts/sheet.mjs <shots dir> <out dir>
// One sheet per size and theme, every state side by side, small enough to look at in one go.

import { chromium } from "@playwright/test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dir, out] = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.endsWith(".png"));
const projects = [...new Set(files.map((f) => f.split("__")[1]?.replace(".png", "")))];
const browser = await chromium.launch({ headless: true });
for (const project of projects) {
  const mine = files.filter((f) => f.endsWith(`__${project}.png`)).sort();
  const desktop = project.startsWith("1440");
  const width = desktop ? 480 : 260;
  const perRow = desktop ? 4 : 8;
  for (let i = 0; i < mine.length; i += perRow * (desktop ? 3 : 2)) {
    const chunk = mine.slice(i, i + perRow * (desktop ? 3 : 2));
    const html = `<body style="margin:0;background:#888;font:12px sans-serif;display:grid;grid-template-columns:repeat(${perRow},${width}px);gap:6px;padding:6px">${chunk
      .map((f) => `<figure style="margin:0"><img src="${pathToFileURL(join(dir, f)).href}" style="width:${width}px;display:block"><figcaption>${f.split("__")[0]}</figcaption></figure>`)
      .join("")}</body>`;
    const page = await browser.newPage({ viewport: { width: perRow * (width + 6) + 6, height: 400 } });
    // A page opened from a file may show other local files; one set from a string may not.
    const htmlFile = join(out, "sheet.html");
    writeFileSync(htmlFile, html);
    await page.goto(pathToFileURL(htmlFile).href);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `sheet-${project}-${i / perRow}.png`), fullPage: true });
    await page.close();
  }
}
await browser.close();
