// Every text color reaches 4.5:1 (WCAG AA) on every surface it is used on, in both themes; the palette
// stays at neutrals, one accent and one danger; and the dark set is the same in both places it is written.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");
const app = readFileSync(`${import.meta.dirname}/app.css`, "utf8");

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
const KINDS = ["kind-assistant", "kind-human", "kind-voicemail", "kind-missed", "kind-silent"];

/** [text token, background token] pairs as the styles use them. */
const PAIRS: Array<[string, string]> = [
  ...["ink", "ink-2", "ink-3"].flatMap((t) => ["bg", "surface", "card", "accent-soft"].map((s): [string, string] => [t, s])),
  ...["accent", "danger"].flatMap((t) => ["bg", "surface", "card"].map((s): [string, string] => [t, s])),
  ["accent", "accent-soft"],
  ["danger", "danger-soft"],
  ["ink", "danger-soft"],
  ["accent-ink", "accent"],
  ["call-bar-ink", "call-bar"],
];

describe.each(Object.entries(themes))("%s theme", (_, tokens) => {
  it("has exactly the neutral, accent, danger and kind-icon tokens", () => {
    expect(Object.keys(tokens).sort()).toEqual(
      [
        "bg",
        "surface",
        "card",
        "line",
        "line-strong",
        "ink",
        "ink-2",
        "ink-3",
        "accent",
        "accent-ink",
        "accent-soft",
        "focus",
        "danger",
        "danger-soft",
        "danger-fill",
        "call-bar",
        "call-bar-ink",
        "answer",
        ...KINDS,
      ].sort(),
    );
  });
  it("white on the green Answer reaches 4.5:1, and the button stands out from a card (3:1)", () => {
    expect(contrast("#ffffff", tokens.answer ?? "")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.answer ?? "", tokens.card ?? "")).toBeGreaterThanOrEqual(3);
  });
  // Kind icons are graphics (WCAG 1.4.11 asks 3:1); they are held to 4.5:1 anyway, on every background
  // a row can have: the page, the list pane, a card or tile, and a selected row.
  it.each(KINDS.flatMap((k) => ["bg", "surface", "card", "accent-soft"].map((s): [string, string] => [k, s])))("%s icon on %s reaches 4.5:1", (k, bg) => {
    expect(contrast(tokens[k] ?? "", tokens[bg] ?? "")).toBeGreaterThanOrEqual(4.5);
  });
  it("gives every kind its own color, apart from each other and from the danger and accent colors", () => {
    const colors = [...KINDS.map((k) => tokens[k]), tokens.danger, tokens.accent];
    expect(new Set(colors).size).toBe(colors.length);
  });
  it.each(PAIRS)("%s on %s reaches 4.5:1", (text, bg) => {
    const a = tokens[text];
    const b = tokens[bg];
    expect(a, text).toBeDefined();
    expect(b, bg).toBeDefined();
    expect(contrast(a ?? "", b ?? "")).toBeGreaterThanOrEqual(4.5);
  });
  it("white on the danger fill reaches 4.5:1", () => {
    expect(contrast("#ffffff", tokens["danger-fill"] ?? "")).toBeGreaterThanOrEqual(4.5);
  });
});

describe("the palette", () => {
  it("writes the dark set the same way in both places", () => {
    const media = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'), css.indexOf(':root[data-theme="dark"]'));
    const fromMedia: Record<string, string> = {};
    for (const m of media.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) fromMedia[m[1] ?? ""] = m[2] ?? "";
    const explicit = css.slice(css.indexOf(':root[data-theme="dark"]'));
    const fromExplicit: Record<string, string> = {};
    for (const m of explicit.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) fromExplicit[m[1] ?? ""] = m[2] ?? "";
    expect(fromMedia).toEqual(fromExplicit);
  });

  it("uses no color in app.css that is not a token (white on a danger fill aside)", () => {
    const literal = [...app.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)].map((m) => m[0].toLowerCase());
    const allowed = new Set(["#fff", "#000", "rgb(0 0 0 / 0.12)"]);
    expect(literal.filter((c) => !allowed.has(c))).toEqual([]);
  });
});
