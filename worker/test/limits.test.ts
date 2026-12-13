import { describe, expect, it } from "vitest";
import receptionist from "../../assistant/receptionist.json";
import { ASSISTANT_MAX_SECS, composeLimitEmail, limitConfigValid, periodsAt, readLimitConfig } from "../src/limits";

describe("limit email HTML", () => {
  it("uses the same kit: an all-lines chip, the reached limit as the outcome, amounts as the quiet line", () => {
    const mail = composeLimitEmail("daily", { key: "2026-12-01", calls: 3, minutes: 53, cents: 302.1, limitCents: 300, over: true }, new Date("2026-12-01T22:14:00Z"));
    expect(mail.html).toContain(">All lines</td>");
    expect(mail.html).toContain('>Tue, Dec 1,</span> <span style="white-space:nowrap">2:14 PM PST<');
    expect(mail.html).toContain("Daily spending limit&nbsp;reached");
    expect(mail.html).toContain('<span style="white-space:nowrap">$3.02 of $3.00 today</span> &middot; <span style="white-space:nowrap">3 calls</span>');
    // Plain words and dollars first; the setting's name only as the way to change it, with its unit.
    expect(mail.html).toContain("The daily limit is $3.00. To raise or lower it, set DAILY_LIMIT_CENTS on the Worker (in cents, so $3.00 is 300) and deploy again.");
    expect(mail.html).not.toContain("Edit DAILY_LIMIT_CENTS");
    expect(mail.text).toContain("To change the limit: The daily limit is $3.00.");
    expect(mail.html).not.toMatch(/<img|<a /);
    expect(mail.text).toContain("Estimated spending today: $3.02 (limit $3.00), across 3 assistant calls.");
  });
});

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
  const good = { ASSISTANT_CENTS_PER_MINUTE: "5.7", DAILY_LIMIT_CENTS: "300", MONTHLY_LIMIT_CENTS: "2500", MAX_OPEN_ASSISTANT_CALLS: "3" };

  it("reads the variables", () => {
    expect(readLimitConfig(good)).toEqual({ centsPerMinute: 5.7, dailyCents: 300, monthlyCents: 2500, maxOpenCalls: 3 });
    expect(limitConfigValid(good)).toBe(true);
    expect(readLimitConfig({ ...good, MAX_OPEN_ASSISTANT_CALLS: "0" }).maxOpenCalls).toBe(0);
  });

  it("uses the defaults for missing, negative or non-numeric values", () => {
    const bad = { ASSISTANT_CENTS_PER_MINUTE: "", DAILY_LIMIT_CENTS: "-1", MONTHLY_LIMIT_CENTS: "abc", MAX_OPEN_ASSISTANT_CALLS: "2.5" };
    expect(readLimitConfig(bad)).toEqual({ centsPerMinute: 5.7, dailyCents: 300, monthlyCents: 2500, maxOpenCalls: 3 });
    expect(limitConfigValid(bad)).toBe(false);
    expect(limitConfigValid({ ...good, MAX_OPEN_ASSISTANT_CALLS: "1.5" })).toBe(false);
    expect(limitConfigValid({ ...good, MAX_OPEN_ASSISTANT_CALLS: undefined })).toBe(false);
    expect(readLimitConfig({ ...good, MAX_OPEN_ASSISTANT_CALLS: undefined }).maxOpenCalls).toBe(3);
  });

  it("counts an open call at the assistant's own time limit, from assistant/receptionist.json", () => {
    expect(ASSISTANT_MAX_SECS).toBe(receptionist.telephony_settings.time_limit_secs);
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
