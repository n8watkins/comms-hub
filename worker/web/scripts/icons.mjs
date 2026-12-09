// Renders the app icons (public/icons/*.png) from the same drawing as public/favicon.svg.
// Run after changing the icon: node scripts/icons.mjs

import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const icon = (size, pad) => `<!doctype html><html><body style="margin:0;background:transparent">
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="${pad ? 0 : 16}" fill="#0e2233"/>
  <g transform="${pad ? "translate(9.6 9.6) scale(0.7)" : ""}">
    <path d="M10 33h9l5-12 8 24 6-17 4 5h12" fill="none" stroke="#4cc2b8" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
</svg></body></html>`;

mkdirSync("public/icons", { recursive: true });
const browser = await chromium.launch({ headless: true });
for (const [name, size, maskable] of [
  ["icon-192.png", 192, false],
  ["icon-512.png", 512, false],
  ["icon-maskable-512.png", 512, true],
  ["apple-touch-icon.png", 180, true],
]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(icon(size, maskable));
  await page.screenshot({ path: `public/icons/${name}`, omitBackground: !maskable });
  await page.close();
}
await browser.close();
