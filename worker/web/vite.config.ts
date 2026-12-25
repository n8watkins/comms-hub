/// <reference types="vitest/config" />
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const themeInit = readFileSync(fileURLToPath(new URL("./public/theme-init.js", import.meta.url)), "utf8");

/**
 * The preview build is one HTML file with everything inline, for a page that may load nothing from
 * outside. Its theme script is inlined too, and links to files in public/ are dropped (they would not
 * exist next to a single file).
 */
function previewHtml(): Plugin {
  return {
    name: "hub-preview-html",
    transformIndexHtml(html) {
      return html
        .replace('<script src="/theme-init.js"></script>', `<script>${themeInit}</script>`)
        .replace(/\s*<link rel="(manifest|icon|apple-touch-icon)"[^>]*>/g, "");
    },
  };
}

/**
 * After the single file is written, it becomes the fragment the preview's host wraps (scripts/fragment.mjs):
 * no doctype, html, head, body, charset or viewport; the title "Comms Hub Preview" and the meta tags first.
 */
function previewFragment(): Plugin {
  return {
    name: "hub-preview-fragment",
    apply: "build",
    enforce: "post",
    async closeBundle() {
      const { toFragment } = await import("./scripts/fragment.mjs");
      const file = fileURLToPath(new URL("./dist-preview/index.html", import.meta.url));
      const html = readFileSync(file, "utf8");
      writeFileSync(file, toFragment(html, { title: "Comms Hub Preview", metas: ['<meta name="claude:viewport-fit-sides" content="cover">'] }));
    },
  };
}

/**
 * Adds the deployment's own line icons (brand/local/line-icons, gitignored; see brand/README.md) to the build as
 * /brand/<set>-tile-<size>.png, where the Worker reads them (../src/lines.ts). Without the folder nothing is added.
 */
function localLineIcons(): Plugin {
  const folder = fileURLToPath(new URL("../../brand/local/line-icons/", import.meta.url));
  return {
    name: "hub-local-line-icons",
    apply: "build",
    generateBundle() {
      const files = existsSync(folder) ? readdirSync(folder).filter((f) => /^[a-z0-9][a-z0-9-]*-tile-(24|48|72)\.png$/.test(f)) : [];
      for (const file of files) this.emitFile({ type: "asset", fileName: `brand/${file}`, source: readFileSync(`${folder}${file}`) });
      console.log(files.length > 0 ? `Line icons from brand/local: ${files.join(", ")}` : "Line icons: only the generic tile (no brand/local/line-icons).");
    },
  };
}

/**
 * `virtual:preview-audio`: the fake voicemail audio as data URLs, made from the dataset exactly as the
 * local end-to-end Worker's recordings are (scripts/seed.mjs). Empty outside the preview build.
 */
function previewAudio(preview: boolean): Plugin {
  const id = "virtual:preview-audio";
  return {
    name: "hub-preview-audio",
    resolveId: (source) => (source === id ? `\0${id}` : null),
    async load(resolved) {
      if (resolved !== `\0${id}`) return null;
      if (!preview) return "export default {};";
      const { CALLS } = (await import("./scripts/dataset.mjs")) as { CALLS: Array<{ id: string; recordingSecs?: number }> };
      const { fakeVoiceWav } = (await import("./scripts/wav.mjs")) as { fakeVoiceWav: (s: number, seed: number) => Buffer };
      const audio: Record<string, string> = {};
      CALLS.forEach((c, i) => {
        if (c.recordingSecs) audio[c.id] = `data:audio/wav;base64,${fakeVoiceWav(c.recordingSecs, i + 1).toString("base64")}`;
      });
      // The calls the preview adds to the recording (src/preview/extras.ts).
      const { EXTRA_RECORDINGS } = (await import("./scripts/preview-extra-calls.mjs")) as { EXTRA_RECORDINGS: Array<{ id: string; recordingSecs: number }> };
      EXTRA_RECORDINGS.forEach((c, i) => {
        audio[c.id] = `data:audio/wav;base64,${fakeVoiceWav(c.recordingSecs, CALLS.length + i + 1).toString("base64")}`;
      });
      return `export default ${JSON.stringify(audio)};`;
    },
  };
}

export default defineConfig(({ mode }) => {
  const preview = mode === "preview";
  return {
    plugins: [react(), previewAudio(preview), ...(preview ? [previewHtml(), viteSingleFile({ removeViteModuleLoader: true }), previewFragment()] : [localLineIcons()])],
    define: { __PREVIEW__: JSON.stringify(preview) },
    // The preview file has no public/ next to it; its icons are not needed.
    publicDir: preview ? false : "public",
    build: {
      outDir: preview ? "dist-preview" : "dist",
      emptyOutDir: true,
      target: "es2022",
      sourcemap: !preview,
      assetsInlineLimit: preview ? 100_000_000 : 4096,
      chunkSizeWarningLimit: 600,
    },
    server: { port: 8861, strictPort: true },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
      css: false,
      // One wait for a screen may take up to ten seconds on a busy computer (src/test/setup.ts), and a test makes
      // several, so the default of five seconds for a whole test is too short.
      testTimeout: 30_000,
    },
  };
});
