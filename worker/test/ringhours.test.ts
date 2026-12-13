// The owner's ringing hours: the decision (edges, midnight, day changes, daylight saving), named schedules (days,
// overlap, switched off, past midnight, the older week shape), the validation, the two API routes and the call
// path (no row, a saved row, take-all, a failed read). Every number is made up.

import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRingConfig, ringPlan } from "../src/ring";
import {
  DAY_MINUTES,
  decideWithHours,
  defaultHours,
  localMoment,
  parseRingHours,
  MAX_SCHEDULES,
  readRingHours,
  ringHoursView,
  schedulesFromDays,
  windowsFor,
  windowsFromQuiet,
  writeRingHours,
  type RingHours,
  type RingSchedule,
  type RingWindow,
} from "../src/ringhours";
import { makeHarness, type ApiHarness } from "./api-helpers";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

const H = (hour: number, minute = 0): number => hour * 60 + minute;
/** Hours from seven lists of windows (the older shape), as schedules. */
const fromDays = (days: RingWindow[][]): RingHours => ({ takeAll: false, schedules: schedulesFromDays(days) });
const week = (monToFri: RingWindow[], weekend: RingWindow[] = []): RingHours =>
  fromDays([monToFri, monToFri, monToFri, monToFri, monToFri, weekend, weekend].map((d) => d.map((w) => ({ ...w }))));
const schedule = (over: Partial<RingSchedule> = {}): RingSchedule => ({
  id: "s1",
  name: "Office",
  days: [0, 1, 2, 3, 4],
  start: H(9),
  end: H(17),
  enabled: true,
  ...over,
});
const hoursOf = (...schedules: RingSchedule[]): RingHours => ({ takeAll: false, schedules });
const nineToFive = week([{ start: H(9), end: H(17) }]);
const nineToFiveDays = (): RingWindow[][] => [0, 1, 2, 3, 4, 5, 6].map((d) => (d < 5 ? [{ start: H(9), end: H(17) }] : []));
const noLog = (): void => undefined;
/** A Los Angeles wall-clock moment as a Date; offset is the zone's UTC offset in hours that day (8 winter, 7 summer). */
const la = (y: number, mo: number, d: number, h: number, mi: number, offset: number): Date => new Date(Date.UTC(y, mo - 1, d, h + offset, mi));

describe("decision", () => {
  it("rings from the start of a window up to, but not at, its end", () => {
    // Tuesday 2026-12-15, winter (UTC-8).
    expect(decideWithHours(nineToFive, la(2026, 12, 15, 8, 59, 8))).toEqual({ rings: false, reason: "outside_hours" });
    expect(decideWithHours(nineToFive, la(2026, 12, 15, 9, 0, 8))).toEqual({ rings: true, reason: "in_hours" });
    expect(decideWithHours(nineToFive, la(2026, 12, 15, 16, 59, 8))).toEqual({ rings: true, reason: "in_hours" });
    expect(decideWithHours(nineToFive, la(2026, 12, 15, 17, 0, 8))).toEqual({ rings: false, reason: "outside_hours" });
  });

  it("uses the weekday: the weekend has no windows here", () => {
    expect(localMoment(la(2026, 12, 14, 10, 0, 8)).day).toBe(0); // Monday
    expect(localMoment(la(2026, 12, 20, 10, 0, 8)).day).toBe(6); // Sunday
    expect(decideWithHours(nineToFive, la(2026, 12, 19, 10, 0, 8)).rings).toBe(false);
    expect(decideWithHours(nineToFive, la(2026, 12, 14, 10, 0, 8)).rings).toBe(true);
  });

  it("supports several windows in a day", () => {
    const split = week([{ start: H(8), end: H(12) }, { start: H(13), end: H(18) }]);
    expect(decideWithHours(split, la(2026, 12, 15, 12, 30, 8)).rings).toBe(false);
    expect(decideWithHours(split, la(2026, 12, 15, 13, 0, 8)).rings).toBe(true);
  });

  it("handles midnight: a window to 24:00 ends the day, and the next day starts at 00:00", () => {
    const late = week([{ start: H(20), end: DAY_MINUTES }]);
    const early = week([{ start: 0, end: H(1) }, { start: H(20), end: DAY_MINUTES }]);
    expect(decideWithHours(late, la(2026, 12, 15, 23, 59, 8)).rings).toBe(true);
    // Wednesday 00:00 is a new day with its own windows: none here.
    expect(decideWithHours(late, la(2026, 12, 16, 0, 0, 8)).rings).toBe(false);
    expect(decideWithHours(early, la(2026, 12, 16, 0, 30, 8)).rings).toBe(true);
    expect(decideWithHours(early, la(2026, 12, 16, 1, 0, 8)).rings).toBe(false);
  });

  it("reads the Los Angeles day, not the UTC day, late in the evening", () => {
    // Tuesday 18:00 in Los Angeles is already Wednesday 02:00 UTC.
    const tuesdayOnly = fromDays([[], [{ start: H(17), end: H(19) }], [], [], [], [], []]);
    expect(decideWithHours(tuesdayOnly, la(2026, 12, 15, 18, 0, 8)).rings).toBe(true);
    expect(decideWithHours(tuesdayOnly, la(2026, 12, 16, 18, 0, 8)).rings).toBe(false);
  });

  it("keeps the wall clock on the day the clocks go forward (2026-03-08)", () => {
    // 02:00 does not exist; 09:00 PDT is 16:00 UTC, 09:00 PST the day before was 17:00 UTC.
    const sunday = week([], [{ start: H(9), end: H(17) }]);
    expect(decideWithHours(sunday, la(2026, 3, 8, 8, 59, 7)).rings).toBe(false);
    expect(decideWithHours(sunday, la(2026, 3, 8, 9, 0, 7)).rings).toBe(true);
    expect(decideWithHours(sunday, la(2026, 3, 8, 17, 0, 7)).rings).toBe(false);
    // A window that spans the skipped hour is still open on both sides of it.
    const night = week([], [{ start: 0, end: H(5) }]);
    expect(decideWithHours(night, new Date("2026-03-08T09:59:00Z")).rings).toBe(true); // 01:59 PST
    expect(decideWithHours(night, new Date("2026-03-08T10:00:00Z")).rings).toBe(true); // 03:00 PDT
  });

  it("keeps the wall clock on the day the clocks go back (2026-11-01)", () => {
    const sunday = week([], [{ start: H(9), end: H(17) }]);
    expect(decideWithHours(sunday, la(2026, 11, 1, 8, 59, 8)).rings).toBe(false);
    expect(decideWithHours(sunday, la(2026, 11, 1, 9, 0, 8)).rings).toBe(true);
    // 01:30 happens twice; a window around it holds for both.
    const around = week([], [{ start: H(1), end: H(2) }]);
    expect(decideWithHours(around, new Date("2026-11-01T08:30:00Z")).rings).toBe(true); // 01:30 PDT
    expect(decideWithHours(around, new Date("2026-11-01T09:30:00Z")).rings).toBe(true); // 01:30 PST
    expect(decideWithHours(around, new Date("2026-11-01T10:00:00Z")).rings).toBe(false); // 02:00 PST
  });

  it("take-all wins inside a window", () => {
    expect(decideWithHours({ ...nineToFive, takeAll: true }, la(2026, 12, 15, 10, 0, 8))).toEqual({ rings: false, reason: "take_all" });
  });

  it("an empty schedule never rings", () => {
    expect(decideWithHours(week([]), la(2026, 12, 15, 10, 0, 8)).rings).toBe(false);
  });
});

describe("named schedules", () => {
  it("rings only on a schedule's days, from its start up to its end", () => {
    const office = hoursOf(schedule());
    expect(decideWithHours(office, la(2026, 12, 15, 9, 0, 8)).rings).toBe(true); // Tuesday
    expect(decideWithHours(office, la(2026, 12, 15, 17, 0, 8)).rings).toBe(false);
    expect(decideWithHours(office, la(2026, 12, 19, 12, 0, 8)).rings).toBe(false); // Saturday
  });

  it("lets schedules overlap: any enabled one rings", () => {
    const both = hoursOf(schedule(), schedule({ id: "s2", name: "Evenings", days: [0, 1, 2, 3, 4, 5, 6], start: H(16), end: H(20) }));
    expect(windowsFor(both.schedules)[1]).toEqual([{ start: H(9), end: H(20) }]);
    expect(windowsFor(both.schedules)[5]).toEqual([{ start: H(16), end: H(20) }]);
    expect(decideWithHours(both, la(2026, 12, 15, 19, 0, 8)).rings).toBe(true);
    expect(decideWithHours(both, la(2026, 12, 19, 17, 0, 8)).rings).toBe(true); // Saturday evening
  });

  it("ignores a schedule that is switched off", () => {
    const off = hoursOf(schedule({ enabled: false }));
    expect(windowsFor(off.schedules)).toEqual([[], [], [], [], [], [], []]);
    expect(decideWithHours(off, la(2026, 12, 15, 10, 0, 8))).toEqual({ rings: false, reason: "outside_hours" });
  });

  it("runs a schedule past midnight into the next day, and Sunday into Monday", () => {
    // Friday and Sunday, 10 PM to 2 AM.
    const late = hoursOf(schedule({ days: [4, 6], start: H(22), end: H(2) }));
    expect(windowsFor(late.schedules)).toEqual([
      [{ start: 0, end: H(2) }],
      [],
      [],
      [],
      [{ start: H(22), end: DAY_MINUTES }],
      [{ start: 0, end: H(2) }],
      [{ start: H(22), end: DAY_MINUTES }],
    ]);
    expect(decideWithHours(late, la(2026, 12, 18, 21, 59, 8)).rings).toBe(false); // Friday
    expect(decideWithHours(late, la(2026, 12, 18, 22, 0, 8)).rings).toBe(true);
    expect(decideWithHours(late, la(2026, 12, 19, 1, 59, 8)).rings).toBe(true); // Saturday early
    expect(decideWithHours(late, la(2026, 12, 19, 2, 0, 8)).rings).toBe(false);
    expect(decideWithHours(late, la(2026, 12, 21, 0, 30, 8)).rings).toBe(true); // Monday early, from Sunday
    expect(decideWithHours(late, la(2026, 12, 15, 0, 30, 8)).rings).toBe(false); // Tuesday early: Monday is not a day
  });

  it("treats an end of midnight as the end of the day, not the next day", () => {
    const evening = hoursOf(schedule({ days: [0], start: H(20), end: DAY_MINUTES }));
    expect(windowsFor(evening.schedules)[0]).toEqual([{ start: H(20), end: DAY_MINUTES }]);
    expect(windowsFor(evening.schedules)[1]).toEqual([]);
    // Midnight to midnight, written 0 to 0, is not allowed; 0 to 1440 is all day.
    expect(parseRingHours({ takeAll: false, schedules: [schedule({ start: 0, end: 0 })] }).ok).toBe(false);
    expect(windowsFor([schedule({ days: [2], start: 0, end: DAY_MINUTES })])[2]).toEqual([{ start: 0, end: DAY_MINUTES }]);
  });

  it("turns the older week of windows into schedules, one per distinct window", () => {
    expect(schedulesFromDays(nineToFiveDays())).toEqual([{ id: "s1", name: "Ring me", days: [0, 1, 2, 3, 4], start: H(9), end: H(17), enabled: true }]);
    const split = schedulesFromDays([[{ start: H(8), end: H(12) }, { start: H(13), end: H(17) }], [{ start: H(13), end: H(17) }], [], [], [], [], []]);
    expect(split.map((s) => [s.name, s.days])).toEqual([
      ["Hours 1", [0]],
      ["Hours 2", [0, 1]],
    ]);
    expect(schedulesFromDays([[], [], [], [], [], [], []])).toEqual([]);
  });
});

describe("schedule validation", () => {
  const put = (schedules: unknown, extra: Record<string, unknown> = {}) => parseRingHours({ takeAll: false, schedules, ...extra });

  it("accepts schedules, trims names and sorts days, keeping the list order", () => {
    const parsed = put([schedule({ id: "b", name: "  Late  ", days: [6, 4], start: H(22), end: H(2) }), schedule({ id: "a" })]);
    expect(parsed).toEqual({
      ok: true,
      hours: { takeAll: false, schedules: [schedule({ id: "b", name: "Late", days: [4, 6], start: H(22), end: H(2) }), schedule({ id: "a" })] },
    });
    expect(put([])).toEqual({ ok: true, hours: { takeAll: false, schedules: [] } });
  });

  it.each([
    ["schedules not a list", {}, "must be a list"],
    ["a schedule that is a number", [5], "Schedule 1 is not valid"],
    ["an unknown field", [{ ...schedule(), colour: "red" }], "unknown fields"],
    ["no id", [{ ...schedule(), id: "" }], "needs an id"],
    ["an id with spaces", [schedule({ id: "a b" })], "needs an id"],
    ["a blank name", [schedule({ name: "   " })], "needs a name"],
    ["a long name", [schedule({ name: "x".repeat(41) })], "longer than 40"],
    ["enabled as text", [{ ...schedule(), enabled: "yes" }], "enabled must be"],
    ["no days", [schedule({ days: [] })], "at least one day"],
    ["day 7", [schedule({ days: [7] })], "0 (Monday) to 6 (Sunday)"],
    ["a day as text", [{ ...schedule(), days: ["1"] }], "0 (Monday) to 6 (Sunday)"],
    ["a day twice", [schedule({ days: [1, 1] })], "lists a day twice"],
    ["minutes as text", [{ ...schedule(), start: "9" }], "whole-minute"],
    ["a fraction", [schedule({ start: 1.5 })], "whole-minute"],
    ["a start at midnight's end", [schedule({ start: DAY_MINUTES })], "starts outside the day"],
    ["a negative start", [schedule({ start: -1 })], "starts outside the day"],
    ["an end of 0", [schedule({ start: H(22), end: 0 })], "ends outside the day"],
    ["an end after the day", [schedule({ end: DAY_MINUTES + 1 })], "ends outside the day"],
    ["start equal to end", [schedule({ start: H(9), end: H(9) })], "ends when it starts"],
    ["two schedules with one id", [schedule(), schedule()], "share the id"],
    ["too many", Array.from({ length: MAX_SCHEDULES + 1 }, (_, i) => schedule({ id: `s${i}` })), "at most 28"],
  ])("rejects %s", (_name, schedules, word) => {
    const parsed = put(schedules);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain(word);
  });

  it("rejects a body with both schedules and days", () => {
    const parsed = put([], { days: [[], [], [], [], [], [], []] });
    expect(parsed).toEqual({ ok: false, message: "Send schedules or days, not both." });
  });
});

describe("the server's quiet hours as a schedule", () => {
  it("turns the default 21:00 to 08:00 into 08:00 to 21:00", () => {
    expect(windowsFromQuiet(H(21), H(8))).toEqual([{ start: H(8), end: H(21) }]);
  });
  it("turns equal values into all day, and a daytime quiet window into the two stretches around it", () => {
    expect(windowsFromQuiet(0, 0)).toEqual([{ start: 0, end: DAY_MINUTES }]);
    expect(windowsFromQuiet(H(11), H(13))).toEqual([{ start: 0, end: H(11) }, { start: H(13), end: DAY_MINUTES }]);
    expect(windowsFromQuiet(0, H(6))).toEqual([{ start: H(6), end: DAY_MINUTES }]);
  });
});

describe("ringPlan", () => {
  const config = readRingConfig({ RING_MODE: "cell", OWNER_CELL: "+15555550123" }, noLog);
  const noon = la(2026, 12, 15, 12, 0, 8);
  const night = la(2026, 12, 15, 23, 0, 8);

  it("without saved hours behaves exactly as before: the variables' quiet hours decide", () => {
    expect(ringPlan(config, noon, noLog, null)).toEqual(["cell"]);
    expect(ringPlan(config, night, noLog, null)).toEqual([]);
    expect(ringPlan(config, noon, noLog)).toEqual(["cell"]);
  });

  it("with saved hours, the schedule replaces the quiet hours", () => {
    // 23:00 is quiet by the variables but inside a late window here; noon is outside every window.
    const late = week([{ start: H(22), end: DAY_MINUTES }]);
    expect(ringPlan(config, night, noLog, late)).toEqual(["cell"]);
    expect(ringPlan(config, noon, noLog, late)).toEqual([]);
  });

  it("logs why it skipped", () => {
    const logged: unknown[] = [];
    ringPlan(config, noon, (_e, d) => logged.push(d), { ...nineToFive, takeAll: true });
    expect(logged).toEqual([{ reason: "take_all" }]);
  });

  it("RING_MODE off and DND still win over saved hours", () => {
    expect(ringPlan({ ...config, mode: "off" }, noon, noLog, nineToFive)).toEqual([]);
    expect(ringPlan({ ...config, dnd: true }, noon, noLog, nineToFive)).toEqual([]);
  });
});

describe("validation", () => {
  const ok = (days: unknown, takeAll: unknown = false) => parseRingHours({ takeAll, days });
  const seven = (first: unknown) => [first, [], [], [], [], [], []];

  it("accepts a good week and sorts each day", () => {
    const parsed = ok(seven([{ start: H(13), end: H(17) }, { start: H(8), end: H(12) }]));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(windowsFor(parsed.hours.schedules)).toEqual(seven([{ start: H(8), end: H(12) }, { start: H(13), end: H(17) }]));
  });

  it("accepts touching windows, and a window that ends at midnight", () => {
    expect(ok(seven([{ start: H(8), end: H(12) }, { start: H(12), end: DAY_MINUTES }])).ok).toBe(true);
  });

  it.each([
    ["no body", null, "JSON"],
    ["takeAll not a boolean", { takeAll: "yes", days: seven([]) }, "takeAll"],
    ["six days", { takeAll: false, days: [[], [], [], [], [], []] }, "seven days"],
    ["a day that is not a list", { takeAll: false, days: seven({}) }, "Monday must be a list"],
    ["a window that is a number", { takeAll: false, days: seven([5]) }, "not valid"],
    ["an unknown field", { takeAll: false, days: seven([{ start: 1, end: 2, x: 1 }]) }, "unknown fields"],
    ["minutes as text", { takeAll: false, days: seven([{ start: "9", end: "17" }]) }, "whole-minute"],
    ["a fraction", { takeAll: false, days: seven([{ start: 1.5, end: 20 }]) }, "whole-minute"],
    ["a negative start", { takeAll: false, days: seven([{ start: -1, end: 20 }]) }, "outside the day"],
    ["an end after the day", { takeAll: false, days: seven([{ start: 10, end: DAY_MINUTES + 1 }]) }, "outside the day"],
    ["start equal to end", { takeAll: false, days: seven([{ start: 100, end: 100 }]) }, "before it ends"],
    ["start after end", { takeAll: false, days: seven([{ start: 200, end: 100 }]) }, "before it ends"],
    ["overlap", { takeAll: false, days: seven([{ start: 100, end: 300 }, { start: 200, end: 400 }]) }, "overlap"],
    [
      "five windows",
      { takeAll: false, days: seven([0, 1, 2, 3, 4].map((i) => ({ start: i * 100, end: i * 100 + 50 }))) },
      "more than 4",
    ],
  ])("rejects %s", (_name, body, word) => {
    const parsed = parseRingHours(body);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.message).toContain(word);
  });
});

describe("storage and the view", () => {
  beforeEach(resetDb);

  it("has no row at first, then keeps what was saved", async () => {
    expect(await readRingHours(env.DB)).toBeNull();
    await writeRingHours(env.DB, nineToFive, new Date("2026-12-15T22:00:00Z"));
    expect(await readRingHours(env.DB)).toEqual({ hours: nineToFive, updatedAt: "2026-12-15T22:00:00.000Z" });
    await writeRingHours(env.DB, { ...nineToFive, takeAll: true });
    expect((await readRingHours(env.DB))?.hours.takeAll).toBe(true);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM owner_settings").first<{ n: number }>())?.n).toBe(1);
  });

  it("stores schedules as {schedules: [...]} in the JSON column", async () => {
    await writeRingHours(env.DB, hoursOf(schedule()), new Date("2026-12-15T22:00:00Z"));
    const row = await env.DB.prepare("SELECT schedule FROM owner_settings WHERE id = 1").first<{ schedule: string }>();
    expect(JSON.parse(row?.schedule ?? "null")).toEqual({ schedules: [schedule()] });
  });

  it("reads a row saved in the older shape (seven lists of windows) as schedules", async () => {
    await env.DB.prepare("INSERT INTO owner_settings (id, take_all, schedule, updated_at) VALUES (1, 1, ?1, 'then')")
      .bind(JSON.stringify(nineToFiveDays()))
      .run();
    expect(await readRingHours(env.DB)).toEqual({
      hours: { takeAll: true, schedules: [{ id: "s1", name: "Ring me", days: [0, 1, 2, 3, 4], start: H(9), end: H(17), enabled: true }] },
      updatedAt: "then",
    });
  });

  it.each([["[1]"], ['{"schedules": 5}'], ["7"], ['{"schedules": [{"id": "a"}]}']])("refuses a damaged row instead of guessing: %s", async (value) => {
    await env.DB.prepare("INSERT INTO owner_settings (id, take_all, schedule, updated_at) VALUES (1, 0, ?1, 'x')").bind(value).run();
    await expect(readRingHours(env.DB)).rejects.toThrow();
  });

  it("shows the variables as the starting schedule when nothing is saved", () => {
    const config = readRingConfig({ RING_MODE: "app" }, noLog);
    const view = ringHoursView(config, null, la(2026, 12, 15, 12, 0, 8));
    expect(view).toMatchObject({ saved: false, takeAll: false, ringsNow: true, reason: "open_hours", message: "Ringing you now." });
    expect(view.schedules).toEqual(defaultHours(config).schedules);
    expect(view.schedules).toEqual([{ id: "default", name: "Ring me", days: [0, 1, 2, 3, 4, 5, 6], start: H(8), end: H(21), enabled: true }]);
    expect(view.days[0]).toEqual([{ start: H(8), end: H(21) }]);
    expect(ringHoursView(config, null, la(2026, 12, 15, 23, 0, 8))).toMatchObject({ ringsNow: false, reason: "quiet_hours" });
  });

  it("says why, in plain words", () => {
    const config = readRingConfig({ RING_MODE: "app" }, noLog);
    const stored = { hours: nineToFive, updatedAt: "x" };
    expect(ringHoursView(config, stored, la(2026, 12, 15, 10, 0, 8))).toMatchObject({ ringsNow: true, reason: "in_hours", message: "Ringing you now." });
    expect(ringHoursView(config, stored, la(2026, 12, 15, 20, 0, 8))).toMatchObject({
      ringsNow: false,
      reason: "outside_hours",
      message: "The receptionist is taking calls: outside your hours.",
    });
    expect(ringHoursView(config, { hours: { ...nineToFive, takeAll: true }, updatedAt: "x" }, la(2026, 12, 15, 10, 0, 8)).reason).toBe("take_all");
    expect(ringHoursView({ ...config, mode: "off" }, stored, la(2026, 12, 15, 10, 0, 8))).toMatchObject({ ringsNow: false, reason: "off" });
    expect(ringHoursView({ ...config, dnd: true }, stored, la(2026, 12, 15, 10, 0, 8))).toMatchObject({ ringsNow: false, reason: "dnd" });
  });
});

describe("GET and PUT /api/settings/ringing", () => {
  let h: ApiHarness;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 15, 22, 0)); // Tuesday 14:00 in Los Angeles
    h = await makeHarness({ RING_MODE: "app_then_cell" });
  });
  afterEach(() => vi.useRealTimers());

  const put = (body: unknown) => h.owner("/api/settings/ringing", { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

  it("needs a signed-in caller", async () => {
    expect((await h.raw("/api/settings/ringing")).status).toBe(401);
    expect((await h.raw("/api/settings/ringing", { method: "PUT", body: "{}" })).status).toBe(401);
  });

  it("answers with the server's settings before anything is saved", async () => {
    const res = await h.owner("/api/settings/ringing");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      saved: false,
      takeAll: false,
      ringsNow: true,
      reason: "open_hours",
      schedules: [{ id: "default", name: "Ring me", days: [0, 1, 2, 3, 4, 5, 6], start: H(8), end: H(21), enabled: true }],
    });
  });

  it("saves schedules, returns them with the derived days and ringsNow, and a later GET agrees", async () => {
    const office = schedule();
    const res = await put({ takeAll: false, schedules: [office] });
    expect(res.status).toBe(200);
    const saved = await res.json<Record<string, unknown>>();
    expect(saved).toMatchObject({ saved: true, takeAll: false, schedules: [office], ringsNow: true, reason: "in_hours" });
    expect(saved.days).toEqual(windowsFor([office]));
    expect(await (await h.owner("/api/settings/ringing")).json()).toEqual(saved);
  });

  it("still takes the older {takeAll, days} from the first app builds, as schedules", async () => {
    const days = [[{ start: H(9), end: H(17) }], [{ start: H(9), end: H(17) }], [], [], [], [], []];
    const res = await put({ takeAll: false, days });
    expect(res.status).toBe(200);
    const saved = await res.json<{ days: unknown; schedules: RingSchedule[] }>();
    expect(saved.days).toEqual(days);
    expect(saved.schedules).toEqual([{ id: "s1", name: "Ring me", days: [0, 1], start: H(9), end: H(17), enabled: true }]);
  });

  it("turning the switch on says the receptionist takes calls", async () => {
    const res = await put({ takeAll: true, schedules: nineToFive.schedules });
    expect(await res.json()).toMatchObject({ takeAll: true, ringsNow: false, reason: "take_all", message: "The receptionist is taking calls: you turned this on." });
  });

  it("rejects bad settings with 400 and changes nothing", async () => {
    await put({ takeAll: false, schedules: nineToFive.schedules });
    const bad = await put({ takeAll: false, schedules: [schedule({ days: [] })] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "bad_settings" } });
    expect((await put({ takeAll: false, days: [[{ start: 600, end: 500 }], [], [], [], [], [], []] })).status).toBe(400);
    expect((await readRingHours(env.DB))?.hours).toEqual(nineToFive);
    expect((await h.owner("/api/settings/ringing", { method: "PUT", body: "not json" })).status).toBe(400);
  });

  it("answers 404 and 405 where it should", async () => {
    expect((await h.owner("/api/settings/other")).status).toBe(404);
    expect((await h.owner("/api/settings/ringing", { method: "DELETE" })).status).toBe(405);
  });

  it("shows up in the line status, so the Hub does not show the variables' quiet hours as the truth", async () => {
    expect((await (await h.owner("/api/status")).json<{ status: { ringing: { ownHours: boolean } } }>()).status.ringing.ownHours).toBe(false);
    await put({ takeAll: false, schedules: nineToFive.schedules });
    expect((await (await h.owner("/api/status")).json<{ status: { ringing: { ownHours: boolean } } }>()).status.ringing.ownHours).toBe(true);
  });
});

describe("on a call", () => {
  let keys: TestKeys;
  let telnyx: FakeTelnyx;
  let worker: ReturnType<typeof makeWorker>;
  const ringing = (): Env =>
    ({ ...makeEnv(keys, [], {}, { RING_MODE: "cell", QUIET_START: "21:00", QUIET_END: "08:00" }), OWNER_CELL: "+15555550123" });
  const initiate = async (e: Env = ringing()): Promise<void> => {
    await worker.fetch(await signedRequest(keys, "/telnyx/events", callEvent("call.initiated", { ...INITIATED, connection_id: "conn-1", call_session_id: "sess-1" })), e);
  };
  const at = (hour: number): void => {
    vi.setSystemTime(la(2026, 12, 15, hour, 0, 8)); // Tuesday
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await resetDb();
    keys = await makeKeys();
    telnyx = new FakeTelnyx();
    worker = makeWorker(telnyx);
  });
  afterEach(() => vi.useRealTimers());

  it("no row: the variables decide, as before (rings at noon, not at night)", async () => {
    at(12);
    await initiate();
    expect(telnyx.actions()[0]).toBe("dial");
    telnyx = new FakeTelnyx();
    worker = makeWorker(telnyx);
    await env.DB.prepare("DELETE FROM calls").run();
    at(23);
    await initiate();
    expect(telnyx.actions()).toEqual(["answer"]);
  });

  it("a saved schedule rings inside a window and goes to the receptionist outside it", async () => {
    await writeRingHours(env.DB, week([{ start: H(22), end: DAY_MINUTES }]));
    at(23);
    await initiate();
    expect(telnyx.actions()[0]).toBe("dial");
    telnyx = new FakeTelnyx();
    worker = makeWorker(telnyx);
    await env.DB.prepare("DELETE FROM calls").run();
    at(12);
    await initiate();
    expect(telnyx.actions()).toEqual(["answer"]);
    expect(telnyx.last("answer")?.body.assistant).toEqual({ id: "assistant-test-0000" });
  });

  it("take-all sends the call to the receptionist even inside a window", async () => {
    await writeRingHours(env.DB, { ...nineToFive, takeAll: true });
    at(12);
    await initiate();
    expect(telnyx.actions()).toEqual(["answer"]);
  });

  it("a failed read of the settings falls back to the variables and is logged", async () => {
    await writeRingHours(env.DB, { ...nineToFive, takeAll: true });
    const real = env.DB;
    const db = new Proxy(real, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("owner_settings")) throw new Error("no such table: owner_settings");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void logs.push(String(line)));
    try {
      at(12);
      await initiate({ ...ringing(), DB: db });
    } finally {
      spy.mockRestore();
    }
    // The variables say ring at noon, so the saved take-all (unreadable) is not applied.
    expect(telnyx.actions()[0]).toBe("dial");
    expect(logs.join("\n")).toContain("ring_hours_read_failed");
  });

  it("RING_MODE off still wins, and the settings are not even read", async () => {
    await writeRingHours(env.DB, nineToFive);
    at(12);
    await initiate({ ...ringing(), RING_MODE: "off" });
    expect(telnyx.actions()).toEqual(["answer"]);
  });

  it("DND on still wins inside a window", async () => {
    await writeRingHours(env.DB, nineToFive);
    at(12);
    await initiate({ ...ringing(), DND: "on" });
    expect(telnyx.actions()).toEqual(["answer"]);
  });
});
