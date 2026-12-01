/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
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
      return `export default ${JSON.stringify(audio)};`;
    },
  };
}

export default defineConfig(({ mode }) => {
  const preview = mode === "preview";
  return {
    plugins: [react(), previewAudio(preview), ...(preview ? [previewHtml(), viteSingleFile({ removeViteModuleLoader: true })] : [])],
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
    },
  };
});
