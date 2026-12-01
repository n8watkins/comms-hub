import { describe, expect, it } from "vitest";
import { composeLimitEmail, limitConfigValid, periodsAt, readLimitConfig } from "../src/limits";

describe("periodsAt (America/Los_Angeles)", () => {
  it("starts the day and month at local midnight, in winter time", () => {
    // 2026-12-01 07:59 UTC is still 23:59 on 30 November in Los Angeles (UTC-8).
    expect(periodsAt(new Date("2026-12-01T07:59:00Z"))).toEqual({
      dayKey: "2026-11-30",
      monthKey: "2026-11",
      dayStartIso: "2026-11-30T08:00:00.000Z",
      // 1 November 2026 midnight is still daylight time (UTC-7); the clocks change at 2 am that day.
      monthStartIso: "2026-11-01T07:00:00.000Z",
    });
  });

  it("rolls over at 08:00 UTC in winter", () => {
    expect(periodsAt(new Date("2026-12-01T08:00:00Z"))).toEqual({
      dayKey: "2026-12-01",
      monthKey: "2026-12",
      dayStartIso: "2026-12-01T08:00:00.000Z",
      monthStartIso: "2026-12-01T08:00:00.000Z",
    });
  });

  it("uses daylight time in summer", () => {
    expect(periodsAt(new Date("2026-07-15T12:00:00Z"))).toMatchObject({
      dayKey: "2026-07-15",
      dayStartIso: "2026-07-15T07:00:00.000Z",
      monthStartIso: "2026-07-01T07:00:00.000Z",
    });
  });

  it("handles the day the clocks change", () => {
    // Clocks go back on 2026-11-01: that Los Angeles day is 25 hours long and the next one starts at 08:00 UTC.
    expect(periodsAt(new Date("2026-11-01T20:00:00Z")).dayStartIso).toBe("2026-11-01T07:00:00.000Z");
    expect(periodsAt(new Date("2026-11-02T08:30:00Z")).dayStartIso).toBe("2026-11-02T08:00:00.000Z");
  });
});

describe("limit configuration", () => {
  const good = { ASSISTANT_CENTS_PER_MINUTE: "5.7", DAILY_LIMIT_CENTS: "300", MONTHLY_LIMIT_CENTS: "2500" };

  it("reads the variables", () => {
    expect(readLimitConfig(good)).toEqual({ centsPerMinute: 5.7, dailyCents: 300, monthlyCents: 2500 });
    expect(limitConfigValid(good)).toBe(true);
  });

  it("uses the defaults for missing, negative or non-numeric values", () => {
    const bad = { ASSISTANT_CENTS_PER_MINUTE: "", DAILY_LIMIT_CENTS: "-1", MONTHLY_LIMIT_CENTS: "abc" };
    expect(readLimitConfig(bad)).toEqual({ centsPerMinute: 5.7, dailyCents: 300, monthlyCents: 2500 });
    expect(limitConfigValid(bad)).toBe(false);
  });
});

describe("composeLimitEmail", () => {
  it("names the limit, the estimate, the call count and what happens next", () => {
    const mail = composeLimitEmail("monthly", { key: "2026-12", calls: 41, minutes: 440, cents: 2508, limitCents: 2500, over: true });
    expect(mail.subject).toBe("Comms Hub: monthly spending limit reached");
    expect(mail.text).toContain("$25.08");
    expect(mail.text).toContain("limit $25.00");
    expect(mail.text).toContain("41 assistant calls");
    expect(mail.text).toContain("voicemail");
  });
});
