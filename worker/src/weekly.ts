// The weekly summary, "This week's calls" (WEEKLY_SUMMARY "on"). Requested by the owner on 2026-12-13
// as the quiet alternative to an email per call: "daily / weekly summaries".
//
// It is independent of CALL_EMAILS (each, daily or both all work) and sent by the same cron job as the
// daily list, with the same sender, the same email kit and escaping, and the same links into the Hub.
//
// When: on WEEKLY_SUMMARY_DAY (default Monday), on the first cron run at or after DIGEST_TIME, Los
// Angeles time. A run that is late (any time before midnight) still sends it.
//
// What it covers: the seven Los Angeles calendar days before the send day, midnight to midnight. On a
// Monday that is the previous Monday to Sunday. The send day itself is never in it, so its calls are on
// the next summary. Boundaries are local midnights, so a week with a daylight saving change is 167 or
// 169 hours long and no call is missed or counted twice. The week before it is the comparison.
//
// Once only: the week is claimed in D1 first, in the daily list's table (call_digests, no migration)
// under the key "week-<send day>", with the daily list's rules: a doubled or overlapping run sends
// nothing twice, a failed send releases the claim and the next run tries again, a claim left by a run
// that died is retaken after two minutes. A week without calls is marked done and sends nothing, as a
// day without calls does for the daily list. The daily list ignores the "week-" rows.

import { assistantNameCapitalized } from "./assistant";
import { CALL_COLUMNS, type CallRow } from "./calls";
import { byLine, claimDigest, commonLine, digestItem, type DigestCall, type DigestItem } from "./digest";
import { billedMinutes, dollars, escapeHtml, flagPills, flagTone, formatLocalTime, historyLink, lineSection, minorLines, noOrphan, panel, shell, strip, type Outcome, type PanelTone } from "./emailkit";
import { lineOfCall, loadLines } from "./lines";
import { lookupContact } from "./google/contacts";
import { workerOrigin } from "./google/bookings";
import { localClock, localMidnightUtc } from "./limits";
import { EMAIL_LINK_TTL_SECONDS, buildCallLink, hubCallUrl } from "./links";
import { clock } from "./ring";
import type { Email } from "./summaryemail";

type Log = (event: string, data?: Record<string, unknown>) => void;

export const DEFAULT_WEEKLY_DAY = "monday";
/** The most people one summary shows; the rest are counted in a line at the end. */
export const WEEKLY_MAX_PEOPLE = 30;
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** WEEKLY_SUMMARY as set: only "on" turns it on. Anything else is off, logged when it was not empty or "off". */
export function readWeeklySummary(value: string | null | undefined, log?: Log): boolean {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "on") return true;
  if (v !== "" && v !== "off") log?.("config_error", { invalid: "WEEKLY_SUMMARY" });
  return false;
}

/** WEEKLY_SUMMARY_DAY as a weekday number (0 is Sunday); anything unusable is Monday, logged. */
export function readWeeklyDay(value: string | null | undefined, log?: Log): number {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "") return DAYS.indexOf(DEFAULT_WEEKLY_DAY);
  const found = DAYS.findIndex((d) => d === v || d.slice(0, 3) === v);
  if (found >= 0) return found;
  log?.("config_error", { invalid: "WEEKLY_SUMMARY_DAY" });
  return DAYS.indexOf(DEFAULT_WEEKLY_DAY);
}

// -- The week -------------------------------------------------------------------------------------

export interface WeekBounds {
  /** The send day, "2026-12-14". */
  sendDayKey: string;
  /** The week covered: from this instant (inclusive) to `endIso` (exclusive). */
  startIso: string;
  endIso: string;
  /** The week before it, for the comparison: its start; it ends where the covered week starts. */
  prevStartIso: string;
  /** "Dec 7 to Dec 13": the first and last day covered. */
  label: string;
}

function shiftDay(dayKey: string, days: number): { year: number; month: number; day: number } {
  const [y = 0, m = 1, d = 1] = dayKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/** The weekday number (0 is Sunday) of a Los Angeles calendar day key. */
export function weekdayOf(dayKey: string): number {
  const [y = 0, m = 1, d = 1] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The week the summary sent on this Los Angeles day covers. */
export function weekBounds(sendDayKey: string): WeekBounds {
  const at = (days: number): string => {
    const p = shiftDay(sendDayKey, days);
    return new Date(localMidnightUtc(p.year, p.month, p.day)).toISOString();
  };
  const first = shiftDay(sendDayKey, -7);
  const last = shiftDay(sendDayKey, -1);
  const name = (p: { month: number; day: number }): string => `${MONTHS[p.month - 1]} ${p.day}`;
  return { sendDayKey, startIso: at(-7), endIso: at(0), prevStartIso: at(-14), label: `${name(first)} to ${name(last)}` };
}

// -- The numbers ----------------------------------------------------------------------------------

export interface WeekStats {
  calls: number;
  answeredByYou: number;
  byAssistant: number;
  voicemails: number;
  blocked: number;
  flaggedAsSpam: number;
  meetingsProposed: number;
  meetingsConfirmed: number;
  /** Estimated cents for the answered assistant calls. */
  cents: number;
}

const INCOMING = "route IS NOT NULL AND (direction IS NULL OR direction = 'incoming')";

export async function weekStats(db: D1Database, startIso: string, endIso: string, centsPerMinute: number): Promise<WeekStats> {
  const [row, durations, proposed, confirmed] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS calls,
           COALESCE(SUM(route = 'human'), 0) AS human, COALESCE(SUM(route = 'assistant'), 0) AS assistant,
           COALESCE(SUM(route = 'voicemail'), 0) AS voicemail, COALESCE(SUM(route = 'blocked'), 0) AS blocked,
           COALESCE(SUM(screening = 'flagged'), 0) AS flagged
         FROM calls WHERE received_at >= ?1 AND received_at < ?2 AND ${INCOMING}`,
      )
      .bind(startIso, endIso)
      .first<{ calls: number; human: number; assistant: number; voicemail: number; blocked: number; flagged: number }>(),
    db
      .prepare(`SELECT duration_secs FROM calls WHERE received_at >= ?1 AND received_at < ?2 AND ${INCOMING} AND route = 'assistant' AND answered_at IS NOT NULL`)
      .bind(startIso, endIso)
      .all<{ duration_secs: number | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE created_at >= ?1 AND created_at < ?2 AND status <> 'interview'").bind(startIso, endIso).first<number>("n"),
    db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed' AND decided_at >= ?1 AND decided_at < ?2").bind(startIso, endIso).first<number>("n"),
  ]);
  const minutes = durations.results.reduce((sum, r) => sum + (billedMinutes(r.duration_secs) ?? 0), 0);
  return {
    calls: row?.calls ?? 0,
    answeredByYou: row?.human ?? 0,
    byAssistant: row?.assistant ?? 0,
    voicemails: row?.voicemail ?? 0,
    blocked: row?.blocked ?? 0,
    flaggedAsSpam: row?.flagged ?? 0,
    meetingsProposed: proposed ?? 0,
    meetingsConfirmed: confirmed ?? 0,
    cents: minutes * centsPerMinute,
  };
}

// -- The email ------------------------------------------------------------------------------------

export interface WeeklyPerson {
  /** The latest call from this number, as the daily list shows a call. */
  item: DigestItem;
  /** Calls from this number in the week. */
  count: number;
  /** No call from this number before the week. */
  isNew: boolean;
}

export interface WeeklyEmailInput {
  week: WeekBounds;
  stats: WeekStats;
  previous: WeekStats;
  /** Most recent caller first. */
  people: WeeklyPerson[];
  /** People beyond the ones listed. */
  morePeople?: number;
  /** New callers among everyone who called, listed or not; counted from the list when not given. */
  newCallers?: number;
  now: Date;
  assistantName?: string;
  assetOrigin?: string | null;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The totals as label and value; a row with nothing this week and nothing last week is left out. */
export function totalsRows(s: WeekStats, p: WeekStats, assistantName?: string): Array<{ label: string; value: string }> {
  const name = assistantNameCapitalized(assistantName);
  const row = (label: string, now: number, before: number, always = false): { label: string; value: string } | null =>
    now === 0 && before === 0 && !always ? null : { label, value: `${now} (last week ${before})` };
  const rows = [
    row("Calls", s.calls, p.calls, true),
    row("Answered by you", s.answeredByYou, p.answeredByYou),
    row(`Taken by ${name}`, s.byAssistant, p.byAssistant),
    row("Voicemails", s.voicemails, p.voicemails),
    row("Blocked", s.blocked, p.blocked),
    row("Flagged as likely spam", s.flaggedAsSpam, p.flaggedAsSpam),
    row("Meetings proposed", s.meetingsProposed, p.meetingsProposed),
    row("Meetings confirmed", s.meetingsConfirmed, p.meetingsConfirmed),
  ];
  return rows.filter((r): r is { label: string; value: string } => r !== null);
}

function personTone(p: WeeklyPerson): PanelTone {
  return p.item.flags.length > 0 ? flagTone(p.item.flags) : "neutral";
}

function callsAndTime(p: WeeklyPerson): string {
  return [plural(p.count, "call", "calls"), p.item.time ? `latest ${p.item.time}` : ""].filter((x) => x !== "").join(" · ");
}

/** The "This week's calls" email. */
export function composeWeeklyEmail(input: WeeklyEmailInput): Email {
  const { week, stats, people } = input;
  const rows = totalsRows(stats, input.previous, input.assistantName);
  const newCallers = input.newCallers ?? people.filter((p) => p.isNew).length;
  const line = commonLine(people.map((p) => p.item));
  const totalPeople = people.length + (input.morePeople ?? 0);
  const subject = `This week's calls: ${plural(stats.calls, "call", "calls")}`;
  const outcome: Outcome = { text: plural(stats.calls, "call", "calls"), tone: "neutral" };
  const meta = [week.label, stats.cents > 0 ? `about ${dollars(stats.cents)} in all` : ""];
  const moreText = input.morePeople ? `And ${plural(input.morePeople, "more caller", "more callers")}: see the call history.` : "";

  const totalsHtml = rows.map((r) => `${escapeHtml(r.label)}: <strong>${escapeHtml(r.value)}</strong>`).join("<br>");
  const personHtml = (p: WeeklyPerson): string => {
    const pills = p.item.flags.length > 0 ? `<div style="margin:6px 0 2px;line-height:0;font-size:0">${flagPills(p.item.flags)}</div>` : "";
    const summary = p.item.summary ? `<br>${noOrphan(escapeHtml(p.item.summary))}` : "";
    const inner = pills + `<strong>${noOrphan(escapeHtml(p.item.who))}</strong>` + summary + minorLines([p.item.translation]);
    const title = [p.isNew ? "New caller" : "", callsAndTime(p)].filter((x) => x !== "").join(" · ");
    return panel(title, inner, personTone(p), null, "", input.assetOrigin) + historyLink(p.item.href);
  };
  // One line: the people as one list, as before lines existed. Several: a section per line (by each person's
  // latest call), its icon at the top.
  const groups = line ? [{ line, items: people.map((p) => ({ ...p, line: p.item.line })) }] : byLine(people.map((p) => ({ ...p, line: p.item.line })));
  const sectionCount = (n: number): string => plural(n, "caller", "callers");
  const body = [
    strip({ line, assetOrigin: input.assetOrigin, time: formatLocalTime(input.now.toISOString()), outcome, meta }),
    panel("Totals", totalsHtml, "neutral", null, "", input.assetOrigin),
    ...groups.flatMap((g) => [line ? "" : lineSection(g.line, input.assetOrigin, sectionCount(g.items.length)), ...g.items.map(personHtml)]),
    moreText ? panel("More", noOrphan(escapeHtml(moreText)), "neutral") : "",
  ]
    .filter((r) => r !== "")
    .join("\n");

  const text = [
    [line ? line.name : "All lines", formatLocalTime(input.now.toISOString())].filter((x) => x !== "").join(", "),
    `This week's calls: ${week.label}.${stats.cents > 0 ? ` About ${dollars(stats.cents)} in all.` : ""}`,
    "",
    ...rows.map((r) => `${r.label}: ${r.value}`),
    "",
    `People who called (${totalPeople}${newCallers > 0 ? `, ${newCallers} new` : ""}), most recent first:`,
    ...groups.flatMap((g) => [
      ...(line ? [] : ["", `== ${g.line.name}: ${sectionCount(g.items.length)} ==`]),
      ...g.items.flatMap((p) =>
        [
          "",
          `${p.item.who}${p.isNew ? " (new caller)" : ""}`,
          callsAndTime(p).replace(" · ", ", "),
          p.item.flags.length > 0 ? `FLAGGED: ${p.item.flags.map((f) => f.label).join(", ")}` : "",
          p.item.summary,
          p.item.translation,
          p.item.href ? `Open in call history: ${p.item.href}` : "",
        ].filter((l, n) => n === 0 || l !== ""),
      ),
    ]),
    moreText ? `\n${moreText}` : "",
    "",
  ].join("\n");

  const preheader = [
    `${plural(stats.calls, "call", "calls")}, ${week.label}.`,
    newCallers > 0 ? `${plural(newCallers, "new caller", "new callers")}.` : "",
    people.slice(0, 3).map((p) => p.item.who).join(", "),
  ]
    .filter((x) => x !== "")
    .join(" ");
  return { subject, text, html: shell(subject, preheader, body) };
}

// -- The cron job ---------------------------------------------------------------------------------

export interface WeeklyDeps {
  db: D1Database;
  send: (email: Email) => Promise<void>;
  /** WEEKLY_SUMMARY, WEEKLY_SUMMARY_DAY and DIGEST_TIME as set. */
  weeklySummary?: string;
  weeklyDay?: string;
  digestTime?: string;
  linkSecret: string;
  workerUrl?: string;
  hubUrl?: string;
  assistantName?: string;
  centsPerMinute: number;
  log: Log;
}

export type WeeklyOutcome = "off" | "not_due" | "taken" | "empty" | "sent";

type PersonRow = CallRow & { summary_json: string | null; n: number; earlier: number };

function parseSummary(json: string | null): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Sends the week's summary once, on the first cron run at or after DIGEST_TIME on WEEKLY_SUMMARY_DAY.
 * Throws only when the email fails (after releasing the claim), so the cron logs it and the next run
 * tries again.
 */
export async function runWeeklySummary(deps: WeeklyDeps, now: Date = new Date()): Promise<WeeklyOutcome> {
  if (!readWeeklySummary(deps.weeklySummary, deps.log)) return "off";
  const day = readWeeklyDay(deps.weeklyDay, deps.log);
  const due = clock(deps.digestTime, "18:00", "DIGEST_TIME", deps.log);
  const { dayKey, minutes } = localClock(now);
  if (weekdayOf(dayKey) !== day || minutes < due) return "not_due";
  const key = `week-${dayKey}`;
  if (!(await claimDigest(deps.db, key, now))) return "taken";

  const db = deps.db;
  let sent = false;
  try {
    const week = weekBounds(dayKey);
    const done = (n: number) =>
      db
        .prepare("UPDATE call_digests SET sent_at = ?2, window_start = ?3, window_end = ?4, call_count = ?5 WHERE day_key = ?1")
        .bind(key, new Date().toISOString(), week.startIso, week.endIso, n)
        .run();
    const [stats, previous] = await Promise.all([
      weekStats(db, week.startIso, week.endIso, deps.centsPerMinute),
      weekStats(db, week.prevStartIso, week.startIso, deps.centsPerMinute),
    ]);
    if (stats.calls === 0) {
      await done(0);
      deps.log("weekly_summary", { week: key, outcome: "empty" });
      return "empty";
    }

    const [latest, peopleCount] = await Promise.all([
      db
        .prepare(
          `WITH w AS (
             SELECT ${CALL_COLUMNS},
               (SELECT i.summary_json FROM insights i WHERE i.call_session_id = calls.call_session_id ORDER BY i.received_at DESC LIMIT 1) AS summary_json,
               ROW_NUMBER() OVER (PARTITION BY COALESCE(from_number, '') ORDER BY received_at DESC) AS rn,
               COUNT(*) OVER (PARTITION BY COALESCE(from_number, '')) AS n,
               EXISTS (SELECT 1 FROM calls c2 WHERE c2.from_number = calls.from_number AND c2.received_at < ?1 AND c2.route IS NOT NULL AND (c2.direction IS NULL OR c2.direction = 'incoming')) AS earlier
             FROM calls WHERE received_at >= ?1 AND received_at < ?2 AND ${INCOMING}
           )
           SELECT * FROM w WHERE rn = 1 ORDER BY received_at DESC LIMIT ?3`,
        )
        .bind(week.startIso, week.endIso, WEEKLY_MAX_PEOPLE)
        .all<PersonRow>(),
      db
        .prepare(
          `SELECT COUNT(DISTINCT COALESCE(from_number, '')) AS n,
             COUNT(DISTINCT CASE WHEN from_number IS NOT NULL AND NOT EXISTS (SELECT 1 FROM calls c2 WHERE c2.from_number = calls.from_number AND c2.received_at < ?1 AND c2.route IS NOT NULL AND (c2.direction IS NULL OR c2.direction = 'incoming')) THEN from_number END) AS fresh
           FROM calls WHERE received_at >= ?1 AND received_at < ?2 AND ${INCOMING}`,
        )
        .bind(week.startIso, week.endIso)
        .first<{ n: number; fresh: number }>(),
    ]);

    const origin = workerOrigin(deps.workerUrl);
    const lines = await loadLines(db, deps.log);
    const people: WeeklyPerson[] = [];
    for (const row of latest.results) {
      const from = row.from_number;
      const contactName = from ? ((await lookupContact(db, from).catch(() => null))?.display_name ?? null) : null;
      const href = hubCallUrl(deps.hubUrl, row.call_session_id) ?? (origin ? await buildCallLink(origin, deps.linkSecret, "view", row.call_session_id, EMAIL_LINK_TTL_SECONDS) : null);
      const call: DigestCall = { call: row, summary: parseSummary(row.summary_json), contactName, href, line: lineOfCall(lines, row) };
      // The send day is the list's own day and no call is on it, so every call time carries its weekday.
      const item = digestItem(call, { listDayKey: dayKey, centsPerMinute: deps.centsPerMinute, assistantName: deps.assistantName });
      people.push({ item, count: row.n, isNew: from !== null && row.earlier === 0 });
    }
    const morePeople = Math.max(0, (peopleCount?.n ?? 0) - people.length);
    await deps.send(composeWeeklyEmail({ week, stats, previous, people, morePeople, newCallers: peopleCount?.fresh, now, assistantName: deps.assistantName, assetOrigin: origin }));
    sent = true;
    await done(stats.calls);
    deps.log("weekly_summary", { week: key, outcome: "sent", calls: stats.calls });
    return "sent";
  } catch (error) {
    if (!sent) await db.prepare("UPDATE call_digests SET claimed_at = NULL WHERE day_key = ?1 AND sent_at IS NULL").bind(key).run();
    throw error;
  }
}
