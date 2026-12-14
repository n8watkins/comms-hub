// The daily list of calls, "Today's calls" (CALL_EMAILS "daily" or "both").
//
// CALL_EMAILS decides how the owner hears about calls:
//   each   one email per assistant call and per voicemail (insights.ts, voicemail.ts), as before. The default.
//   daily  no email per call, except a flagged one (a red, block-worthy flag, or a crisis or official call:
//          needsEmailNow in summaryemail.ts), which still goes out at once. One list a day instead.
//   both   the email per call and the daily list.
//
// The list is sent by the cron job (every 15 minutes) on its first run at or after DIGEST_TIME, Los
// Angeles time. The day is claimed in D1 first (call_digests, migration 0011), so a doubled or
// overlapping run sends nothing twice, and a run that comes late (any time before midnight) still sends
// it. A failed send releases the claim and the next run tries again; a claim left behind by a run that
// died is retaken after two minutes. A day with no calls is marked done and sends nothing.
//
// The list covers every incoming call received since the end of the previous list (at most seven days
// back; 24 hours before the first one), up to ten minutes before the run, so a call that has just ended
// has its summary by the time it is listed; anything later is on the next day's list.
//
// It is built with the email kit (emailkit.ts) like every other email: the brand row, what happened
// ("3 calls"), then one panel per call in the order they came in, each with "Open in call history".

import { assistantNameCapitalized } from "./assistant";
import { CALL_COLUMNS, type CallRow } from "./calls";
import {
  billedMinutes,
  costShort,
  dollars,
  escapeHtml,
  flagPills,
  flagTone,
  formatLength,
  formatLocalTime,
  historyLink,
  lineSection,
  minorLines,
  noOrphan,
  outcomeFor,
  panel,
  shell,
  silentWords,
  strip,
  type FlagItem,
  type Outcome,
  type PanelTone,
} from "./emailkit";
import { lookupContact } from "./google/contacts";
import { workerOrigin } from "./google/bookings";
import { BUILTIN_DEFAULT_LINE, lineOfCall, loadLines, type Line } from "./lines";
import { EMAIL_LINK_TTL_SECONDS, buildCallLink, hubCallUrl } from "./links";
import { TIME_ZONE, localClock } from "./limits";
import { formatCallerName, formatPhone } from "./phone";
import { clock } from "./ring";
import { clean } from "./summary";
import { fitWords, flagItems, isSilent, type Email } from "./summaryemail";
import { normalizeSummary, translationNote, type SummaryFields } from "./summaryfields";
import { voicemailTranscriptOf } from "./transcribe";

export type CallEmails = "each" | "daily" | "both";

type Log = (event: string, data?: Record<string, unknown>) => void;

/** CALL_EMAILS as set; anything else is "each" (today's behavior), logged when it was not empty. */
export function readCallEmails(value: string | null | undefined, log?: Log): CallEmails {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "daily" || v === "both" || v === "each") return v;
  if (v !== "") log?.("config_error", { invalid: "CALL_EMAILS" });
  return "each";
}

/** Whether a call gets its own email now: always, except in "daily" mode, where only one that needs it at once does. */
export function emailsEachCall(mode: CallEmails, needsNow: boolean): boolean {
  return mode !== "daily" || needsNow;
}

export const DEFAULT_DIGEST_TIME = "18:00";
/** Calls in the last ten minutes wait for the next list, so each listed call has its summary. */
export const DIGEST_SETTLE_MS = 10 * 60 * 1000;
/** The list never reaches further back than this, however long ago the previous one went out. */
export const DIGEST_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Without a previous list, the first one covers the last 24 hours. */
export const DIGEST_FIRST_WINDOW_MS = 24 * 60 * 60 * 1000;
/** A claim older than this without a send was abandoned (the run died) and may be taken again. */
export const DIGEST_CLAIM_TTL_MS = 2 * 60 * 1000;
/** The most calls one list shows; the rest are counted in a line at the end. */
export const DIGEST_MAX_CALLS = 60;

// -- One call on the list --------------------------------------------------------------------------

export interface DigestCall {
  call: CallRow;
  /** The stored summary (insights.summary_json), parsed; null when the call has none. */
  summary: Record<string, unknown> | null;
  /** The owner's Google contact name for the number, when it is in the contacts. */
  contactName: string | null;
  /** The call in the Hub, or its signed call page; null when neither can be linked. */
  href: string | null;
  /** The line the call came in on; read from the row against the built-in default line when missing. */
  line?: Line;
}

/** What the list shows for one call. */
export interface DigestItem {
  /** "2:14 PM", or "Mon 2:14 PM" for a call on an earlier day than the list. */
  time: string;
  who: string;
  outcome: Outcome;
  /** The length and, for an assistant call, its estimated cost: "3 min call", "about $0.17". */
  meta: string[];
  flags: FlagItem[];
  /** One line: the gist, a voicemail's first words, or what happened on a silent call; may be "". */
  summary: string;
  /** "Spoken in Spanish, translated", or "". */
  translation: string;
  href: string | null;
  /** The line the call came in on. */
  line: Line;
  /** Estimated cents for an assistant call, 0 otherwise. */
  cents: number;
}

let clockFormat: Intl.DateTimeFormat | null = null;
let weekdayFormat: Intl.DateTimeFormat | null = null;

/** "2:14 PM" in the owner's time zone; "Mon 2:14 PM" when the call is not on the list's own day. */
export function shortTime(iso: string | null, listDayKey: string): string {
  const ms = Date.parse(iso ?? "");
  if (Number.isNaN(ms)) return "";
  clockFormat ??= new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" });
  weekdayFormat ??= new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short" });
  const date = new Date(ms);
  const time = clockFormat.format(date).replace(/\p{Zs}/gu, " ");
  return localClock(date).dayKey === listDayKey ? time : `${weekdayFormat.format(date)} ${time}`;
}

const SUMMARY_MAX = 160;

/** Builds the list's view of one call. Pure: everything comes from the arguments. */
export function digestItem(d: DigestCall, opts: { listDayKey: string; centsPerMinute: number; assistantName?: string }): DigestItem {
  const { call } = d;
  const f: SummaryFields | null = d.summary ? normalizeSummary(d.summary) : null;
  const silent = f !== null && isSilent(f);
  const number = formatPhone(call.from_number);
  const contact = (d.contactName ?? "").trim();
  const idName = formatCallerName(clean(call.caller_name, 100));
  const who = (silent ? contact : f?.callerName || contact || idName) || number || "Unknown caller";
  const isVoicemail = call.route === "voicemail";
  const duration = isVoicemail ? call.recording_secs : (call.duration_secs ?? call.recording_secs);
  const outcome = outcomeFor({
    route: call.route,
    endedBy: f?.endedBy ?? "",
    silent,
    durationSecs: duration,
    fallbackReason: call.fallback_reason,
    screening: call.screening,
    assistantName: opts.assistantName,
    answeredBy: call.answered_by,
  });
  const length = formatLength(duration);
  // Only an answered assistant call is estimated, as in the spending limit (limits.ts).
  const billed = call.route === "assistant" && call.answered_at ? billedMinutes(call.duration_secs) : null;
  const cents = billed === null ? 0 : billed * opts.centsPerMinute;
  const meta = [length ? `${length} ${isVoicemail ? "message" : "call"}` : "", billed === null ? "" : costShort(call.duration_secs, opts.centsPerMinute)].filter((m) => m !== "");

  let summary = "";
  if (silent) summary = silentWords(f?.endedBy ?? "", opts.assistantName);
  else if (f?.gist) summary = fitWords(f.gist, SUMMARY_MAX) || f.gist.slice(0, SUMMARY_MAX);
  else if (isVoicemail) {
    const t = voicemailTranscriptOf(call);
    const words = t?.status === "ready" ? clean(t.text, 2000) : "";
    if (words) summary = `"${fitWords(words, SUMMARY_MAX - 2) || words.slice(0, SUMMARY_MAX - 2)}"`;
  } else if (call.route === "human") {
    summary = `You took this call yourself, so there is no summary from ${assistantNameCapitalized(opts.assistantName)}.`;
  }

  return {
    time: shortTime(call.started_at ?? call.received_at, opts.listDayKey),
    who,
    outcome,
    meta,
    flags: f && !silent ? flagItems(f) : [],
    summary,
    translation: silent ? "" : translationNote(f),
    href: d.href,
    line: d.line ?? lineOfCall([BUILTIN_DEFAULT_LINE], call),
    cents,
  };
}

// -- The email --------------------------------------------------------------------------------------

export interface DigestEmailInput {
  items: DigestItem[];
  /** Calls received in the window beyond the ones listed (more than DIGEST_MAX_CALLS). */
  more?: number;
  /** When the list was made, and where its window starts. */
  now: Date;
  windowStart: string;
  assetOrigin?: string | null;
}

/** One line for every call, or null ("All lines") when they came in on different lines. */
export function commonLine(items: Array<{ line: Line }>): Line | null {
  const ids = new Set(items.map((i) => i.line.id));
  return ids.size === 1 ? (items[0]?.line ?? null) : null;
}

/**
 * Items grouped by line, in the order the lines are listed (the default line first, then by position), each group
 * keeping the items' own order. For an email about several lines: one section per line.
 */
export function byLine<T extends { line: Line }>(items: T[]): Array<{ line: Line; items: T[] }> {
  const groups = new Map<string, { line: Line; items: T[] }>();
  for (const item of items) {
    const group = groups.get(item.line.id) ?? { line: item.line, items: [] };
    group.items.push(item);
    groups.set(item.line.id, group);
  }
  return [...groups.values()].sort((a, b) => Number(b.line.isDefault) - Number(a.line.isDefault) || a.line.position - b.line.position || a.line.id.localeCompare(b.line.id));
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The panel's color: the flag tone (red, violet or amber), as on a call email's Flagged block; plain otherwise. */
function itemTone(item: DigestItem): PanelTone {
  return item.flags.length > 0 ? flagTone(item.flags) : "neutral";
}

function itemHtml(item: DigestItem, assetOrigin: string | null | undefined): string {
  const pills = item.flags.length > 0 ? `<div style="margin:6px 0 2px;line-height:0;font-size:0">${flagPills(item.flags)}</div>` : "";
  const name = `<strong>${noOrphan(escapeHtml(item.who))}</strong>`;
  const summary = item.summary ? `<br>${noOrphan(escapeHtml(item.summary))}` : "";
  const inner = pills + name + summary + minorLines([item.meta.join(" · "), item.translation]);
  return panel([item.time, item.outcome.text].filter((p) => p !== "").join(" · "), inner, itemTone(item), null, "", assetOrigin) + historyLink(item.href);
}

/** The "Today's calls" email. */
export function composeDigestEmail(input: DigestEmailInput): Email {
  const { items } = input;
  const total = items.length + (input.more ?? 0);
  const flagged = items.filter((i) => i.flags.some((f) => f.level !== "info")).length;
  const line = commonLine(items);
  const cents = items.reduce((sum, i) => sum + i.cents, 0);
  const since = formatLocalTime(input.windowStart);
  const subject = `Today's calls: ${plural(total, "call", "calls")}${flagged > 0 ? `, ${flagged} flagged` : ""}`;
  const outcome: Outcome = { text: plural(total, "call", "calls"), tone: "neutral" };
  const meta = [since ? `Since ${since}` : "", cents > 0 ? `about ${dollars(cents)} in all` : ""];
  const moreText = input.more ? `And ${plural(input.more, "more call", "more calls")}: see the call history.` : "";

  // One line: the calls as one list, as before lines existed. Several: a section per line, its icon at the top.
  const groups = line ? [{ line, items }] : byLine(items);
  const sectionCount = (n: number): string => plural(n, "call", "calls");
  const rows = [
    strip({ line, assetOrigin: input.assetOrigin, time: formatLocalTime(input.now.toISOString()), outcome, meta }),
    ...groups.flatMap((g) => [line ? "" : lineSection(g.line, input.assetOrigin, sectionCount(g.items.length)), ...g.items.map((i) => itemHtml(i, input.assetOrigin))]),
    moreText ? panel("More", noOrphan(escapeHtml(moreText)), "neutral") : "",
  ]
    .filter((r) => r !== "")
    .join("\n");

  const itemText = (i: DigestItem): string[] =>
    [
      "",
      [i.time, i.outcome.text].filter((p) => p !== "").join(". "),
      i.who,
      i.meta.join(", "),
      i.flags.length > 0 ? `FLAGGED: ${i.flags.map((f) => f.label).join(", ")}` : "",
      i.summary,
      i.translation,
      i.href ? `Open in call history: ${i.href}` : "",
    ].filter((l, n) => n === 0 || l !== "");
  const text = [
    [line ? line.name : "All lines", formatLocalTime(input.now.toISOString())].filter((x) => x !== "").join(", "),
    `Today's calls: ${plural(total, "call", "calls")}${since ? ` since ${since}` : ""}.${cents > 0 ? ` About ${dollars(cents)} in all.` : ""}`,
    ...groups.flatMap((g) => [...(line ? [] : ["", `== ${g.line.name}: ${sectionCount(g.items.length)} ==`]), ...g.items.flatMap(itemText)]),
    moreText ? `\n${moreText}` : "",
    "",
  ].join("\n");

  const names = items.slice(0, 3).map((i) => i.who).join(", ");
  const preheader = [`${line ? line.name : "All lines"}.`, `${plural(total, "call", "calls")}${flagged > 0 ? `, ${flagged} flagged` : ""}.`, names].filter((p) => p !== "").join(" ");
  return { subject, text, html: shell(subject, preheader, rows) };
}

// -- The cron job -----------------------------------------------------------------------------------

export interface DigestDeps {
  db: D1Database;
  send: (email: Email) => Promise<void>;
  /** CALL_EMAILS and DIGEST_TIME as set. */
  callEmails?: string;
  digestTime?: string;
  linkSecret: string;
  /** WORKER_URL: the brand icons and the signed call page links (the cron job has no request origin). */
  workerUrl?: string;
  /** HUB_URL: "Open in call history" goes to the Hub when set. */
  hubUrl?: string;
  assistantName?: string;
  centsPerMinute: number;
  log: Log;
}

export type DigestOutcome = "off" | "not_due" | "taken" | "empty" | "sent";

type DigestRow = CallRow & { summary_json: string | null };

/** Claims the day's list. Exactly one run gets true; a released or abandoned claim may be taken again. */
export async function claimDigest(db: D1Database, dayKey: string, now: Date): Promise<boolean> {
  const inserted = await db.prepare("INSERT OR IGNORE INTO call_digests (day_key, claimed_at) VALUES (?1, ?2)").bind(dayKey, now.toISOString()).run();
  if (inserted.meta.changes === 1) return true;
  const stale = new Date(now.getTime() - DIGEST_CLAIM_TTL_MS).toISOString();
  const retaken = await db
    .prepare("UPDATE call_digests SET claimed_at = ?2 WHERE day_key = ?1 AND sent_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?3)")
    .bind(dayKey, now.toISOString(), stale)
    .run();
  return retaken.meta.changes === 1;
}

/** Where this list starts: the end of the previous one, at most DIGEST_LOOKBACK_MS back; 24 hours for the first. */
async function windowStartFor(db: D1Database, dayKey: string, windowEnd: Date): Promise<string> {
  const previous = await db
    .prepare("SELECT window_end FROM call_digests WHERE day_key <> ?1 AND day_key NOT LIKE 'week-%' AND sent_at IS NOT NULL AND window_end IS NOT NULL ORDER BY window_end DESC LIMIT 1")
    .bind(dayKey)
    .first<string>("window_end");
  const floor = new Date(windowEnd.getTime() - DIGEST_LOOKBACK_MS).toISOString();
  if (!previous) return new Date(windowEnd.getTime() - DIGEST_FIRST_WINDOW_MS).toISOString();
  return previous > floor ? previous : floor;
}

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
 * Sends the day's list once, on the first cron run at or after DIGEST_TIME. Throws only when the email
 * fails (after releasing the claim), so the cron logs it and the next run tries again.
 */
export async function runDailyDigest(deps: DigestDeps, now: Date = new Date()): Promise<DigestOutcome> {
  const mode = readCallEmails(deps.callEmails, deps.log);
  if (mode === "each") return "off";
  const due = clock(deps.digestTime, DEFAULT_DIGEST_TIME, "DIGEST_TIME", deps.log);
  const { dayKey, minutes } = localClock(now);
  if (minutes < due) return "not_due";
  if (!(await claimDigest(deps.db, dayKey, now))) return "taken";

  const db = deps.db;
  let sent = false;
  try {
    const windowEnd = new Date(now.getTime() - DIGEST_SETTLE_MS);
    const windowStart = await windowStartFor(db, dayKey, windowEnd);
    const where = "received_at > ?1 AND received_at <= ?2 AND route IS NOT NULL AND (direction IS NULL OR direction = 'incoming')";
    const [rows, count] = await Promise.all([
      db
        .prepare(
          `SELECT ${CALL_COLUMNS},
             (SELECT i.summary_json FROM insights i WHERE i.call_session_id = calls.call_session_id ORDER BY i.received_at DESC LIMIT 1) AS summary_json
           FROM calls WHERE ${where} ORDER BY received_at ASC LIMIT ?3`,
        )
        .bind(windowStart, windowEnd.toISOString(), DIGEST_MAX_CALLS)
        .all<DigestRow>(),
      db.prepare(`SELECT COUNT(*) AS n FROM calls WHERE ${where}`).bind(windowStart, windowEnd.toISOString()).first<number>("n"),
    ]);
    const done = (n: number) =>
      db
        .prepare("UPDATE call_digests SET sent_at = ?2, window_start = ?3, window_end = ?4, call_count = ?5 WHERE day_key = ?1")
        .bind(dayKey, new Date().toISOString(), windowStart, windowEnd.toISOString(), n)
        .run();

    if (rows.results.length === 0) {
      await done(0);
      deps.log("digest", { day: dayKey, outcome: "empty" });
      return "empty";
    }

    const origin = workerOrigin(deps.workerUrl);
    const lines = await loadLines(db, deps.log);
    const contacts = new Map<string, string | null>();
    const items: DigestItem[] = [];
    for (const row of rows.results) {
      const from = row.from_number;
      if (from && !contacts.has(from)) contacts.set(from, (await lookupContact(db, from).catch(() => null))?.display_name ?? null);
      const href =
        hubCallUrl(deps.hubUrl, row.call_session_id) ?? (origin ? await buildCallLink(origin, deps.linkSecret, "view", row.call_session_id, EMAIL_LINK_TTL_SECONDS) : null);
      items.push(
        digestItem(
          { call: row, summary: parseSummary(row.summary_json), contactName: from ? (contacts.get(from) ?? null) : null, href, line: lineOfCall(lines, row) },
          { listDayKey: dayKey, centsPerMinute: deps.centsPerMinute, assistantName: deps.assistantName },
        ),
      );
    }
    const total = Math.max(count ?? 0, items.length);
    await deps.send(composeDigestEmail({ items, more: total - items.length, now, windowStart, assetOrigin: origin }));
    sent = true;
    await done(total);
    deps.log("digest", { day: dayKey, outcome: "sent", calls: total });
    return "sent";
  } catch (error) {
    // Nothing went out (or the send failed): release the day so the next run tries again. Once the email
    // went out, the claim is kept even if marking it done failed, so the list is not sent twice at once.
    if (!sent) await db.prepare("UPDATE call_digests SET claimed_at = NULL WHERE day_key = ?1 AND sent_at IS NULL").bind(dayKey).run();
    throw error;
  }
}
