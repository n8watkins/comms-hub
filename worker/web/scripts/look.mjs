// Quick look while designing: renders the preview build at a size and theme and saves a screenshot.
// node scripts/look.mjs <out.png> <hash route> [width] [height] [dark|light]

import { chromium } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [out, route = "#/", w = "390", h = "844", scheme = "light"] = process.argv.slice(2);
const browser = await chromium.launch({ headless: true, args: ["--mute-audio"] });
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) }, colorScheme: scheme === "dark" ? "dark" : "light", deviceScaleFactor: 2 });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${pathToFileURL(resolve("dist-preview/index.html")).href}${route}`);
await page.waitForTimeout(900);
await page.screenshot({ path: out, fullPage: process.env.FULL === "1" });
if (errors.length) console.log(errors.join("\n"));
await browser.close();
