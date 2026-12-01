import { describe, expect, it } from "vitest";
import { assistantName, assistantNameCapitalized } from "../src/assistant";
import { formatPhone } from "../src/phone";

describe("formatPhone", () => {
  it("writes a US or Canadian +1 number the way a person does", () => {
    expect(formatPhone("+12135550142")).toBe("(213) 555-0142");
    expect(formatPhone(" +14165550100 ")).toBe("(416) 555-0100");
  });

  it("leaves everything else unchanged", () => {
    for (const value of ["+442071838750", "+4915123456789", "+1213555014", "+121355501422", "+10135550142", "5555550142", "call me", "(213) 555-0142", ""]) {
      expect(formatPhone(value)).toBe(value);
    }
  });

  it("reads nothing as empty", () => {
    expect(formatPhone(null)).toBe("");
    expect(formatPhone(undefined)).toBe("");
  });
});

describe("assistantName", () => {
  it("uses the configured name", () => {
    expect(assistantName("Hazel")).toBe("Hazel");
    expect(assistantName("  Nova   Two ")).toBe("Nova Two");
  });

  it("falls back to the assistant when missing or empty", () => {
    for (const value of [undefined, null, "", "   "]) expect(assistantName(value)).toBe("the assistant");
    expect(assistantNameCapitalized("")).toBe("The assistant");
    expect(assistantNameCapitalized("hazel")).toBe("Hazel");
  });
});
