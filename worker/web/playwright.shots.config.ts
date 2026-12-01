// Screenshots of every screen and state, from the single-file preview build (dist-preview/index.html),
// at 390x844, 360x640, a phone held sideways (844x390) and 1440x900, light and dark. Output folder:
// HUB_SHOTS_DIR. npm run build:preview && HUB_SHOTS_DIR=<folder> npm run shots

import { defineConfig } from "@playwright/test";

const sizes = [
  { name: "390x844", width: 390, height: 844, mobile: true },
  { name: "360x640", width: 360, height: 640, mobile: true },
  { name: "844x390", width: 844, height: 390, mobile: true },
  { name: "1440x900", width: 1440, height: 900, mobile: false },
];

export default defineConfig({
  testDir: "shots",
  workers: 2,
  reporter: [["list"]],
  timeout: 60_000,
  use: { headless: true, launchOptions: { args: ["--mute-audio"] }, deviceScaleFactor: 2 },
  projects: sizes.flatMap((s) =>
    (["light", "dark"] as const).map((scheme) => ({
      name: `${s.name}-${scheme}`,
      use: { viewport: { width: s.width, height: s.height }, colorScheme: scheme, isMobile: s.mobile, hasTouch: s.mobile },
    })),
  ),
});
