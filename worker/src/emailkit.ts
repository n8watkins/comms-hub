// Building blocks for the owner's emails: table-based HTML with inline styles only (email clients
// strip <style>), at most 560px wide, system fonts. The only images are the brand icon and the button
// icons, served by this Worker; everything still reads with images off. Colors come from tokens.ts and
// are set on every element, so a mail app's dark mode recolors them predictably.
//
// Every value passed in here is untrusted text and is escaped by these helpers. The only links are the
// ones the Worker itself signed, the Hub's call history, and tel: links to checked E.164 numbers.
//
// The layout every call email shares, top to bottom:
//   1. Brand row: the line's icon and name (n8builds.dev), and the local time.
//   2. Flagged, when there are flags: the heading first, then a pill per flag.
//   3. What happened, with its length and cost.
//   4. Who called: name, caller type and organization, then the contact details once (Callback,
//      Called from when different, Email).
//   5. What it was about, then the next step. The two number actions (Block, Send to voicemail) sit
//      inside the next step, looking the same on every email, with a plain line on what each does.
//   6. Panels added by Google (a proposed time), the facts that were given, what is still missing.
//   7. Listen and Read transcript with their icons, then "Open in call history", then quiet links.

import { assistantNameCapitalized } from "./assistant";
import { FIELD_ICON, ICON_COLORS, NUMBER_ACTION_ICON, verdictIcon, type IconName } from "./icons";
import { BUTTON_ICON_SIZE, DETAIL_ICON_SIZE, ICON_SIZE, iconUrl, type Line } from "./lines";
import { TIME_ZONE } from "./limits";
import { FONT_STACK, LIGHT as C, RADIUS, TAP, TYPE } from "./tokens";

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const FONT = FONT_STACK;
/** Left and right padding inside the card. 20 px keeps a 262 px column on a 320 px phone. */
const PAD = 20;

// -- Time, length and cost ----------------------------------------------------------------------

// Made on first use: limits.ts imports this module, so TIME_ZONE may not be set yet while it loads.
let when: Intl.DateTimeFormat | null = null;

/** "Mon, Nov 30, 2:14 PM PST" in the owner's time zone, or "" when the time is unknown. */
export function formatLocalTime(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  when ??= new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  // Newer ICU puts a narrow no-break space before AM and PM; email clients show it badly. Every
  // space-like separator becomes a plain space.
  return when.format(new Date(ms)).replace(/\p{Zs}/gu, " ").replace(" at ", ", ");
}

/** "45 s", "3 min", "2 min 14 s". */
export function formatLength(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** Money is always dollars and cents: 17 cents is "$0.17", 250 cents is "$2.50". */
export const dollars = (cents: number): string => `$${(Math.round(Number.isFinite(cents) ? cents : 0) / 100).toFixed(2)}`;

/** Billed minutes: the length rounded up to a whole minute, at least one; null when the length is unknown. */
export function billedMinutes(durationSecs: number | null): number | null {
  if (durationSecs === null || !Number.isFinite(durationSecs)) return null;
  return Math.max(1, Math.ceil(durationSecs / 60));
}

/** "about $0.06" for the status panel; "" when the length is unknown. */
export function costShort(durationSecs: number | null, centsPerMinute: number): string {
  const minutes = billedMinutes(durationSecs);
  return minutes === null ? "" : `about ${dollars(minutes * centsPerMinute)}`;
}

// -- What happened ------------------------------------------------------------------------------

export type Tone = "neutral" | "ok" | "warn" | "danger";

export interface Outcome {
  /** Plain words: "Message taken", "Hazel ended the call early", "Voicemail". */
  text: string;
  tone: Tone;
}

export interface OutcomeInput {
  route: string | null;
  endedBy: string;
  silent: boolean;
  durationSecs: number | null;
  fallbackReason: string | null;
  screening: string | null;
  assistantName?: string;
  /** Which of the owner's phones took a call on the `human` route: "app" or "cell". */
  answeredBy?: string | null;
}

/** The fallback reason stored for a call from a number on the voicemail list. */
export const VOICEMAIL_LIST_REASON = "voicemail_list";

/**
 * How long the owner's phones rang before the call was answered or moved on (human-first routing), as
 * short parts for the meta line: "App rang 8 s", "Cell rang 20 s". Empty when no phone was rung.
 */
export function ringMeta(appRingSecs: number | null | undefined, cellRingSecs: number | null | undefined): string[] {
  const part = (who: string, secs: number | null | undefined): string => {
    const length = secs === null || secs === undefined ? "" : formatLength(secs);
    return length ? `${who} rang ${length}` : "";
  };
  return [part("App", appRingSecs), part("Cell", cellRingSecs)].filter((p) => p !== "");
}

/**
 * A call that timed out after at least this long hit the assistant's 6-minute cap (a little slack for
 * how the length is measured); a shorter one ended on silence.
 */
const TIME_LIMIT_SECS = 6 * 60 - 15;

/** What happened on the call, in a few plain words, and how much it should stand out. */
export function outcomeFor(input: OutcomeInput): Outcome {
  const name = assistantNameCapitalized(input.assistantName);
  if (input.route === "voicemail") {
    const reason = input.fallbackReason ?? "";
    if (reason === VOICEMAIL_LIST_REASON) return { text: "Voicemail: on your voicemail list", tone: "neutral" };
    if (reason === "daily_limit") return { text: "Voicemail: daily spending limit reached", tone: "warn" };
    if (reason === "monthly_limit") return { text: "Voicemail: monthly spending limit reached", tone: "warn" };
    if (reason === "open_calls_limit") return { text: `Voicemail: ${name} was on too many calls`, tone: "warn" };
    if (reason === "limit_unavailable") return { text: "Voicemail: spending could not be checked", tone: "warn" };
    if (reason !== "") return { text: `Voicemail: ${name} could not start`, tone: "warn" };
    if (input.screening === "flagged") return { text: "Voicemail: flagged as likely spam", tone: "warn" };
    return { text: "Voicemail", tone: "neutral" };
  }
  if (input.route === "blocked") return { text: "Blocked, never answered", tone: "neutral" };
  if (input.route === "human") {
    const where = input.answeredBy === "app" ? " on the app" : input.answeredBy === "cell" ? " on your cell" : "";
    return { text: `You answered${where}`, tone: "ok" };
  }
  if (input.silent) return { text: "No one spoke", tone: "neutral" };
  switch (input.endedBy) {
    case "assistant_ended_early":
      return { text: `${name} ended the call early`, tone: "danger" };
    case "message_taken":
      return { text: "Message taken", tone: "ok" };
    case "caller_hung_up":
      return { text: "Caller hung up", tone: "neutral" };
    case "timed_out":
      return input.durationSecs !== null && input.durationSecs >= TIME_LIMIT_SECS
        ? { text: "Hit the time limit", tone: "warn" }
        : { text: "Ended after silence", tone: "neutral" };
    default:
      return { text: `${name} answered`, tone: "neutral" };
  }
}

/**
 * The plain sentence for a call where nobody spoke: who ended it and why, so the owner never wonders
 * whether something went wrong.
 */
export function silentWords(endedBy: string, assistantVar?: string): string {
  const name = assistantNameCapitalized(assistantVar);
  if (endedBy === "caller_hung_up") return `${name} answered and greeted the caller, who hung up without saying anything.`;
  return `${name} answered and greeted the caller, heard nothing back, and ended the call.`;
}

/** Keeps the last two words of a phrase together, so a wrap never leaves one word alone. */
export function noOrphan(escaped: string): string {
  return escaped.replace(/ (\S+)$/, "&nbsp;$1");
}

/** Joins parts with a middle dot; each part stays on one line, so a wrap happens only between parts. */
export function joinNoWrap(parts: string[]): string {
  return parts
    .filter((p) => p !== "")
    .map((p) => `<span style="white-space:nowrap">${escapeHtml(p)}</span>`)
    .join(" &middot; ");
}

const TONE_PANEL: Record<Tone, { bg: string; fg: string }> = {
  neutral: { bg: C.soft, fg: C.ink },
  ok: { bg: C.soft, fg: C.ok },
  warn: { bg: C.warnSoft, fg: C.warnInk },
  danger: { bg: C.dangerSoft, fg: C.dangerInk },
};

// -- Pieces -------------------------------------------------------------------------------------

/**
 * The brand: the line's icon (the tile, which reads on white and on Gmail's dark recoloring alike; see
 * lines.ts) and its name in the normal ink. With images blocked the icon cell is empty and the name
 * still identifies the line.
 */
export function brandMark(line: Line | null, assetOrigin: string | null | undefined): string {
  const src = line?.icon ? iconUrl(assetOrigin, line.icon.email) : null;
  const icon = src
    ? `<td width="${ICON_SIZE}" valign="middle" style="width:${ICON_SIZE}px;padding:0 8px 0 0"><img src="${escapeHtml(src)}" width="${ICON_SIZE}" height="${ICON_SIZE}" alt="" style="display:block;width:${ICON_SIZE}px;height:${ICON_SIZE}px;border:0"></td>`
    : "";
  const name = line ? line.name : "All lines";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${icon}<td valign="middle" style="font-family:${FONT};font-size:${TYPE.small}px;line-height:24px;font-weight:700;color:${C.ink};white-space:nowrap">${escapeHtml(name)}</td></tr></table>`;
}

export type FlagLevel = "block" | "care" | "info";

export interface FlagItem {
  label: string;
  level: FlagLevel;
}

const FLAG_ORDER: FlagLevel[] = ["block", "care", "info"];

/** Most serious first. */
export function sortFlags<T extends { level: FlagLevel }>(items: T[]): T[] {
  return [...items].sort((a, b) => FLAG_ORDER.indexOf(a.level) - FLAG_ORDER.indexOf(b.level));
}

/**
 * The tone of the Flagged block: violet when any flag needs care (a crisis or official call is never
 * treated as one to block), red when any flag is block-worthy, amber for notes only.
 */
export function flagTone(items: FlagItem[]): "danger" | "care" | "warn" {
  if (items.some((f) => f.level === "care")) return "care";
  if (items.some((f) => f.level === "block")) return "danger";
  return "warn";
}

const FLAG_STYLE: Record<FlagLevel, string> = {
  // Filled for flags that change what to do, outlined for the rest, so the level reads without color.
  block: `background:${C.danger};color:${C.onDanger};border:1px solid ${C.danger}`,
  care: `background:${C.care};color:${C.onCare};border:1px solid ${C.care}`,
  info: `background:${C.card};color:${C.ink};border:1px solid #aab2c0`,
};

export interface StripInput {
  /** The line the call came in on; null for an email about every line. */
  line: Line | null;
  assetOrigin?: string | null;
  /** formatLocalTime output, or "". */
  time: string;
  outcome: Outcome;
  /** Short facts under the outcome: "48 s call", "about $0.06". */
  meta: string[];
  /** The call's flags; when there are any, "Flagged" comes before everything else under the brand. */
  flags?: FlagItem[];
}

/** Every flag as a pill, most serious first: filled for block and care flags, outlined for notes. */
export function flagPills(items: FlagItem[]): string {
  return sortFlags(items)
    .map((p) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 10px;border-radius:999px;${FLAG_STYLE[p.level]};font-size:${TYPE.meta}px;font-weight:700;line-height:18px;white-space:nowrap">${escapeHtml(p.label)}</span>`)
    .join("");
}

/** "Flagged" as the heading of its own block, then every flag as a pill on the same footing. */
export function flagBlock(items: FlagItem[]): string {
  if (items.length === 0) return "";
  const c = PANEL[flagTone(items)];
  const pills = flagPills(items);
  return `<tr><td style="padding:14px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${c.bg}" style="background:${c.bg};border-radius:${RADIUS.control}px;padding:12px 14px 8px;font-family:${FONT}"><div style="font-size:18px;line-height:24px;font-weight:800;color:${c.ink}">Flagged</div><div style="margin-top:8px;line-height:0;font-size:0">${pills}</div></td></tr></table></td></tr>`;
}

/** The top of every email: the brand and time, then Flagged (if any), then what happened with its length and cost. */
export function strip(s: StripInput): string {
  const tone = TONE_PANEL[s.outcome.tone];
  const weight = s.outcome.tone === "neutral" ? 600 : 700;
  const meta = s.meta.filter((m) => m !== "");
  const metaHtml = meta.length > 0 ? `<div style="font-size:${TYPE.meta}px;line-height:18px;color:${C.ink2};margin-top:2px">${joinNoWrap(meta)}</div>` : "";
  const flagged = flagBlock(s.flags ?? []);
  // The time may break between the day and the clock, so the brand row fits a 320 px phone.
  const time = s.time.replace(/^(.*?, \w+ \d+,) (.*)$/, "$1\n$2").split("\n").map((p) => `<span style="white-space:nowrap">${escapeHtml(p)}</span>`).join(" ");
  return `<tr><td style="padding:${PAD}px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle">${brandMark(s.line, s.assetOrigin)}</td><td valign="middle" align="right" style="font-family:${FONT};font-size:${TYPE.meta}px;line-height:18px;color:${C.ink2};padding-left:8px">${time}</td></tr></table></td></tr>
${flagged}
<tr><td style="padding:${flagged ? 10 : 14}px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${tone.bg}" style="background:${tone.bg};border-radius:${RADIUS.control}px;padding:10px 14px;font-family:${FONT}"><div style="font-size:${TYPE.small + 1}px;line-height:22px;font-weight:${weight};color:${tone.fg}">${noOrphan(escapeHtml(s.outcome.text))}</div>${metaHtml}</td></tr></table></td></tr>`;
}

/**
 * The heading of one line's part of an email about several lines: the line's icon and name, with a short count
 * beside it ("3 calls"), above a rule, so the owner sees at a glance which business the calls below belong to.
 */
export function lineSection(line: Line, assetOrigin: string | null | undefined, count: string): string {
  return `<tr><td style="padding:26px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-bottom:1px solid ${C.line}"><tr><td valign="middle" style="padding:0 0 8px">${brandMark(line, assetOrigin)}</td><td valign="middle" align="right" style="padding:0 0 8px 8px;font-family:${FONT};font-size:${TYPE.meta}px;line-height:18px;color:${C.ink2};white-space:nowrap">${escapeHtml(count)}</td></tr></table></td></tr>`;
}

/** Who called: the name, then a line per detail (each line wraps only between its parts). */
export function identity(name: string, lines: string[][]): string {
  const sub = lines
    .filter((parts) => parts.some((p) => p !== ""))
    .map((parts) => `<div style="font-size:${TYPE.small}px;line-height:22px;color:${C.ink2}">${joinNoWrap(parts)}</div>`)
    .join("");
  return `<tr><td style="padding:18px ${PAD}px 0;font-family:${FONT}"><div style="font-size:${TYPE.name}px;line-height:28px;font-weight:700;color:${C.ink};overflow-wrap:break-word">${escapeHtml(name)}</div>${sub}</td></tr>`;
}

/** The color of the carrier's verdict: green when verified, amber when not, the quiet ink otherwise. */
export function verificationColor(words: string): string {
  if (words === "Number verified by carrier") return C.ok;
  if (words === "Not verified") return C.warnInk;
  return C.ink2;
}

// -- Icons --------------------------------------------------------------------------------------------

/** The gap between an icon and its words. */
const ICON_GAP = 6;

/**
 * An email icon: one of the PNG files rendered from icons.ts, served by this Worker, inline with the text
 * and nudged down so its middle sits on the text's middle. "" without an origin (the words still say it).
 */
export function iconImg(assetOrigin: string | null | undefined, name: IconName, color: keyof typeof ICON_COLORS, size: number, gap = ICON_GAP): string {
  const src = iconUrl(assetOrigin, `icon-${name}-${color}.png`);
  if (!src) return "";
  const drop = Math.round(size / 4);
  return `<img src="${escapeHtml(src)}" width="${size}" height="${size}" alt="" style="display:inline-block;width:${size}px;height:${size}px;border:0;vertical-align:-${drop}px;margin-right:${gap}px">`;
}

/** The muted icon beside a field label ("Callback", "Role", ...), or "" for a field that has none. */
function labelIcon(assetOrigin: string | null | undefined, label: string): string {
  const name = FIELD_ICON[label];
  return name ? iconImg(assetOrigin, name, "gray", DETAIL_ICON_SIZE) : "";
}

/** Labels line up: a field without an icon is indented by an icon's width when the others have one. */
const LABEL_INDENT = DETAIL_ICON_SIZE + ICON_GAP;
/** The label column: wide enough for the icon and "Hiring company" on one line. */
const LABEL_W = 128;

/** Whether a table of these labels shows icons: only with the Worker's origin, and only when one has an icon. */
function tableHasIcons(assetOrigin: string | null | undefined, labels: string[]): boolean {
  return iconUrl(assetOrigin, "x") !== null && labels.some((l) => FIELD_ICON[l] !== undefined);
}

/** A field label cell. In a table with icons the column is wider and a label without one is indented. */
function labelCell(assetOrigin: string | null | undefined, label: string, top: string, withIcons: boolean): string {
  const icon = withIcons ? labelIcon(assetOrigin, label) : "";
  const indented = withIcons && !icon;
  const indent = indented ? `padding-left:${LABEL_INDENT}px;` : "";
  // The column keeps one width wherever icons can show, so the contact and fact values line up. A cell's
  // width does not include its padding, so an indented label gives the indent back.
  const width = (iconUrl(assetOrigin, "x") ? LABEL_W : 104) - (indented ? LABEL_INDENT : 0);
  return `<td valign="top" width="${width}" style="width:${width}px;${top}font-family:${FONT};font-size:${TYPE.label}px;line-height:22px;color:${C.ink2};white-space:nowrap;${indent}">${icon}${escapeHtml(label)}</td>`;
}

/**
 * The carrier's verdict, in its color, after its shield (a check only when fully verified). The shield
 * and the words sit in two cells, so on a narrow phone the words wrap under themselves, not the shield.
 */
function verdictHtml(words: string, assetOrigin: string | null | undefined): string {
  const style = `font-family:${FONT};font-size:${TYPE.meta}px;line-height:18px;font-weight:600;color:${verificationColor(words)}`;
  const src = iconUrl(assetOrigin, `icon-${verdictIcon(words)}-gray.png`);
  if (!src) return `<div style="${style}">${escapeHtml(words)}</div>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="top" width="19" style="width:19px;padding-top:2px"><img src="${escapeHtml(src)}" width="14" height="14" alt="" style="display:block;width:14px;height:14px;border:0"></td><td valign="top" style="${style}">${escapeHtml(words)}</td></tr></table>`;
}

/** The carrier's verdict on its own line, for when the number itself is the heading. */
export function verificationLine(words: string, assetOrigin?: string | null): string {
  if (!words) return "";
  return `<tr><td style="padding:2px ${PAD}px 0">${verdictHtml(words, assetOrigin)}</td></tr>`;
}

/** An email address that may break only at the @, never mid-word. */
function emailHtml(value: string): string {
  const at = value.indexOf("@");
  return at > 0 ? `${escapeHtml(value.slice(0, at))}<wbr>${escapeHtml(value.slice(at))}` : escapeHtml(value);
}

/**
 * Whose contact the number is, and what the caller said, for the owner's eyes only; when the two names
 * disagree, a mild outlined note (never a flag).
 */
export function contactMatchRows(m: { matches: string; said: string; differs: boolean }, differsLabel: string, assetOrigin?: string | null): string {
  if (!m.matches) return "";
  const style = `font-family:${FONT};font-size:${TYPE.label}px;line-height:22px;color:${C.ink2}`;
  const lines = [`<div>${escapeHtml(m.matches)}</div>`, m.said ? `<div>${escapeHtml(m.said)}</div>` : ""].join("");
  const note = m.differs
    ? `<div style="margin-top:6px"><span style="display:inline-block;padding:2px 10px;border:1px solid #aab2c0;border-radius:999px;font-size:${TYPE.meta}px;line-height:18px;font-weight:600;color:${C.ink}">${escapeHtml(differsLabel)}</span></div>`
    : "";
  // The person icon in its own cell, so a long name wraps under the words, not under the icon.
  const src = iconUrl(assetOrigin, "icon-contact-gray.png");
  const inner = src
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="top" width="${LABEL_INDENT}" style="width:${LABEL_INDENT}px;padding-top:3px"><img src="${escapeHtml(src)}" width="${DETAIL_ICON_SIZE}" height="${DETAIL_ICON_SIZE}" alt="" style="display:block;width:${DETAIL_ICON_SIZE}px;height:${DETAIL_ICON_SIZE}px;border:0"></td><td valign="top" style="${style}">${lines}${note}</td></tr></table>`
    : `<div style="${style}">${lines}${note}</div>`;
  return `<tr><td style="padding:6px ${PAD}px 0">${inner}</td></tr>`;
}

/** A labeled contact detail. `tel` (E.164) makes the value a tap-to-call link; `note` sits under it. */
export interface ContactRow {
  label: string;
  value: string;
  tel?: string | null;
  note?: string | null;
}

const E164 = /^\+[1-9]\d{6,14}$/;

/** The contact details, once, right under the name: Callback, Called from, Email. Nothing when there are none. */
export function contactTable(rows: ContactRow[], assetOrigin?: string | null): string {
  const shown = rows.filter((r) => r.value !== "");
  if (shown.length === 0) return "";
  const withIcons = tableHasIcons(assetOrigin, shown.map((r) => r.label));
  const body = shown
    .map((r) => {
      const value = r.tel && E164.test(r.tel)
        ? `<a href="tel:${escapeHtml(r.tel)}" style="color:${C.action};text-decoration:none;font-weight:600;white-space:nowrap">${escapeHtml(r.value)}</a>`
        : r.value.includes("@")
          ? emailHtml(r.value)
          : escapeHtml(r.value);
      const note = r.note ? verdictHtml(r.note, assetOrigin) : "";
      // break-word, not anywhere: a value breaks at a space or the @ first, mid-word only as a last resort.
      return `<tr>${labelCell(assetOrigin, r.label, "padding:3px 12px 3px 0;", withIcons)}<td valign="top" style="padding:3px 0;font-family:${FONT};font-size:${TYPE.small}px;line-height:22px;color:${C.ink};overflow-wrap:break-word;word-break:normal">${value}${note}</td></tr>`;
    })
    .join("");
  return `<tr><td style="padding:10px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table></td></tr>`;
}

export function paragraph(text: string): string {
  return `<tr><td style="padding:14px ${PAD}px 0;font-family:${FONT};font-size:${TYPE.body}px;line-height:24px;color:${C.ink}">${noOrphan(escapeHtml(text))}</td></tr>`;
}

/** A short quiet note right under a paragraph: "Spoken in Spanish, translated". Nothing for "". */
export function noteLine(text: string): string {
  if (!text) return "";
  return `<tr><td style="padding:4px ${PAD}px 0;font-family:${FONT};font-size:${TYPE.meta}px;line-height:18px;font-weight:600;color:${C.ink2}">${noOrphan(escapeHtml(text))}</td></tr>`;
}

export interface Button {
  label: string;
  href: string;
  /** "primary": filled blue. "danger": filled red. "secondary": outlined. */
  tone: "primary" | "danger" | "secondary";
  /** An icon shown before the label (Listen, Read transcript, Call back); needs the Worker's origin. */
  icon?: "listen" | "transcript" | "phone";
}

/** Where the button icons come from; set per email by the caller of `mediaButtons`. */
export interface IconSource {
  assetOrigin?: string | null;
}

function buttonIcon(b: Button, assetOrigin: string | null | undefined): string {
  if (!b.icon) return "";
  return iconImg(assetOrigin, b.icon, b.tone === "secondary" ? "blue" : "white", BUTTON_ICON_SIZE, 8);
}

function buttonHtml(b: Button, assetOrigin?: string | null): string {
  const look =
    b.tone === "primary"
      ? `background:${C.action};color:${C.onAction};border:2px solid ${C.action}`
      : b.tone === "danger"
        ? `background:${C.danger};color:${C.onDanger};border:2px solid ${C.danger}`
        : `background:${C.card};color:${C.action};border:2px solid #b9c6da`;
  // 12 + 20 + 12 + 2 x 2 = 48 px tall: a comfortable tap target in every tone.
  return `<a href="${escapeHtml(b.href)}" style="display:block;${look};border-radius:${RADIUS.control}px;padding:12px 10px;font-family:${FONT};font-size:${TYPE.small}px;line-height:20px;font-weight:700;text-align:center;text-decoration:none;white-space:nowrap">${buttonIcon(b, assetOrigin)}${escapeHtml(b.label)}</a>`;
}

/** A block with a short title: the next step (with its actions), what is still missing, a voicemail. */
export type PanelTone = "neutral" | "warn" | "danger" | "care";

const PANEL: Record<PanelTone, { bg: string; ink: string }> = {
  neutral: { bg: C.soft, ink: C.ink },
  warn: { bg: C.warnSoft, ink: C.warnInk },
  danger: { bg: C.dangerSoft, ink: C.dangerInk },
  care: { bg: C.careSoft, ink: C.careInk },
};

const BUTTON_GAP = 10;

/** The narrowest a Listen or Read transcript button gets: its icon and label on one line, with padding. */
const PAIR_MIN = 160;

/**
 * Buttons side by side at equal width (or one at full width), as a bare table. The button's color and
 * border sit on its cell, so on the narrowest phones, where a label wraps onto two lines, both buttons
 * stay the same height.
 */
function buttonRow(items: Button[], assetOrigin?: string | null): string {
  if (items.length === 1 && items[0]) return buttonHtml(items[0], assetOrigin);
  const cells = items
    .map((b, i) => {
      const filled = b.tone !== "secondary";
      const bg = b.tone === "primary" ? C.action : b.tone === "danger" ? C.danger : C.card;
      const border = b.tone === "primary" ? C.action : b.tone === "danger" ? C.danger : "#b9c6da";
      const fg = filled ? C.onAction : C.action;
      const gap = i > 0 ? `<td width="${BUTTON_GAP}" style="width:${BUTTON_GAP}px;font-size:0;line-height:0">&nbsp;</td>` : "";
      return `${gap}<td width="50%" valign="middle" bgcolor="${bg}" style="background:${bg};border:2px solid ${border};border-radius:${RADIUS.control}px"><a href="${escapeHtml(b.href)}" style="display:block;padding:12px 8px;font-family:${FONT};font-size:${TYPE.small}px;line-height:20px;font-weight:700;text-align:center;text-decoration:none;color:${fg}">${buttonIcon(b, assetOrigin)}${escapeHtml(b.label)}</a></td>`;
    })
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;border-collapse:separate"><tr>${cells}</tr></table>`;
}

/**
 * A panel with a short title. `action` is the action that belongs to it: one button at full width, or
 * a pair at equal width (Confirm and Decline on a proposed time). `afterHtml` comes last inside the
 * panel (the number actions inside the next step). `titleIcon` puts a muted detail icon before the title
 * (the transcript icon on a voicemail's "What they said"); it needs the Worker's origin.
 */
export function panel(
  title: string,
  innerHtml: string,
  tone: PanelTone,
  action?: Button | Button[] | null,
  afterHtml = "",
  assetOrigin?: string | null,
  titleIcon?: IconName,
): string {
  const c = PANEL[tone];
  const actions = action ? (Array.isArray(action) ? action : [action]) : [];
  const actionHtml = actions.length > 0 ? `<div style="margin-top:12px">${actions.length === 1 && actions[0] ? buttonHtml(actions[0], assetOrigin) : buttonRow(actions, assetOrigin)}</div>` : "";
  // The title carries the tone; the words stay in the main ink so a long next step reads calmly.
  const body = tone === "warn" ? c.ink : C.ink;
  // Long words (a spelled-out address, a run of digits) wrap inside the panel instead of widening it.
  const inner = innerHtml ? `<div style="font-size:${TYPE.body}px;line-height:24px;color:${body};margin-top:4px;overflow-wrap:break-word;word-break:normal">${innerHtml}</div>` : "";
  const icon = titleIcon ? iconImg(assetOrigin, titleIcon, "gray", DETAIL_ICON_SIZE) : "";
  return `<tr><td style="padding:16px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${c.bg}" style="background:${c.bg};border-radius:${RADIUS.control}px;padding:12px 14px 14px;font-family:${FONT};color:${body}"><div style="font-size:${TYPE.meta}px;line-height:18px;font-weight:700;color:${c.ink}">${icon}${escapeHtml(title)}</div>${inner}${actionHtml}${afterHtml}</td></tr></table></td></tr>`;
}

// -- The two number actions -------------------------------------------------------------------------

/** One of the two things the owner can do about a number, with the plain line saying what it does. */
export interface NumberAction {
  kind: "block" | "unblock" | "voicemail" | "unvoicemail";
  label: string;
  href: string;
  /** A sentence that starts with the label: "Block rejects calls before anyone answers: no voicemail, no cost." */
  explain: string;
  /** The shorter form for the quiet links: "Block: never answered, no cost." Falls back to `explain`. */
  short?: string;
}

export const BLOCK_EXPLAIN = "Block rejects calls before anyone answers: no voicemail, no cost.";
export const BLOCK_SHORT = "Block: never answered, no cost.";

/** The explanation with its leading label in the main ink, so each line is easy to match to its button. */
function explainHtml(a: NumberAction): string {
  const text = noOrphan(escapeHtml(a.explain));
  const label = escapeHtml(a.label);
  return text.startsWith(label) ? `<span style="color:${C.ink};font-weight:600">${label}</span>${text.slice(label.length)}` : text;
}

/** The action's icon: red for Block, the action blue for the rest. */
function actionIcon(a: NumberAction, assetOrigin: string | null | undefined): string {
  return iconImg(assetOrigin, NUMBER_ACTION_ICON[a.kind], a.kind === "block" ? "red" : "blue", BUTTON_ICON_SIZE, 7);
}

const NUMBER_ACTION_LOOK: Record<NumberAction["kind"], string> = {
  block: `color:${C.danger};border:2px solid #e8b4ae`,
  unblock: `color:${C.action};border:2px solid #b9c6da`,
  voicemail: `color:${C.action};border:2px solid #b9c6da`,
  unvoicemail: `color:${C.action};border:2px solid #b9c6da`,
};

/**
 * Block and Send to voicemail (or their undo), as two outlined pills that keep their own width, then
 * one plain line for each. The same look and place on every call email; the pills wrap onto two lines
 * only on the narrowest phones.
 */
export function numberActionsHtml(actions: NumberAction[], divider = true, prominent = true, assetOrigin?: string | null): string {
  if (actions.length === 0) return "";
  if (!prominent) return quietNumberActions(actions, divider, assetOrigin);
  // 11 + 20 + 11 + 2 x 2 = 46 px tall, each with its icon (the ring with a slash, the voicemail reels).
  const pills = actions
    .map(
      (a) =>
        `<a href="${escapeHtml(a.href)}" style="display:inline-block;margin:0 8px 8px 0;background:${C.card};${NUMBER_ACTION_LOOK[a.kind]};border-radius:${RADIUS.control}px;padding:11px 13px;font-family:${FONT};font-size:${TYPE.label}px;line-height:20px;font-weight:700;text-decoration:none;white-space:nowrap">${actionIcon(a, assetOrigin)}${escapeHtml(a.label)}</a>`,
    )
    .join("");
  const lines = actions.map(explainHtml).join("<br>");
  const top = divider ? `margin-top:14px;padding-top:14px;border-top:1px solid ${C.line}` : "margin-top:10px";
  return `<div style="${top}"><div style="font-size:0;line-height:0">${pills}</div><div style="margin-top:2px;font-family:${FONT};font-size:${TYPE.meta}px;line-height:19px;color:${C.ink2}">${lines}</div></div>`;
}

/**
 * The same two actions on an ordinary call: two text links on one line (each still a 44 px tap target),
 * then the explanations as one quiet sentence pair. Same place as the buttons, much less weight.
 */
function quietNumberActions(actions: NumberAction[], divider: boolean, assetOrigin?: string | null): string {
  // The icon sits outside the underline: an image inside an underlined link gets a stray line under it.
  const links = actions
    .map(
      (a, i) =>
        `<span style="display:inline-block;margin-right:${i < actions.length - 1 ? 22 : 0}px;white-space:nowrap">${actionIcon(a, assetOrigin)}<a href="${escapeHtml(a.href)}" style="display:inline-block;padding:10px 0;font-family:${FONT};font-size:${TYPE.label}px;line-height:${TAP - 20}px;font-weight:700;color:${a.kind === "block" ? C.danger : C.action};text-decoration:underline">${escapeHtml(a.label)}</a></span>`,
    )
    .join("");
  const top = divider ? `margin-top:12px;padding-top:4px;border-top:1px solid ${C.line}` : "margin-top:2px";
  return `<div style="${top}"><div style="font-size:0;line-height:0">${links}</div><div style="font-family:${FONT};font-size:${TYPE.meta}px;line-height:19px;color:${C.ink2}">${noOrphan(escapeHtml(actions.map((a) => a.short ?? a.explain).join(" ")))}</div></div>`;
}

export function numberActionsText(actions: NumberAction[]): string[] {
  return actions.flatMap((a) => [`${a.label}: ${a.href}`, `(${a.explain})`]);
}

/** The next step, with the number actions inside it; "This number" when there is no step to suggest. */
export function nextStepPanel(text: string, actions: NumberAction[], tone: PanelTone = "neutral", prominent = true, assetOrigin?: string | null): string {
  if (!text && actions.length === 0) return "";
  // Without words above them, the actions need no divider.
  return panel(text ? "Next step" : "This number", text ? noOrphan(escapeHtml(text)) : "", tone, null, numberActionsHtml(actions, text !== "", prominent, assetOrigin));
}

/** Smaller secondary lines inside a panel, under its main text (details of a proposed time). */
export function minorLines(lines: string[]): string {
  const shown = lines.filter((l) => l !== "");
  if (shown.length === 0) return "";
  // No orphan glue here: these are short detail lines, and joining their last two words made a line
  // break early with room left ("About: ... at a" / "fintech client").
  return `<div style="margin-top:6px;font-size:${TYPE.small}px;line-height:22px;color:${C.ink2}">${shown.map((l) => escapeHtml(l)).join("<br>")}</div>`;
}

/** @deprecated name kept for other lanes: `box` is `panel` with the old tones. */
export function box(title: string, innerHtml: string, tone: "next" | "missing"): string {
  return panel(title, innerHtml, tone === "next" ? "neutral" : "warn");
}

/** Label and value rows. Rows with no value are left out; with no rows at all, nothing is shown. */
export function factsTable(rows: Array<[string, string]>, assetOrigin?: string | null): string {
  const given = rows.filter(([, value]) => value !== "" && value.toLowerCase() !== "not given");
  if (given.length === 0) return "";
  // A table whose fields have no icon (only "Wants") is not indented.
  const withIcons = tableHasIcons(assetOrigin, given.map(([label]) => label));
  const body = given
    .map(
      ([label, value], i) =>
        `<tr>${labelCell(assetOrigin, label, `padding:8px 12px 8px 0;${i === 0 ? "" : `border-top:1px solid ${C.line};`}`, withIcons)}<td valign="top" style="padding:8px 0;${i === 0 ? "" : `border-top:1px solid ${C.line};`}font-family:${FONT};font-size:${TYPE.small}px;line-height:22px;color:${C.ink};overflow-wrap:break-word;word-break:normal">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  return `<tr><td style="padding:12px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table></td></tr>`;
}

/** Listen and Read transcript, side by side at equal width (or one at full width), with their icons. */
export function actionPair(items: Button[], assetOrigin?: string | null): string {
  if (items.length === 0) return "";
  if (items.length === 1 && items[0]) return `<tr><td style="padding:16px ${PAD}px 0">${buttonHtml(items[0], assetOrigin)}</td></tr>`;
  // Two buttons that share the row at about half width each, but never get narrower than their icon
  // and label on one line: on the narrowest phones the second drops under the first, as Block and Send
  // to voicemail do, instead of wrapping "Read transcript" under its icon.
  const cells = items
    .map(
      (b, i) =>
        `<div style="display:inline-block;width:48.5%;min-width:${PAIR_MIN}px;vertical-align:top;margin-top:10px;${i === 0 ? "margin-right:3%" : ""}">${buttonHtml(b, assetOrigin)}</div>`,
    )
    .join("");
  return `<tr><td style="padding:6px ${PAD}px 0;font-size:0;line-height:0">${cells}</td></tr>`;
}

/** A quiet text link, still a full tap target (10 + 24 + 10 = 44 px). */
function quietA(label: string, href: string, color: string): string {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;padding:10px 0;font-size:${TYPE.label}px;line-height:${TAP - 20}px;font-weight:700;color:${color};text-decoration:underline">${escapeHtml(label)}</a>`;
}

function quietAnchor(label: string, href: string, color: string): string {
  return `<div>${quietA(label, href, color)}</div>`;
}

/** "Open in call history": the Hub's page for this call, or the signed call page without a Hub. */
export function historyLink(href: string | null): string {
  if (!href) return "";
  return `<tr><td style="padding:6px ${PAD}px 0;font-family:${FONT}">${quietAnchor("Open in call history", href, C.action)}</td></tr>`;
}

/** Optional steps such as Save contact, as quiet blue links; nothing when there are none. */
export function quietLinks(links: Array<{ label: string; href: string; icon?: IconName }>, assetOrigin?: string | null): string {
  if (links.length === 0) return "";
  // An icon sits outside the underline, as on the number actions.
  const items = links.map((l) => {
    const icon = l.icon ? iconImg(assetOrigin, l.icon, "blue", BUTTON_ICON_SIZE, 7) : "";
    return icon ? `<div style="white-space:nowrap">${icon}${quietA(l.label, l.href, C.action)}</div>` : quietAnchor(l.label, l.href, C.action);
  });
  return `<tr><td style="padding:0 ${PAD}px 0;font-family:${FONT}">${items.join("")}</td></tr>`;
}

/** Small notes at the bottom (a match by time, for example); nothing when there are none. */
export function footnote(lines: string[]): string {
  const text = lines.filter((l) => l !== "").map(escapeHtml).join("<br>");
  if (text === "") return "";
  return `<tr><td style="padding:14px ${PAD}px 0;font-family:${FONT};font-size:${TYPE.meta}px;line-height:19px;color:${C.ink2}">${text}</td></tr>`;
}

/** Padding after the preheader, so the inbox preview does not run on into the email's first words. */
const PREHEADER_PAD = "&#847;&zwnj;&nbsp;".repeat(80);

/** Wraps rows in the page: a pale background, one white card at most 560px wide. */
export function shell(title: string, preheader: string, rowsHtml: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${C.page}" bgcolor="${C.page}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.page}">${escapeHtml(preheader)}${PREHEADER_PAD}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}"><tr><td align="center" style="padding:12px 8px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.card}" style="width:100%;max-width:560px;background:${C.card};border-radius:${RADIUS.card}px;border:1px solid ${C.line}">
${rowsHtml}
<tr><td style="padding:0 0 ${PAD}px;font-size:0;line-height:0">&nbsp;</td></tr>
</table></td></tr></table></body></html>`;
}
