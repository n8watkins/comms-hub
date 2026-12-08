// The icons: every icon an email can ask for has its PNG file, and the pages draw the same shapes.

import { describe, expect, it } from "vitest";
import { FIELD_ICON, ICON_COLORS, ICON_SHAPES, NUMBER_ACTION_ICON, svgIcon, verdictIcon } from "../src/icons";
import { ICON_FILES } from "../src/iconfiles";
import { iconBytes } from "../src/lines";

describe("icons", () => {
  it("has a file for every icon the emails use, in the color they use it", () => {
    const needed = [
      ...Object.values(FIELD_ICON).map((n) => `icon-${n}-gray.png`),
      "icon-verified-gray.png",
      "icon-shield-gray.png",
      "icon-unverified-gray.png",
      "icon-contact-gray.png",
      "icon-contactadd-blue.png",
      "icon-email-blue.png",
      ...Object.entries(NUMBER_ACTION_ICON).map(([kind, n]) => `icon-${n}-${kind === "block" ? "red" : "blue"}.png`),
      "icon-listen-blue.png",
      "icon-listen-white.png",
      "icon-transcript-blue.png",
      "icon-transcript-white.png",
      // The voicemail email's "What they said" title.
      "icon-transcript-gray.png",
    ];
    for (const file of needed) expect([file, iconBytes(file) !== null]).toEqual([file, true]);
    for (const file of Object.keys(ICON_FILES)) expect(file).toMatch(/^icon-[a-z]+-(blue|red|gray|white)\.png$/);
  });

  it("shows a check on the shield only when the carrier fully verified the number", () => {
    expect(verdictIcon("Number verified by carrier")).toBe("verified");
    expect(verdictIcon("Partly verified")).toBe("shield");
    expect(verdictIcon("Not verified")).toBe("unverified");
    expect(verdictIcon("No verification sent")).toBe("unverified");
    expect(new Set([ICON_SHAPES.verified, ICON_SHAPES.shield, ICON_SHAPES.unverified]).size).toBe(3);
  });

  it("gives a field an icon only where it reads at a glance", () => {
    // The number they called from is a plain handset; a callback number is a handset with an arrow.
    expect(FIELD_ICON.Callback).toBe("callback");
    expect(FIELD_ICON["Called from"]).toBe("phone");
    expect(FIELD_ICON.Phone).toBe("phone");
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
