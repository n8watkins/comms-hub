// Building blocks for the owner's emails: table-based HTML with inline styles only (email clients
// strip <style>), at most 560px wide, system fonts. The only image is the line icon, served by this
// Worker; everything still reads with images off. Colors come from tokens.ts and are set on every
// element, so a mail app's dark mode inverts them predictably.
//
// Every value passed in here is untrusted text and is escaped by these helpers. The only links are the
// ones the Worker itself signed.
//
// The layout every call email shares, top to bottom:
//   1. Status strip: line chip and time, then one panel with what happened and its length and cost.
//   2. Who called: name, then caller type and organization, then the number.
//   3. Flags, when there are any.
//   4. What it was about, then the next step with the action that goes with it.
//   5. Facts that were given (never "not given" rows), then what is still missing when that helps.
//   6. Listen and Read transcript, then the quiet Block link when blocking is not the main action.

import { assistantNameCapitalized } from "./assistant";
import { ICON_SIZE, iconUrl, type Line } from "./lines";
import { TIME_ZONE } from "./limits";
import { FONT_STACK, LIGHT as C, RADIUS, TAP, TYPE } from "./tokens";

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const FONT = FONT_STACK;
/** Left and right padding inside the card. 20 px keeps a 304 px column on a 360 px phone. */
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

export const dollars = (cents: number): string => (cents < 100 ? `${Math.round(cents)} cents` : `$${(cents / 100).toFixed(2)}`);

/** Billed minutes: the length rounded up to a whole minute, at least one; null when the length is unknown. */
export function billedMinutes(durationSecs: number | null): number | null {
  if (durationSecs === null || !Number.isFinite(durationSecs)) return null;
  return Math.max(1, Math.ceil(durationSecs / 60));
}

/** "about 6 cents" for the status strip; "" when the length is unknown. */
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
    if (reason === "daily_limit") return { text: "Voicemail: daily spending limit reached", tone: "warn" };
    if (reason === "monthly_limit") return { text: "Voicemail: monthly spending limit reached", tone: "warn" };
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
 * The line chip: the line's color and name, with its icon when there is one. With images blocked the
 * icon cell keeps its size on the chip's own color, and the name still identifies the line.
 */
export function lineChip(line: Line, assetOrigin: string | null | undefined): string {
  const src = line.icon ? iconUrl(assetOrigin, line.icon.x2) : null;
  const icon = src
    ? `<td width="${ICON_SIZE}" style="width:${ICON_SIZE}px;padding:0 8px 0 0"><img src="${escapeHtml(src)}" width="${ICON_SIZE}" height="${ICON_SIZE}" alt="" style="display:block;width:${ICON_SIZE}px;height:${ICON_SIZE}px;border:0;border-radius:5px"></td>`
    : "";
  const pad = src ? "4px 11px 4px 4px" : "4px 11px";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tr><td bgcolor="${line.chipBg}" style="background:${line.chipBg};border-radius:8px;padding:${pad}"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${icon}<td style="font-family:${FONT};font-size:${TYPE.meta}px;line-height:20px;font-weight:700;color:${line.chipFg};white-space:nowrap">${escapeHtml(line.name)}</td></tr></table></td></tr></table>`;
}

/** A neutral chip for emails about every line at once (the spending limit). */
function allLinesChip(): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate"><tr><td bgcolor="${C.soft}" style="background:${C.soft};border:1px solid ${C.line};border-radius:8px;padding:3px 10px;font-family:${FONT};font-size:${TYPE.meta}px;line-height:20px;font-weight:700;color:${C.ink};white-space:nowrap">All lines</td></tr></table>`;
}

export interface StripInput {
  /** The line the call came in on; null for an email about every line. */
  line: Line | null;
  assetOrigin?: string | null;
  /** formatLocalTime output, or "". */
  time: string;
  outcome: Outcome;
  /** Short facts under the outcome: "48 s call", "about 6 cents". */
  meta: string[];
}

/** The top of every email: which line and when, then what happened with its length and cost. */
export function strip(s: StripInput): string {
  const tone = TONE_PANEL[s.outcome.tone];
  const weight = s.outcome.tone === "neutral" ? 600 : 700;
  const meta = s.meta.filter((m) => m !== "");
  const metaHtml = meta.length > 0 ? `<div style="font-size:${TYPE.meta}px;line-height:18px;color:${C.ink2};margin-top:2px">${joinNoWrap(meta)}</div>` : "";
  return `<tr><td style="padding:${PAD}px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle">${s.line ? lineChip(s.line, s.assetOrigin) : allLinesChip()}</td><td valign="middle" align="right" style="font-family:${FONT};font-size:${TYPE.meta}px;line-height:18px;color:${C.ink2};white-space:nowrap;padding-left:8px">${escapeHtml(s.time)}</td></tr></table></td></tr>
<tr><td style="padding:12px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${tone.bg}" style="background:${tone.bg};border-radius:${RADIUS.control}px;padding:10px 14px;font-family:${FONT}"><div style="font-size:${TYPE.small + 1}px;line-height:22px;font-weight:${weight};color:${tone.fg}">${noOrphan(escapeHtml(s.outcome.text))}</div>${metaHtml}</td></tr></table></td></tr>`;
}

/** Who called: the name, then a line per detail (each line wraps only between its parts). */
export function identity(name: string, lines: string[][]): string {
  const sub = lines
    .filter((parts) => parts.some((p) => p !== ""))
    .map((parts) => `<div style="font-size:${TYPE.small}px;line-height:22px;color:${C.ink2}">${joinNoWrap(parts)}</div>`)
    .join("");
  return `<tr><td style="padding:18px ${PAD}px 0;font-family:${FONT}"><div style="font-size:${TYPE.name}px;line-height:28px;font-weight:700;color:${C.ink};overflow-wrap:anywhere">${escapeHtml(name)}</div>${sub}</td></tr>`;
}

export type FlagLevel = "block" | "care" | "info";

export interface FlagItem {
  label: string;
  level: FlagLevel;
}

const FLAG_STYLE: Record<FlagLevel, string> = {
  // Filled for flags that change what to do, outlined for the rest, so the level reads without color.
  block: `background:${C.danger};color:${C.onDanger};border:1px solid ${C.danger}`,
  care: `background:${C.care};color:${C.onCare};border:1px solid ${C.care}`,
  info: `background:${C.card};color:${C.ink};border:1px solid #aab2c0`,
};

/** "Flagged" on its own line, then every flag as a pill on the same footing, most serious first. */
export function flags(items: FlagItem[]): string {
  if (items.length === 0) return "";
  const order: FlagLevel[] = ["block", "care", "info"];
  const sorted = [...items].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  const pills = sorted
    .map((p) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 10px;border-radius:999px;${FLAG_STYLE[p.level]};font-size:${TYPE.meta}px;font-weight:700;line-height:18px;white-space:nowrap">${escapeHtml(p.label)}</span>`)
    .join("");
  return `<tr><td style="padding:14px ${PAD}px 0;font-family:${FONT}"><div style="font-size:${TYPE.meta}px;line-height:18px;font-weight:700;color:${C.ink2};margin:0 0 6px">Flagged</div><div style="line-height:0;font-size:0">${pills}</div></td></tr>`;
}

export function paragraph(text: string): string {
  return `<tr><td style="padding:14px ${PAD}px 0;font-family:${FONT};font-size:${TYPE.body}px;line-height:24px;color:${C.ink}">${noOrphan(escapeHtml(text))}</td></tr>`;
}

export interface Button {
  label: string;
  href: string;
  /** "primary": filled blue. "danger": filled red, for Block. "secondary": outlined. */
  tone: "primary" | "danger" | "secondary";
}

function buttonHtml(b: Button): string {
  const look =
    b.tone === "primary"
      ? `background:${C.action};color:${C.onAction};border:2px solid ${C.action}`
      : b.tone === "danger"
        ? `background:${C.danger};color:${C.onDanger};border:2px solid ${C.danger}`
        : `background:${C.card};color:${C.action};border:2px solid #b9c6da`;
  // 12 + 20 + 12 + 2 x 2 = 48 px tall: a comfortable tap target in every tone.
  return `<a href="${escapeHtml(b.href)}" style="display:block;${look};border-radius:${RADIUS.control}px;padding:12px 10px;font-family:${FONT};font-size:${TYPE.small}px;line-height:20px;font-weight:700;text-align:center;text-decoration:none;white-space:nowrap">${escapeHtml(b.label)}</a>`;
}

/** A block with a short title: the next step (with its action), what is still missing, a voicemail. */
export type PanelTone = "neutral" | "warn" | "danger" | "care";

const PANEL: Record<PanelTone, { bg: string; ink: string }> = {
  neutral: { bg: C.soft, ink: C.ink },
  warn: { bg: C.warnSoft, ink: C.warnInk },
  danger: { bg: C.dangerSoft, ink: C.dangerInk },
  care: { bg: C.careSoft, ink: C.careInk },
};

/** Buttons side by side at equal width (or one at full width), as a bare table. */
function buttonRow(items: Button[]): string {
  const cells = items
    .map((b, i) => `<td width="${Math.floor(100 / items.length)}%" valign="top" style="padding:0 ${i < items.length - 1 ? 5 : 0}px 0 ${i > 0 ? 5 : 0}px">${buttonHtml(b)}</td>`)
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed"><tr>${cells}</tr></table>`;
}

/**
 * A panel with a short title. `action` is the action that belongs to it: one button at full width
 * (Block on the next step), or a pair at equal width (Confirm and Decline on a proposed time).
 */
export function panel(title: string, innerHtml: string, tone: PanelTone, action?: Button | Button[] | null): string {
  const c = PANEL[tone];
  const actions = action ? (Array.isArray(action) ? action : [action]) : [];
  const actionHtml = actions.length > 0 ? `<div style="margin-top:12px">${actions.length === 1 && actions[0] ? buttonHtml(actions[0]) : buttonRow(actions)}</div>` : "";
  // The title carries the tone; the words stay in the main ink so a long next step reads calmly.
  const body = tone === "warn" ? c.ink : C.ink;
  return `<tr><td style="padding:16px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${c.bg}" style="background:${c.bg};border-radius:${RADIUS.control}px;padding:12px 14px 14px;font-family:${FONT};color:${body}"><div style="font-size:${TYPE.meta}px;line-height:18px;font-weight:700;color:${c.ink}">${escapeHtml(title)}</div><div style="font-size:${TYPE.body}px;line-height:24px;color:${body};margin-top:4px">${innerHtml}</div>${actionHtml}</td></tr></table></td></tr>`;
}

/** Smaller secondary lines inside a panel, under its main text (details of a proposed time). */
export function minorLines(lines: string[]): string {
  const shown = lines.filter((l) => l !== "");
  if (shown.length === 0) return "";
  return `<div style="margin-top:6px;font-size:${TYPE.small}px;line-height:22px;color:${C.ink2}">${shown.map((l) => noOrphan(escapeHtml(l))).join("<br>")}</div>`;
}

/** @deprecated name kept for other lanes: `box` is `panel` with the old tones. */
export function box(title: string, innerHtml: string, tone: "next" | "missing"): string {
  return panel(title, innerHtml, tone === "next" ? "neutral" : "warn");
}

/** Label and value rows. Rows with no value are left out; with no rows at all, nothing is shown. */
export function factsTable(rows: Array<[string, string]>): string {
  const given = rows.filter(([, value]) => value !== "" && value.toLowerCase() !== "not given");
  if (given.length === 0) return "";
  const body = given
    .map(
      ([label, value], i) =>
        `<tr><td valign="top" width="104" style="width:104px;padding:8px 12px 8px 0;${i === 0 ? "" : `border-top:1px solid ${C.line};`}font-family:${FONT};font-size:${TYPE.label}px;line-height:22px;color:${C.ink2}">${escapeHtml(label)}</td><td valign="top" style="padding:8px 0;${i === 0 ? "" : `border-top:1px solid ${C.line};`}font-family:${FONT};font-size:${TYPE.small}px;line-height:22px;color:${C.ink};overflow-wrap:anywhere">${noOrphan(escapeHtml(value))}</td></tr>`,
    )
    .join("");
  return `<tr><td style="padding:12px ${PAD}px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table></td></tr>`;
}

/** Listen and Read transcript, side by side at equal width (or one at full width). */
export function actionPair(items: Button[]): string {
  if (items.length === 0) return "";
  return `<tr><td style="padding:16px ${PAD}px 0">${buttonRow(items)}</td></tr>`;
}

/**
 * A quiet text action, still a full tap target: Block this number when it is not the main action (red),
 * or an optional step such as Save contact (blue).
 */
export function quietLink(label: string, href: string, tone: "danger" | "action" = "danger"): string {
  return quietLinks([{ label, href, tone }]);
}

/**
 * Several quiet links stacked in one cell, each a full tap target (10 + 24 + 10 = 44 px) with no extra
 * gap between them; nothing when there are none.
 */
export function quietLinks(links: Array<{ label: string; href: string; tone?: "danger" | "action" }>): string {
  if (links.length === 0) return "";
  const items = links
    .map(
      (l) =>
        `<div><a href="${escapeHtml(l.href)}" style="display:inline-block;padding:10px 0;font-size:${TYPE.label}px;line-height:${TAP - 20}px;font-weight:700;color:${(l.tone ?? "danger") === "danger" ? C.danger : C.action};text-decoration:underline">${escapeHtml(l.label)}</a></div>`,
    )
    .join("");
  return `<tr><td style="padding:6px ${PAD}px 0;font-family:${FONT}">${items}</td></tr>`;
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
