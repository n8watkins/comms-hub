import { describe, expect, it } from "vitest";
import { findSlots, parsePreferredDay } from "../src/google/calendar";
import { readContactSettings, readMeetingRules } from "../src/google/config";
import { rowsForPerson, normalizePhone } from "../src/google/contacts";
import { spokenSlot, zonedTimeToUtc } from "../src/google/time";

const rules = readMeetingRules({});
// Monday 2026-12-07, 10:00 in Los Angeles (UTC-8).
const NOW = Date.UTC(2026, 11, 7, 18, 0);
const la = (month: number, day: number, hour: number, minute = 0): number => zonedTimeToUtc(2026, month, day, hour, minute, "America/Los_Angeles");
const starts = (slots: Array<{ startMs: number }>): number[] => slots.map((s) => s.startMs);

describe("calendar settings", () => {
  it("defaults to the main calendar alone when neither secret is set", () => {
    expect(rules.calendarId).toBe("primary");
    expect(rules.busyCalendarIds).toEqual(["primary"]);
    expect(readMeetingRules({ GOOGLE_CALENDAR_ID: "  ", GOOGLE_BUSY_CALENDAR_IDS: " , " }).busyCalendarIds).toEqual(["primary"]);
  });

  it("always counts the events calendar first, and drops blanks and repeats from the list", () => {
    const r = readMeetingRules({ GOOGLE_CALENDAR_ID: "biz-fake", GOOGLE_BUSY_CALENDAR_IDS: "one-fake, ,two-fake,one-fake,biz-fake" });
    expect(r.calendarId).toBe("biz-fake");
    expect(r.busyCalendarIds).toEqual(["biz-fake", "one-fake", "two-fake"]);
  });
});

describe("phone numbers", () => {
  it("normalizes to E.164 assuming US when there is no country code", () => {
    expect(normalizePhone("(555) 555-0142")).toBe("+15555550142");
    expect(normalizePhone("555.555.0142")).toBe("+15555550142");
    expect(normalizePhone("1-555-555-0142")).toBe("+15555550142");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("(555) 555-0142 ext. 12")).toBe("+15555550142");
    expect(normalizePhone("555-0142")).toBeNull();
    expect(normalizePhone("anonymous")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
});

describe("contact rows", () => {
  it("makes one row per number, takes the primary email and marks the personal label", () => {
    const rows = rowsForPerson(
      {
        resourceName: "people/c1",
        names: [{ displayName: "Sam Example", givenName: "Sam" }],
        phoneNumbers: [{ value: "(555) 555-0101" }, { value: "+1 555 555 0102", canonicalForm: "+15555550102" }, { value: "garbage" }],
        emailAddresses: [{ value: "other@example.test" }, { value: "sam@example.test", metadata: { primary: true } }],
        organizations: [{ name: "Example Co" }],
        memberships: [{ contactGroupMembership: { contactGroupResourceName: "contactGroups/personal" } }],
      },
      new Set(["contactGroups/personal"]),
    );
    expect(rows.map((r) => r.phone)).toEqual(["+15555550101", "+15555550102"]);
    expect(rows[0]).toMatchObject({ first_name: "Sam", display_name: "Sam Example", organization: "Example Co", email: "sam@example.test", is_personal: 1 });
  });

  it("reads label names and all numbers from plain vars", () => {
    expect(readContactSettings({ LABEL_PERSONAL: "Family" }).labelPersonal).toBe("Family");
    expect(readContactSettings({}).labelDefault).toBe("");
    expect(readContactSettings({ LABEL_DEFAULT_LINE: " Clients " }).labelDefault).toBe("Clients");
    expect(readMeetingRules({ CALL_WINDOW_START: "09:00", MEETING_DAYS: "mon,wed", MEETING_BUFFER_MINUTES: "0" })).toMatchObject({ callStart: 540, days: [1, 3], bufferMinutes: 0 });
  });
});

describe("meeting slots", () => {
  it("offers calls from 8:00 to 12:00 on the next weekdays, one spread over days, never today", () => {
    const slots = findSlots(rules, "call", [], NOW, null);
    expect(starts(slots)).toEqual([la(12, 8, 8), la(12, 9, 8), la(12, 10, 8)]);
    expect(slots.map((s) => s.spoken)).toEqual(["Tuesday at 8:00 AM", "Wednesday at 8:00 AM", "Thursday at 8:00 AM"]);
  });

  it("offers in-person times from 17:00", () => {
    expect(findSlots(rules, "in_person", [], NOW, null)[0]?.startMs).toBe(la(12, 8, 17));
  });

  it("skips weekends and keeps a 15 minute buffer around busy time", () => {
    // Friday 2026-12-11 at 10:00: the next weekday is Monday the 14th.
    const friday = la(12, 11, 10);
    expect(findSlots(rules, "call", [], friday, null)[0]?.startMs).toBe(la(12, 14, 8));
    // Busy Tuesday 08:00-09:30: 9:30 is inside the buffer, 10:00 is the first free start.
    const busy = [{ start: la(12, 8, 8), end: la(12, 8, 9, 30) }];
    const slots = findSlots(rules, "call", busy, NOW, parsePreferredDay("2026-12-08", rules, NOW));
    expect(starts(slots).slice(0, 2)).toEqual([la(12, 8, 10), la(12, 8, 10, 30)]);
    // Busy 10:30-11:00: a slot ending at 10:30 would sit inside the buffer before it.
    const busy2 = [{ start: la(12, 8, 10, 30), end: la(12, 8, 11) }];
    const day = findSlots(rules, "call", busy2, NOW, parsePreferredDay("2026-12-08", rules, NOW), 10);
    expect(starts(day)).not.toContain(la(12, 8, 10));
    expect(starts(day)).not.toContain(la(12, 8, 11));
    expect(starts(day)).toContain(la(12, 8, 9, 30));
  });

  it("starts at a preferred day, and goes on to later days when it is full", () => {
    expect(parsePreferredDay("thursday", rules, NOW)).toEqual({ year: 2026, month: 12, day: 10 });
    expect(parsePreferredDay("next Thursday", rules, NOW)).toEqual({ year: 2026, month: 12, day: 10 });
    expect(parsePreferredDay("tomorrow", rules, NOW)).toEqual({ year: 2026, month: 12, day: 8 });
    expect(parsePreferredDay("2026-02-31", rules, NOW)).toBeNull();
    expect(parsePreferredDay("whenever", rules, NOW)).toBeNull();
    const thursday = parsePreferredDay("thursday", rules, NOW);
    expect(starts(findSlots(rules, "call", [], NOW, thursday))).toEqual([la(12, 10, 8), la(12, 10, 8, 30), la(12, 10, 9)]);
    const full = [{ start: la(12, 10, 0), end: la(12, 10, 23) }];
    expect(findSlots(rules, "call", full, NOW, thursday)[0]?.startMs).toBe(la(12, 11, 8));
    // Today is never offered, even when asked for.
    expect(findSlots(rules, "call", [], NOW, { year: 2026, month: 12, day: 7 })[0]?.startMs).toBe(la(12, 8, 8));
  });

  it("follows the owner's vars, not the code", () => {
    const custom = readMeetingRules({ CALL_WINDOW_START: "13:00", CALL_WINDOW_END: "14:00", MEETING_EARLIEST_DAYS_AHEAD: "2", MEETING_DAYS: "1,2,3,4,5,6,7" });
    expect(starts(findSlots(custom, "call", [], NOW, null, 1))).toEqual([la(12, 9, 13)]);
  });

  it("says a far date with its month", () => {
    expect(spokenSlot(la(12, 22, 9, 30), NOW, "America/Los_Angeles")).toBe("Tuesday, December 22 at 9:30 AM");
  });

  it("handles the daylight saving change", () => {
    // 2027-03-14 is the spring-forward Sunday; Monday 8:00 is PDT (UTC-7).
    expect(zonedTimeToUtc(2027, 3, 15, 8, 0, "America/Los_Angeles")).toBe(Date.UTC(2027, 2, 15, 15, 0));
  });
});
