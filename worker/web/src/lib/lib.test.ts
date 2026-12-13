import { describe, expect, it } from "vitest";
import { dialable, durationWords, formatDuration, formatPhone, formatTyping, ago, dayHeading, dollars, dollarsPerMinute, meetingTime, untilWords } from "./format";
import { hashNameFor, hrefFor, parseHashName, parseRoute } from "./router";
import { callerSubParts, callerSubtitle, callerTitle, kindLabel, tidyName, whyWords } from "./words";

describe("round 4 words", () => {
  it("writes a meeting's time with 'to' and no dash", () => {
    const t = meetingTime("2026-12-03T22:00:00Z", "2026-12-03T22:30:00Z", "America/Los_Angeles");
    expect(t).toBe("Thu, Dec 3, 2:00 to 2:30 PM");
    expect(meetingTime("2026-12-03T22:00:00Z", null, "America/Los_Angeles")).toBe("Thu, Dec 3, 2:00 PM");
  });

  it("says how long until a time", () => {
    const now = new Date("2026-12-01T10:00:00Z");
    expect(untilWords("2026-12-01T10:20:00Z", now)).toBe("in 20 min");
    expect(untilWords("2026-12-02T06:00:00Z", now)).toBe("in 20 h");
    expect(untilWords("2026-12-01T09:00:00Z", now)).toBe("now");
  });

  it("shows money as dollars", () => {
    expect(dollars(17)).toBe("$0.17");
    expect(dollarsPerMinute(5.7)).toBe("$0.057");
    expect(dollarsPerMinute(6)).toBe("$0.06");
  });

  it("names a caller from the contacts first", () => {
    const call = { name: "S TESTWELL", organization: null, from: "+14155550166", contact: { name: "Sam Testwell", organization: "Testwell Labs", personal: false } };
    expect(callerTitle(call)).toBe("Sam Testwell");
    expect(callerSubParts(call)).toEqual({ org: "Testwell Labs", tel: "(415) 555-0166" });
    expect(callerTitle({ ...call, contact: null })).toBe("S Testwell");
  });
});

describe("format", () => {
  it("formats US numbers and leaves others alone", () => {
    expect(formatPhone("+12135550142")).toBe("(213) 555-0142");
    expect(formatPhone("+442079460000")).toBe("+442079460000");
    expect(formatPhone(null)).toBe("");
  });

  it("turns typed numbers into E.164 only when complete", () => {
    expect(dialable("(213) 555-0142")).toBe("+12135550142");
    expect(dialable("1 213 555 0142")).toBe("+12135550142");
    expect(dialable("+44 20 7946 0000")).toBe("+442079460000");
    expect(dialable("555-01")).toBeNull();
    expect(dialable("*72")).toBeNull();
  });

  it("groups US numbers as they are typed", () => {
    expect(formatTyping("213")).toBe("213");
    expect(formatTyping("2135")).toBe("(213) 5");
    expect(formatTyping("2135550142")).toBe("(213) 555-0142");
    expect(formatTyping("+12135550142")).toBe("+1 (213) 555-0142");
    expect(formatTyping("+4420")).toBe("+4420");
  });

  it("formats lengths", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(214)).toBe("3:34");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(null)).toBe("");
    expect(durationWords(41)).toBe("41 s");
    expect(durationWords(214)).toBe("4 min");
  });

  it("says how long ago and names days", () => {
    const now = new Date("2026-12-01T20:00:00Z");
    expect(ago("2026-12-01T19:55:00Z", now)).toBe("5 min ago");
    expect(ago("2026-12-01T17:00:00Z", now)).toBe("3 h ago");
    expect(ago("2026-11-27T20:00:00Z", now)).toBe("4 days ago");
    expect(dayHeading("2026-12-01T19:00:00Z", now, "UTC")).toBe("Today");
    expect(dayHeading("2026-11-30T19:00:00Z", now, "UTC")).toBe("Yesterday");
  });
});

describe("words", () => {
  it("tidies caller id names in capitals only", () => {
    expect(tidyName("DANA FICTIVE")).toBe("Dana Fictive");
    expect(tidyName("O'BRIEN-SMITH")).toBe("O'Brien-Smith");
    expect(tidyName("Priya Sample")).toBe("Priya Sample");
    expect(tidyName("McKay")).toBe("McKay");
  });

  it("titles a caller by name, else by number, and never repeats the name", () => {
    expect(callerTitle({ name: "TAILSPIN MEDIA", from: "+18005550163" })).toBe("Tailspin Media");
    expect(callerTitle({ name: null, from: "+18005550163" })).toBe("(800) 555-0163");
    expect(callerTitle({ name: null, from: null })).toBe("Unknown caller");
    expect(callerSubtitle({ name: "TAILSPIN MEDIA", organization: "Tailspin Media", from: "+18005550163" })).toBe("(800) 555-0163");
    expect(callerSubtitle({ name: "Priya", organization: "Contoso", from: "+12135550142" })).toBe("Contoso, (213) 555-0142");
  });

  it("uses the assistant's configured name", () => {
    expect(kindLabel("assistant", "juniper")).toBe("Juniper answered");
    expect(whyWords({ fallbackReason: "daily_limit", route: "voicemail", screening: null, endedBy: null, kind: "voicemail" }, "juniper")).toContain("juniper did not answer");
    expect(whyWords({ fallbackReason: null, route: "assistant", screening: null, endedBy: "assistant_ended_early", kind: "assistant" }, "juniper")).toBe("Juniper ended the call early.");
  });

  it("explains the open-calls limit and an unreadable spending limit, not as a failed start", () => {
    const why = (reason: string) => whyWords({ fallbackReason: reason, route: "voicemail", screening: null, endedBy: null, kind: "voicemail" }, "juniper");
    expect(why("open_calls_limit")).toBe("Juniper was already on as many calls as allowed at once, so this one went to voicemail.");
    expect(why("limit_unavailable")).toBe("The spending limit could not be checked, so juniper did not answer.");
  });
});

describe("router", () => {
  const p = (path: string, q = "") => parseRoute(path, new URLSearchParams(q));

  it("reads every view from the URL", () => {
    expect(p("/").view).toEqual({ name: "calls", filter: "all" });
    expect(p("/", "filter=flagged").view).toEqual({ name: "calls", filter: "flagged" });
    expect(p("/", "filter=bogus").view).toEqual({ name: "calls", filter: "all" });
    expect(p("/call/abc-123").view).toEqual({ name: "call", id: "abc-123" });
    expect(p("/voicemail/").view).toEqual({ name: "voicemail" });
    expect(p("/keypad", "number=2135550142").view).toEqual({ name: "keypad", number: "2135550142" });
    expect(p("/call/../x").view).toEqual({ name: "notFound" });
    expect(p("/elsewhere").view).toEqual({ name: "notFound" });
    expect(p("/blocked", "list=voicemail").view).toEqual({ name: "blocked", list: "voicemail" });
    expect(p("/settings").view).toEqual({ name: "settings", section: null });
    expect(p("/settings/google").view).toEqual({ name: "settings", section: "google" });
    expect(p("/settings/nope").view).toEqual({ name: "notFound" });
    expect(p("/settings/lines").view).toEqual({ name: "settings", section: "lines" });
    expect(p("/", "line=techforpros").view).toEqual({ name: "calls", filter: "all", line: "techforpros" });
    expect(p("/", "filter=missed&line=techforpros").view).toEqual({ name: "calls", filter: "missed", line: "techforpros" });
    expect(p("/", "line=Not%20A%20Line").view).toEqual({ name: "calls", filter: "all" });
  });

  it("reads and writes a line in the preview's hash names", () => {
    expect(parseHashName("#calls-line-techforpros")).toEqual({ name: "calls", filter: "all", line: "techforpros" });
    expect(parseHashName("#calls-missed-line-techforpros")).toEqual({ name: "calls", filter: "missed", line: "techforpros" });
    expect(parseHashName("#calls-missed")).toEqual({ name: "calls", filter: "missed" });
    expect(parseHashName("#calls-bogus-line-techforpros")).toEqual({ name: "notFound" });
    expect(hashNameFor({ name: "calls", filter: "missed", line: "techforpros" })).toBe("#calls-missed-line-techforpros");
    expect(hashNameFor({ name: "calls", filter: "all", line: "techforpros" })).toBe("#calls-line-techforpros");
    expect(hashNameFor({ name: "calls", filter: "all" })).toBe("#calls");
  });

  it("opens Settings as a page from links made when it was a dialog", () => {
    expect(p("/", "settings=devices").view).toEqual({ name: "settings", section: "devices" });
    expect(p("/voicemail", "settings=nope").view).toEqual({ name: "settings", section: "line" });
  });

  it("writes URLs that read back the same", () => {
    for (const view of [
      { name: "calls", filter: "missed" },
      { name: "calls", filter: "flagged", line: "techforpros" },
      { name: "call", id: "abc" },
      { name: "blocked", list: "blocked" },
      { name: "blocked", list: "voicemail" },
      { name: "keypad", number: "+12135550142" },
      { name: "settings", section: null },
      { name: "settings", section: "calling" },
    ] as const) {
      const url = new URL(hrefFor(view), "https://hub.example.test");
      expect(parseRoute(url.pathname, url.searchParams)).toEqual({ view });
    }
  });
});
