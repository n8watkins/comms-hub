// The icons: every icon an email can ask for has its PNG file, and the pages draw the same shapes.

import { describe, expect, it } from "vitest";
import { FIELD_ICON, ICON_COLORS, ICON_SHAPES, NUMBER_ACTION_ICON, svgIcon } from "../src/icons";
import { ICON_FILES } from "../src/iconfiles";
import { iconBytes } from "../src/lines";

describe("icons", () => {
  it("has a file for every icon the emails use, in the color they use it", () => {
    const needed = [
      ...Object.values(FIELD_ICON).map((n) => `icon-${n}-gray.png`),
      "icon-verified-gray.png",
      "icon-contact-gray.png",
      ...Object.entries(NUMBER_ACTION_ICON).map(([kind, n]) => `icon-${n}-${kind === "block" ? "red" : "blue"}.png`),
      "icon-listen-blue.png",
      "icon-listen-white.png",
      "icon-transcript-blue.png",
      "icon-transcript-white.png",
    ];
    for (const file of needed) expect([file, iconBytes(file) !== null]).toEqual([file, true]);
    for (const file of Object.keys(ICON_FILES)) expect(file).toMatch(/^icon-[a-z]+-(blue|red|gray|white)\.png$/);
  });

  it("gives a field an icon only where it reads at a glance", () => {
    expect(FIELD_ICON.Callback).toBe("phone");
    expect(FIELD_ICON.Email).toBe("email");
    expect(FIELD_ICON.Type).toBeUndefined();
    expect(FIELD_ICON.Wants).toBeUndefined();
  });

  it("draws the page icons as decorative inline SVG in the text color", () => {
    const svg = svgIcon("block");
    expect(svg).toBe(`<svg class="ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${ICON_SHAPES.block}</svg>`);
    for (const shape of Object.values(ICON_SHAPES)) {
      expect(shape).toContain("currentColor");
      expect(shape).not.toMatch(/<script|on\w+=|href/i);
    }
  });

  it("keeps the email icon colors fixed, since Gmail's dark mode does not recolor images", () => {
    expect(ICON_COLORS).toEqual({ blue: "#2f7ae5", red: "#d23f31", white: "#ffffff", gray: "#7d8798" });
  });
});
