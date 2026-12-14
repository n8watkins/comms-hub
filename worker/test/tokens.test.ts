import { describe, expect, it } from "vitest";
import { BUILTIN_DEFAULT_LINE, NEW_LINE_CHIP } from "../src/lines";
import { DARK, LIGHT, type Palette } from "../src/tokens";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Every text color on every surface it is used on, in the emails and on the call page. */
function pairs(p: Palette): Array<[string, string, string]> {
  return [
    ["ink on card", p.ink, p.card],
    ["ink2 on card", p.ink2, p.card],
    ["ink on soft", p.ink, p.soft],
    ["ink2 on soft", p.ink2, p.soft],
    ["ink2 on page", p.ink2, p.page],
    ["ok on soft", p.ok, p.soft],
    ["action on card", p.action, p.card],
    ["on-action on action", p.onAction, p.action],
    ["on-danger on danger", p.onDanger, p.danger],
    ["danger on card", p.danger, p.card],
    ["danger on page", p.danger, p.page],
    ["danger-ink on danger-soft", p.dangerInk, p.dangerSoft],
    ["ink on danger-soft", p.ink, p.dangerSoft],
    ["ink2 on danger-soft", p.ink2, p.dangerSoft],
    ["ink2 on warn-soft", p.ink2, p.warnSoft],
    ["on-care on care", p.onCare, p.care],
    ["care-ink on care-soft", p.careInk, p.careSoft],
    ["ink on care-soft", p.ink, p.careSoft],
    ["warn-ink on warn-soft", p.warnInk, p.warnSoft],
  ];
}

describe("design tokens", () => {
  for (const [name, palette] of [["light", LIGHT], ["dark", DARK]] as const) {
    it(`meet WCAG AA for text in ${name} mode`, () => {
      for (const [label, fg, bg] of pairs(palette)) {
        expect({ label, ratio: Math.round(contrast(fg, bg) * 100) / 100 }).toMatchObject({ label });
        expect(contrast(fg, bg), `${name}: ${label}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it("give every line chip readable text", () => {
    const chips = [
      { name: BUILTIN_DEFAULT_LINE.name, fg: BUILTIN_DEFAULT_LINE.chipFg, bg: BUILTIN_DEFAULT_LINE.chipBg },
      { name: "a new line", fg: NEW_LINE_CHIP.fg, bg: NEW_LINE_CHIP.bg },
    ];
    for (const chip of chips) expect(contrast(chip.fg, chip.bg), chip.name).toBeGreaterThanOrEqual(4.5);
  });
});
