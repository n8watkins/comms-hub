// Every text color reaches 4.5:1 (WCAG AA) on every surface it is used on, in both themes.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(start, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)) out[m[1] ?? ""] = m[2] ?? "";
  return out;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

const themes = { light: block(":root"), dark: block(':root[data-theme="dark"]') };

/** [text token, background token] pairs as the styles use them. */
const PAIRS: Array<[string, string]> = [
  ...["ink", "ink-2", "ink-3"].flatMap((t) => ["bg", "surface", "card"].map((s): [string, string] => [t, s])),
  ...["assistant", "human", "voicemail", "missed", "blocked"].flatMap((k): Array<[string, string]> => [
    [k, "bg"],
    [k, "surface"],
    [k, "card"],
    [k, `${k}-soft`],
  ]),
  ["care", "care-soft"],
  ["accent", "accent-soft"],
  ["accent", "card"],
  ["accent-ink", "accent"],
  ["call-bar-ink", "call-bar"],
  ["ink", "accent-soft"],
  ["ink", "care-soft"],
  ["ink", "voicemail-soft"],
  ["ink", "blocked-soft"],
  ["ink", "assistant-soft"],
];

describe.each(Object.entries(themes))("%s theme", (_, tokens) => {
  it("defines the tokens", () => {
    expect(Object.keys(tokens).length).toBeGreaterThan(25);
  });
  it.each(PAIRS)("%s on %s reaches 4.5:1", (text, bg) => {
    const a = tokens[text];
    const b = tokens[bg];
    expect(a, text).toBeDefined();
    expect(b, bg).toBeDefined();
    expect(contrast(a ?? "", b ?? "")).toBeGreaterThanOrEqual(4.5);
  });
});
