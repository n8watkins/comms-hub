// The weekly summary, "This week's calls" (WEEKLY_SUMMARY): which week it covers, its totals and people,
// that it goes out once, only when switched on, on the chosen day and time, and what it does with an
// empty week and with text a caller supplied.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { runDailyDigest } from "../src/digest";
import { scheduledJobs } from "../src/index";
import { readWeeklyDay, readWeeklySummary, runWeeklySummary, totalsRows, weekBounds, weekdayOf, type WeeklyDeps } from "../src/weekly";
import { TEST_LINK_SECRET, makeEnv, makeKeys, resetDb, type SentEmail } from "./helpers";

// Monday, Dec 14 2026 in Los Angeles is PST (UTC-8): 18:05 there is 02:05 UTC on Dec 15.
// The week covered is Mon Dec 7 00:00 PST (08:00 UTC) to Mon Dec 14 00:00 PST (08:00 UTC).
const MON_1805 = new Date("2026-12-15T02:05:00.000Z");
const MON_1750 = new Date("2026-12-15T01:50:00.000Z");
const MON_2340 = new Date("2026-12-15T07:40:00.000Z");
const TUE_1805 = new Date("2026-12-16T02:05:00.000Z");
const WEEK_START = "2026-12-07T08:00:00.000Z";
const WEEK_END = "2026-12-14T08:00:00.000Z";

let sent: SentEmail[];
let logged: Array<Record<string, unknown>>;
let failSend = false;

beforeEach(async () => {
  await resetDb();
  sent = [];
  logged = [];
  failSend = false;
});

function deps(over: Partial<WeeklyDeps> = {}): WeeklyDeps {
  return {
    db: env.DB,
    send: (email) => {
      if (failSend) return Promise.reject(new Error("email down"));
      sent.push({ to: "owner@example.test", from: { email: "calls@example.test", name: "Comms Hub" }, ...email });
      return Promise.resolve();
    },
    weeklySummary: "on",
    weeklyDay: "monday",
    digestTime: "18:00",
    linkSecret: TEST_LINK_SECRET,
    workerUrl: "https://hub.example.test",
    hubUrl: "",
    assistantName: "Hazel",
    centsPerMinute: 5.7,
    log: (event, data) => logged.push({ event, ...data }),
    ...over,
  };
}

interface CallSeed {
  id: string;
  receivedAt: string;
  route?: string;
  from?: string;
  durationSecs?: number | null;
  recordingSecs?: number | null;
  screening?: "flagged" | "clear";
  direction?: string;
  summary?: Record<string, unknown>;
}

async function addCall(s: CallSeed): Promise<void> {
  const answered = s.route === undefined || s.route === "assistant" || s.route === "human";
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, direction, started_at, received_at, route, screening, status, answered_at, duration_secs, recording_secs, updated_at)
     VALUES (?1, ?2, ?3, '+15555550199', ?4, ?5, ?5, ?6, ?7, 'completed', ?8, ?9, ?10, ?5)`,
  )
    .bind(s.id, `cc-${s.id}`, s.from ?? "+15555550100", s.direction ?? "incoming", s.receivedAt, s.route ?? "assistant", s.screening ?? null, answered ? s.receivedAt : null, s.durationSecs ?? null, s.recordingSecs ?? null)
    .run();
  if (s.summary) {
    await env.DB.prepare("INSERT INTO insights (conversation_id, call_session_id, matched_by, summary_json, received_at) VALUES (?1, ?2, 'id', ?3, ?4)")
      .bind(`conv-${s.id}`, s.id, JSON.stringify(s.summary), s.receivedAt)
      .run();
  }
}

const ALEX = { caller_name: "Alex Example", caller_type: "recruiter", gist: "Calling about a platform engineering role at a fintech client.", ended_by: "message_taken", flags: [] };
const ALEX_AGAIN = { ...ALEX, gist: "Following up on the role, wants a call this week." };
const MARIA = { caller_name: "Maria Sample", caller_type: "client", gist: "Wants a quote for a small business website.", ended_by: "message_taken", spoken_language: "Spanish", flags: [] };
const PITCH = { caller_name: "Sam Seller", caller_type: "sales", gist: "Selling search ads.", ended_by: "assistant_ended_early", flags: ["sales_pitch"] };

/**
 * A week of calls (PST):
 *   Alex Example 555-0100: called Dec 1 (before the week), then Dec 7 at 00:00 sharp and Dec 10 (twice this week)
 *   Maria Sample 555-0101: new, Dec 8
 *   Sam Seller   555-0102: new, flagged, Dec 9 (screened as spam)
 *   voicemail    555-0103: new, Dec 11
 *   you answered 555-0104: new, Dec 12
 *   blocked      555-0105: Dec 13 at 23:59:59 sharp, the last instant of the week
 * Outside it: Dec 6 at 23:59:59 PST and Dec 14 at 00:00 PST sharp, and an outgoing call.
 * The week before (Nov 30 to Dec 6) has Alex's Dec 1 call, one more and x-before.
 */
async function seedWeek(): Promise<void> {
  await addCall({ id: "p-1", receivedAt: "2026-12-01T18:00:00.000Z", durationSecs: 60, summary: ALEX });
  await addCall({ id: "p-2", receivedAt: "2026-12-03T18:00:00.000Z", from: "+15555550109", durationSecs: 30, summary: MARIA });
  await addCall({ id: "w-1", receivedAt: WEEK_START, durationSecs: 150, summary: ALEX });
  await addCall({ id: "w-2", receivedAt: "2026-12-10T19:00:00.000Z", durationSecs: 61, summary: ALEX_AGAIN });
  await addCall({ id: "w-3", receivedAt: "2026-12-08T19:30:00.000Z", from: "+15555550101", durationSecs: 61, summary: MARIA });
  await addCall({ id: "w-4", receivedAt: "2026-12-09T21:00:00.000Z", from: "+15555550102", durationSecs: 40, screening: "flagged", summary: PITCH });
  await addCall({ id: "w-5", receivedAt: "2026-12-11T23:45:00.000Z", from: "+15555550103", route: "voicemail", recordingSecs: 22 });
  await addCall({ id: "w-6", receivedAt: "2026-12-12T20:00:00.000Z", from: "+15555550104", route: "human", durationSecs: 300 });
  await addCall({ id: "w-7", receivedAt: "2026-12-14T07:59:59.000Z", from: "+15555550105", route: "blocked" });
  await addCall({ id: "x-before", receivedAt: "2026-12-07T07:59:59.000Z", from: "+15555550106" });
  await addCall({ id: "x-after", receivedAt: WEEK_END, from: "+15555550107" });
  await addCall({ id: "x-out", receivedAt: "2026-12-09T20:00:00.000Z", from: "+15555550108", direction: "outgoing" });
}

describe("settings", () => {
  it("is off unless set to on; anything else is off, logged when it was not empty or off", () => {
    const log: string[] = [];
    expect(readWeeklySummary(undefined)).toBe(false);
    expect(readWeeklySummary("")).toBe(false);
    expect(readWeeklySummary("off")).toBe(false);
    expect(readWeeklySummary(" On ")).toBe(true);
    expect(readWeeklySummary("yes", (e) => log.push(e))).toBe(false);
    expect(log).toEqual(["config_error"]);
  });

  it("reads the day as a weekday name or its first three letters; anything else is Monday, logged", () => {
    const log: string[] = [];
    expect(readWeeklyDay(undefined)).toBe(1);
    expect(readWeeklyDay("Sunday")).toBe(0);
    expect(readWeeklyDay("fri")).toBe(5);
    expect(readWeeklyDay("someday", (e) => log.push(e))).toBe(1);
    expect(log).toEqual(["config_error"]);
  });

  it("is pinned off in the test environment, whatever wrangler.jsonc says", () => {
    expect(env.WEEKLY_SUMMARY).toBe("off");
    expect(env.CALL_EMAILS).toBe("each");
  });
});

describe("the week covered", () => {
  it("is the seven Los Angeles days before the send day, midnight to midnight, and the week before for comparison", () => {
    expect(weekdayOf("2026-12-14")).toBe(1);
    expect(weekBounds("2026-12-14")).toEqual({
      sendDayKey: "2026-12-14",
      startIso: WEEK_START,
      endIso: WEEK_END,
      prevStartIso: "2026-11-30T08:00:00.000Z",
      label: "Dec 7 to Dec 13",
    });
  });

  it("follows the clock across daylight saving: spring forward makes the week 167 hours, fall back 169", () => {
    const spring = weekBounds("2027-03-15");
    expect(spring.startIso).toBe("2027-03-08T08:00:00.000Z");
    expect(spring.endIso).toBe("2027-03-15T07:00:00.000Z");
    expect((Date.parse(spring.endIso) - Date.parse(spring.startIso)) / 3_600_000).toBe(167);
    expect(spring.prevStartIso).toBe("2027-03-01T08:00:00.000Z");
    expect(spring.label).toBe("Mar 8 to Mar 14");

    const fall = weekBounds("2027-11-08");
    expect(fall.startIso).toBe("2027-11-01T07:00:00.000Z");
    expect(fall.endIso).toBe("2027-11-08T08:00:00.000Z");
    expect((Date.parse(fall.endIso) - Date.parse(fall.startIso)) / 3_600_000).toBe(169);
  });

  it("crosses a month and a year", () => {
    expect(weekBounds("2027-01-04").label).toBe("Dec 28 to Jan 3");
    expect(weekBounds("2027-03-01").label).toBe("Feb 22 to Feb 28");
  });

  it("includes the first instant and the last second, and leaves out the second before and the instant after", async () => {
    await seedWeek();
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("sent");
    const t = sent[0]!.text;
    expect(t).toContain("Calls: 7 (last week 3)");
    expect(t).toContain("555-0105");
    expect(t).not.toContain("555-0106");
    expect(t).not.toContain("555-0107");
    expect(t).not.toContain("555-0108");
  });
});

describe("the weekly email", () => {
  it("has the totals with last week beside them, and the people who called, most recent first, with a link each", async () => {
    await seedWeek();
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("sent");
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.subject).toBe("This week's calls: 7 calls");
    const t = mail.text;
    expect(t).toContain("This week's calls: Dec 7 to Dec 13. About $0.46 in all.");
    expect(t).toContain("Calls: 7 (last week 3)");
    expect(t).toContain("Answered by you: 1 (last week 0)");
    expect(t).toContain("Taken by Hazel: 4 (last week 3)");
    expect(t).toContain("Voicemails: 1 (last week 0)");
    expect(t).toContain("Blocked: 1 (last week 0)");
    expect(t).toContain("Flagged as likely spam: 1 (last week 0)");
    // No meetings this week or last: no rows for them.
    expect(t).not.toContain("Meetings");
    expect(t).toContain("People who called (6, 5 new), most recent first:");

    // Newest caller first: blocked Dec 13, you Dec 12, voicemail Dec 11, Alex Dec 10, Sam Dec 9, Maria Dec 8.
    const order = ["555-0105", "555-0104", "555-0103", "Alex Example", "Sam Seller", "Maria Sample"].map((s) => t.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    // Alex called before the week, so is not new; twice this week, and the latest summary line is the second call's.
    expect(t).toContain("Alex Example\n2 calls, latest Thu 11:00 AM\nFollowing up on the role, wants a call this week.");
    expect(t).not.toContain("Calling about a platform engineering role");
    expect(t).not.toContain("Alex Example (new caller)");
    expect(t).toContain("Maria Sample (new caller)\n1 call, latest Tue 11:30 AM");
    expect(t).toContain("Spoken in Spanish, translated");
    expect(t).toContain("FLAGGED: Sales pitch");
    expect((t.match(/Open in call history: https:\/\/hub\.example\.test\/calls\/[wp]-\d\//g) ?? []).length).toBe(6);
    // Dollars, never cents; no transcript text.
    expect(t).not.toMatch(/\d+ cents/);

    const h = mail.html;
    expect(h).toContain("n8builds.dev");
    expect(h).toContain("Totals");
    expect(h).toContain("New caller · 1 call · latest Tue 11:30 AM");
    expect(h).toContain("2 calls · latest Thu 11:00 AM");
    expect((h.match(/Open in call history/g) ?? []).length).toBe(6);
  });

  it("counts meetings proposed and confirmed in the week", async () => {
    await seedWeek();
    const insert = (id: string, status: string, createdAt: string, decidedAt: string | null) =>
      env.DB.prepare("INSERT INTO bookings (id, status, kind, guest_name, reason, created_at, decided_at) VALUES (?1, ?2, 'call', 'Alex Example', 'Intro call', ?3, ?4)").bind(id, status, createdAt, decidedAt).run();
    await insert("b-1", "confirmed", "2026-12-08T18:00:00.000Z", "2026-12-09T18:00:00.000Z");
    await insert("b-2", "pending", "2026-12-10T18:00:00.000Z", null);
    await insert("b-3", "interview", "2026-12-10T18:00:00.000Z", null);
    await insert("b-4", "confirmed", "2026-12-01T18:00:00.000Z", "2026-12-02T18:00:00.000Z");
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("sent");
    expect(sent[0]!.text).toContain("Meetings proposed: 2 (last week 1)");
    expect(sent[0]!.text).toContain("Meetings confirmed: 1 (last week 1)");
  });

  it("leaves out rows with nothing this week and nothing last week, and always shows the calls", () => {
    const zero = { calls: 0, answeredByYou: 0, byAssistant: 0, voicemails: 0, blocked: 0, flaggedAsSpam: 0, meetingsProposed: 0, meetingsConfirmed: 0, cents: 0 };
    expect(totalsRows(zero, zero)).toEqual([{ label: "Calls", value: "0 (last week 0)" }]);
    expect(totalsRows({ ...zero, calls: 1 }, { ...zero, voicemails: 3, calls: 3 }).map((r) => r.label)).toEqual(["Calls", "Voicemails"]);
  });

  it("escapes what callers said and drops links", async () => {
    await addCall({
      id: "e-1",
      receivedAt: "2026-12-09T20:00:00.000Z",
      summary: { caller_name: "<b>Eve</b>", gist: "See www.evil.test now <script>alert(1)</script>", ended_by: "message_taken", flags: [] },
    });
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("sent");
    const h = sent[0]!.html;
    expect(h).not.toContain("<b>Eve</b>");
    expect(h).toContain("&lt;b&gt;Eve&lt;/b&gt;");
    expect(h).not.toContain("www.evil.test");
    expect(h).not.toContain("<script>");
  });

  it("caps the list of people and counts the rest", async () => {
    for (let i = 0; i < 33; i++) {
      await addCall({ id: `m-${i}`, receivedAt: new Date(Date.parse(WEEK_START) + (i + 1) * 3_600_000).toISOString(), from: `+1555555${String(1000 + i)}` });
    }
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("sent");
    expect(sent[0]!.text).toContain("People who called (33, 33 new)");
    expect(sent[0]!.text).toContain("And 3 more callers: see the call history.");
  });
});

describe("when it is sent", () => {
  it("is off by default: nothing is claimed or sent", async () => {
    await seedWeek();
    expect(await runWeeklySummary(deps({ weeklySummary: undefined }), MON_1805)).toBe("off");
    expect(await runWeeklySummary(deps({ weeklySummary: "off" }), MON_1805)).toBe("off");
    expect(sent).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM call_digests").first("n")).toBe(0);
  });

  it("waits for DIGEST_TIME, Los Angeles time, on the chosen day", async () => {
    await seedWeek();
    expect(await runWeeklySummary(deps(), MON_1750)).toBe("not_due");
    expect(await runWeeklySummary(deps({ digestTime: "19:00" }), MON_1805)).toBe("not_due");
    // Tuesday at the right time is the wrong day.
    expect(await runWeeklySummary(deps(), TUE_1805)).toBe("not_due");
    expect(sent).toHaveLength(0);
    // The default day is Monday when none is set.
    expect(await runWeeklySummary(deps({ weeklyDay: undefined }), MON_1805)).toBe("sent");
  });

  it("goes out on another weekday when WEEKLY_SUMMARY_DAY says so, covering the seven days before that day", async () => {
    await addCall({ id: "t-1", receivedAt: "2026-12-10T20:00:00.000Z", summary: ALEX });
    expect(await runWeeklySummary(deps({ weeklyDay: "Tuesday" }), MON_2340)).toBe("not_due");
    expect(await runWeeklySummary(deps({ weeklyDay: "tue" }), TUE_1805)).toBe("sent");
    // Tuesday Dec 15 covers Dec 8 to Dec 14.
    expect(sent[0]!.text).toContain("Dec 8 to Dec 14");
  });

  it("is sent once even when the cron runs twice, at the same moment or again later that day", async () => {
    await seedWeek();
    const results = await Promise.all([runWeeklySummary(deps(), MON_1805), runWeeklySummary(deps(), MON_1805)]);
    expect(results.sort()).toEqual(["sent", "taken"]);
    expect(await runWeeklySummary(deps(), new Date(MON_1805.getTime() + 15 * 60_000))).toBe("taken");
    expect(await runWeeklySummary(deps(), MON_2340)).toBe("taken");
    expect(sent).toHaveLength(1);
    const row = await env.DB.prepare("SELECT day_key, sent_at, call_count, window_start, window_end FROM call_digests").first<Record<string, unknown>>();
    expect(row).toMatchObject({ day_key: "week-2026-12-14", call_count: 7, window_start: WEEK_START, window_end: WEEK_END });
    expect(row?.sent_at).not.toBeNull();
  });

  it("still goes out when the cron is late, and the next week is its own", async () => {
    await seedWeek();
    expect(await runWeeklySummary(deps(), MON_2340)).toBe("sent");
    await addCall({ id: "n-1", receivedAt: "2026-12-16T20:00:00.000Z", summary: ALEX });
    // The next Monday, Dec 21, covers Dec 14 to Dec 20.
    expect(await runWeeklySummary(deps(), new Date("2026-12-22T02:05:00.000Z"))).toBe("sent");
    expect(sent).toHaveLength(2);
    expect(sent[1]!.subject).toBe("This week's calls: 2 calls");
    expect(sent[1]!.text).toContain("Dec 14 to Dec 20");
  });

  it("sends nothing for a week without calls, and marks the week done", async () => {
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("empty");
    expect(sent).toHaveLength(0);
    expect(await env.DB.prepare("SELECT call_count FROM call_digests WHERE day_key = 'week-2026-12-14' AND sent_at IS NOT NULL").first("call_count")).toBe(0);
    expect(await runWeeklySummary(deps(), MON_2340)).toBe("taken");
    expect(sent).toHaveLength(0);
  });

  it("tries again on the next run when the email fails, and takes over a claim left by a run that died", async () => {
    await seedWeek();
    failSend = true;
    await expect(runWeeklySummary(deps(), MON_1805)).rejects.toThrow("email down");
    expect(await env.DB.prepare("SELECT claimed_at FROM call_digests").first("claimed_at")).toBeNull();
    failSend = false;
    expect(await runWeeklySummary(deps(), new Date(MON_1805.getTime() + 15 * 60_000))).toBe("sent");
    expect(sent).toHaveLength(1);

    await resetDb();
    sent = [];
    await seedWeek();
    await env.DB.prepare("INSERT INTO call_digests (day_key, claimed_at) VALUES ('week-2026-12-14', ?1)").bind(new Date(MON_1805.getTime() - 60_000).toISOString()).run();
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("taken");
    expect(await runWeeklySummary(deps(), new Date(MON_1805.getTime() + 4 * 60_000))).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("leaves the daily list alone: its window ignores the weekly rows, and the weekly one ignores the daily rows", async () => {
    await seedWeek();
    expect(await runWeeklySummary(deps(), MON_1805)).toBe("sent");
    // No daily list has been sent: the first one still covers the last 24 hours, not the week's end.
    await addCall({ id: "d-1", receivedAt: "2026-12-14T20:00:00.000Z", from: "+15555550110", summary: ALEX });
    expect(await runDailyDigest({ ...deps(), callEmails: "daily" }, MON_1805)).toBe("sent");
    expect(sent).toHaveLength(2);
    expect(sent[1]!.subject).toBe("Today's calls: 3 calls");
    // Both rows exist, one each.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM call_digests").first("n")).toBe(2);
  });
});

describe("the cron job", () => {
  it("is a job of the cron trigger, works with every CALL_EMAILS value, and reads its settings from the Worker", async () => {
    for (const mode of ["each", "daily", "both"]) {
      await resetDb();
      sent = [];
      await seedWeek();
      const keys = await makeKeys();
      const testEnv = makeEnv(keys, sent, {}, { CALL_EMAILS: mode, WEEKLY_SUMMARY: "on", WEEKLY_SUMMARY_DAY: "monday", DIGEST_TIME: "18:00", WORKER_URL: "https://hub.example.test" });
      const job = scheduledJobs(testEnv, () => null, () => MON_1805).find((j) => j.name === "weekly_summary");
      expect(await job?.run()).toBe("sent");
      expect(await job?.run()).toBe("taken");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.from).toEqual({ email: "calls@example.test", name: "Comms Hub" });
      expect(sent[0]!.subject).toBe("This week's calls: 7 calls");
    }
  });

  it("does nothing with the setting the tests pin (off)", async () => {
    await seedWeek();
    const keys = await makeKeys();
    const job = scheduledJobs(makeEnv(keys, sent), () => null, () => MON_1805).find((j) => j.name === "weekly_summary");
    expect(await job?.run()).toBe("off");
    expect(sent).toHaveLength(0);
  });
});
