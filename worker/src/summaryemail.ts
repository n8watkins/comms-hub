// The summary email for one assistant call: HTML (phone first) plus a plain-text alternative.
// The layout is described at the top of emailkit.ts; the call page follows the same order.

import type { CallMatch } from "./calls";
import {
  BLOCK_EXPLAIN,
  BLOCK_SHORT,
  actionPair,
  contactMatchRows,
  contactTable,
  verificationLine,
  costShort,
  dollars,
  billedMinutes,
  escapeHtml,
  factsTable,
  footnote,
  formatLength,
  formatLocalTime,
  historyLink,
  identity,
  minorLines,
  nextStepPanel,
  noOrphan,
  noteLine,
  numberActionsText,
  outcomeFor,
  panel,
  ringMeta,
  paragraph,
  quietLinks,
  shell,
  silentWords,
  sortFlags,
  strip,
  type Button,
  type ContactRow,
  type FlagItem,
  type FlagLevel,
  type NumberAction,
  type Outcome,
  type PanelTone,
} from "./emailkit";
import { BUILTIN_DEFAULT_LINE, lineOfCall, type Line } from "./lines";
import { formatCallerName, formatPhone } from "./phone";
import { clean } from "./summary";
import {
  FLAG_LABELS,
  NAME_DIFFERS,
  TYPE_LABELS,
  carrierWords,
  contactDetails,
  contactMatch,
  factRows,
  flagPrefix,
  isBlockFirst,
  nextStepFor,
  normalizeSummary,
  translationNote,
  type ContactMatch,
  type Flag,
  type SummaryFields,
} from "./summaryfields";

export interface Email {
  subject: string;
  text: string;
  html: string;
  /** Where it goes when not EMAIL_TO: a line's own summary address (lines.ts). */
  to?: string;
}

const BLOCK_LEVEL: readonly Flag[] = ["sales_pitch", "robocall", "abusive", "refused_to_identify", "possible_ai_caller"];

/** How a flag is shown: block-worthy (red, filled), needs care (violet, filled: crisis, legal), or a note (outlined). */
export function flagLevel(flag: Flag): FlagLevel {
  if (flag === "crisis" || flag === "legal_or_official") return "care";
  return BLOCK_LEVEL.includes(flag) ? "block" : "info";
}

/** The flags of a summary as pills, most serious first. */
export function flagItems(f: SummaryFields): FlagItem[] {
  return sortFlags(f.flags.map((x) => ({ label: FLAG_LABELS[x], level: flagLevel(x) })));
}

/**
 * True for a call that should reach the owner at once even when he gets a daily list instead of an
 * email per call (CALL_EMAILS "daily"): any red, block-worthy flag, or a crisis or official call. The
 * amber notes (off topic, silent, wrong number, ...) wait for the list.
 */
export function needsEmailNow(f: SummaryFields): boolean {
  return f.flags.some((x) => flagLevel(x) !== "info");
}

/** "Still missing" helps only when the owner may follow up: not for a pitch, a robocall, spam or a call to block. */
export function showMissing(f: SummaryFields): boolean {
  return f.missing.length > 0 && !f.isSpam && !isBlockFirst(f) && f.callerType !== "sales" && f.callerType !== "robocall_or_scam";
}

/** The caller-type words under the name: "Recruiter", "Possible spam (Sales)", or "Possible spam" for an unknown type. */
export function typeWords(f: SummaryFields): string {
  const label = TYPE_LABELS[f.callerType];
  if (f.isSpam) return f.callerType === "other" ? "Possible spam" : `Possible spam (${label})`;
  return f.callerType === "other" ? "" : label;
}

/** What exists for a call: the page offers Listen only with a recording and Read transcript only with a transcript. */
export interface CallMedia {
  recording: boolean;
  transcript: boolean;
}

export interface SummaryEmailContext {
  match: CallMatch;
  /**
   * Block and Send to voicemail (or their undo) for the caller's number, from blocklist.numberActions.
   * Without it, `blockUrl` alone gives a Block action.
   */
  actions?: NumberAction[];
  /** @deprecated pass `actions`. The signed "Block" link, or null. */
  blockUrl?: string | null;
  /** The signed link to the call page (transcript and audio), or null. */
  viewUrl: string | null;
  /** The call in the Hub's call history (HUB_URL); without it, "Open in call history" opens the call page. */
  historyUrl?: string | null;
  /** The owner's Google contact name for the caller's number, when the number is in the contacts. */
  contactName?: string | null;
  centsPerMinute: number;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
  /** What the call page has. Without it only Read transcript is offered. */
  media?: CallMedia;
  /** This Worker's origin, for the brand and button icons. Without it they are text only. */
  assetOrigin?: string | null;
  /** The line, when the caller already knows it; otherwise found from the called number. */
  line?: Line;
  /** What the Google integration adds: a proposed time to confirm, contact actions (google/routes.ts). */
  extras?: SummaryExtras;
}

/** A panel after the next step, with its own action: a proposed time with Confirm and Decline. */
export interface ExtraPanel {
  title: string;
  /** Plain text lines (escaped here). The first one is the headline and is shown in bold. */
  lines: string[];
  tone: PanelTone;
  /** Shown inside the panel; a primary button here is the email's main action. */
  actions: Button[];
}

/** A quiet optional action at the end of the email (Save contact, Add this email). */
export interface QuietAction {
  label: string;
  href: string;
  /** Its icon: a person with a plus for Save contact, an envelope for Add this email. */
  icon?: "contactadd" | "email";
}

export interface SummaryExtras {
  panels: ExtraPanel[];
  quiet: QuietAction[];
}

/** Headline in bold, the next line (the time) in the body size, the rest as smaller secondary lines. */
export function extraPanelHtml(p: ExtraPanel): string {
  const [head = "", second = "", ...rest] = p.lines;
  const inner = [head ? `<strong>${noOrphan(escapeHtml(head))}</strong>` : "", second ? noOrphan(escapeHtml(second)) : ""].filter((x) => x !== "").join("<br>");
  return panel(p.title, inner + minorLines(rest), p.tone, p.actions);
}

function extraPanelText(p: ExtraPanel): string {
  return [`${p.title}:`, ...p.lines, ...p.actions.map((b) => `${b.label}: ${b.href}`)].join("\n");
}

export const SUBJECT_MAX = 70;

/** Cuts text at a word boundary so it fits; adds "..." only after whole words. Returns "" if nothing fits. */
export function fitWords(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < 4) return "";
  const room = max - 3;
  const cut = text.slice(0, room + 1);
  const space = cut.lastIndexOf(" ");
  const base = (space > 0 ? cut.slice(0, space) : "").replace(/[\s,;:.-]+$/, "");
  return base === "" ? "" : `${base}...`;
}

function firstSentence(text: string): string {
  const m = /^(.+?[.!?])(\s|$)/.exec(text);
  return (m?.[1] ?? text).replace(/\.+$/, "");
}

/** `<Caller type>: <Name> (<Organization>) <very short gist>`, about 70 characters at most. */
export function subjectFor(f: SummaryFields, displayName: string): string {
  const prefix = flagPrefix(f);
  const head = prefix ? `${prefix} ${displayName}` : `${f.isSpam ? "Possible spam: " : ""}${TYPE_LABELS[f.callerType]}: ${displayName}`;
  if (head.length > SUBJECT_MAX) return fitWords(head, SUBJECT_MAX) || head.slice(0, SUBJECT_MAX);
  let subject = head;
  if (f.organization) {
    const withOrg = `${head} (${f.organization})`;
    if (withOrg.length <= SUBJECT_MAX) subject = withOrg;
    else {
      const room = SUBJECT_MAX - head.length - 3;
      const org = room >= 8 ? fitWords(f.organization, room) : "";
      if (org !== "") subject = `${head} (${org})`;
    }
  }
  const room = SUBJECT_MAX - subject.length - 1;
  if (f.gist && room >= 12) {
    const gist = fitWords(firstSentence(f.gist), room);
    if (gist !== "") subject = `${subject} ${gist}`;
  }
  return subject;
}

/** Billed minutes (rounded up, at least one) times the per-minute rate, in words; "" when the length is unknown. */
export function costLine(durationSecs: number | null, centsPerMinute: number): string {
  const minutes = billedMinutes(durationSecs);
  if (minutes === null) return "";
  return `Estimated cost: ${dollars(minutes * centsPerMinute)} (${minutes} billed ${minutes === 1 ? "minute" : "minutes"})`;
}

/** True when the summary holds nothing the caller said: a silent call still produces a summary. */
export function isSilent(f: SummaryFields): boolean {
  return !f.isSpam && f.flags.every((x) => x === "silent") && !f.gist && !f.wants && !f.callerName && !f.organization && !f.role && !f.callback && !f.emailGiven && !f.goodTimes;
}

/**
 * Links to the two places on the call page, with their icons. Plain `#name` anchors only. They are always
 * the same outlined pair: the only filled button on an email is a decision, such as Confirm.
 */
export function mediaButtons(viewUrl: string | null, media: CallMedia): Button[] {
  if (!viewUrl) return [];
  const out: Button[] = [];
  if (media.recording) out.push({ label: "Listen", href: `${viewUrl}#recording`, tone: "secondary", icon: "listen" });
  if (media.transcript) out.push({ label: "Read transcript", href: `${viewUrl}#transcript`, tone: "secondary", icon: "transcript" });
  return out;
}

/**
 * Block and Send to voicemail are buttons only where they may well be wanted: a flagged or silent call,
 * possible spam, or a number already on one of the lists. On an ordinary call they are quiet links.
 */
export function actionsProminent(actions: NumberAction[], suspicious: boolean): boolean {
  return suspicious || actions.some((a) => a.kind === "unblock" || a.kind === "unvoicemail");
}

/** A Block action from a bare block link (for callers that pass only `blockUrl`). */
export function blockOnly(href: string | null | undefined): NumberAction[] {
  return href ? [{ kind: "block", label: "Block", href, explain: BLOCK_EXPLAIN, short: BLOCK_SHORT }] : [];
}

/** Everything a call email shows, in order; summary and voicemail emails both render through this. */
export interface CallEmailParts {
  subject: string;
  preheader: string;
  line: Line;
  time: string;
  outcome: Outcome;
  /** Length first, then the cost (short) and the ring times. */
  meta: string[];
  /** The plain-text version of meta, with the cost in full. */
  metaText: string;
  flags: FlagItem[];
  name: string;
  details: string[][];
  /** The carrier's verdict, shown under the heading when the heading is the number itself. */
  headingNote?: string;
  /** Whose contact the number is, and what the caller said. */
  match?: ContactMatch;
  contacts: ContactRow[];
  about: string;
  /** Under `about` when the caller spoke another language: "Spoken in Spanish, translated". */
  translation?: string;
  /** A titled panel before the next step (a voicemail's "What they said"). */
  said?: { title: string; html: string; text: string } | null;
  nextStep: string;
  nextTone: PanelTone;
  actions: NumberAction[];
  /** Buttons (true) or quiet links (false) for the number actions; see actionsProminent. */
  prominent: boolean;
  extraPanels: ExtraPanel[];
  facts: Array<[string, string]>;
  missing: string[];
  media: Button[];
  historyUrl: string | null;
  quiet: QuietAction[];
  notes: string[];
}

/** The HTML and plain text of a call email. */
export function renderCallEmail(p: CallEmailParts, assetOrigin: string | null | undefined): Email {
  const html = [
    strip({ line: p.line, assetOrigin, time: p.time, outcome: p.outcome, meta: p.meta, flags: p.flags }),
    identity(p.name, p.details),
    verificationLine(p.headingNote ?? "", assetOrigin),
    p.match ? contactMatchRows(p.match, NAME_DIFFERS, assetOrigin) : "",
    contactTable(p.contacts, assetOrigin),
    p.about ? paragraph(p.about) : "",
    noteLine(p.translation ?? ""),
    // The transcript icon, as on the call page's section of the same name.
    p.said ? panel(p.said.title, p.said.html, "neutral", null, "", assetOrigin, "transcript") : "",
    nextStepPanel(p.nextStep, p.actions, p.nextTone, p.prominent, assetOrigin),
    ...p.extraPanels.map(extraPanelHtml),
    factsTable(p.facts, assetOrigin),
    p.missing.length > 0 ? panel("Still missing", p.missing.map((m) => `&bull;&nbsp;${escapeHtml(m)}`).join("<br>"), "warn") : "",
    actionPair(p.media, assetOrigin),
    historyLink(p.historyUrl),
    quietLinks(p.quiet, assetOrigin),
    footnote(p.notes),
  ]
    .filter((r) => r !== "")
    .join("\n");

  const given = p.facts.filter(([, v]) => v !== "");
  const text = [
    [p.line.name, p.time].filter((x) => x !== "").join(", "),
    ...(p.flags.length > 0 ? ["", `FLAGGED: ${p.flags.map((x) => x.label).join(", ")}`, ""] : []),
    p.outcome.text,
    p.metaText,
    "",
    p.name,
    ...p.details.map((parts) => parts.filter((x) => x !== "").join(", ")),
    ...[p.headingNote ?? "", p.match?.matches ?? "", p.match?.said ?? "", p.match?.differs ? `(${NAME_DIFFERS})` : ""].filter((l) => l !== ""),
    ...p.contacts.filter((c) => c.value !== "").map((c) => `${c.label}: ${c.value}${c.note ? ` (${c.note})` : ""}`),
    "",
    p.about,
    p.translation ?? "",
    p.said ? `\n${p.said.title}:\n${p.said.text}` : "",
    p.nextStep ? `\nNext step: ${p.nextStep}` : "",
    ...p.extraPanels.map((x) => `\n${extraPanelText(x)}`),
    "",
    ...given.map(([k, v]) => `${k}: ${v}`),
    p.missing.length > 0 ? `\nStill missing:\n${p.missing.map((m) => `- ${m}`).join("\n")}` : "",
    "",
    ...p.media.map((b) => `${b.label}: ${b.href}`),
    p.historyUrl ? `Open in call history: ${p.historyUrl}` : "",
    ...p.quiet.map((q) => `${q.label}: ${q.href}`),
    "",
    ...numberActionsText(p.actions),
    "",
    ...p.notes,
    "",
  ]
    .filter((l, i, all) => !(l === "" && all[i - 1] === ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+/, "");

  return { subject: p.subject, text, html: shell(p.subject, p.preheader, html) };
}

/** The inbox preview line: which line, flagged or not, what happened, then the most useful next words. */
function preheaderFor(line: Line, flags: FlagItem[], outcome: Outcome, rest: string): string {
  return [`${line.name}.`, flags.length > 0 ? `Flagged: ${flags.map((f) => f.label).join(", ")}.` : "", `${outcome.text}.`, rest].filter((p) => p !== "" && p !== ".").join(" ");
}

/** The summary email for one assistant call. */
export function composeSummaryEmail(summary: Record<string, unknown>, ctx: SummaryEmailContext): Email {
  const f = normalizeSummary(summary);
  const call = ctx.match?.call ?? null;
  const number = call?.from_number ?? "";
  const shownNumber = formatPhone(number);
  const silent = isSilent(f);
  const contactName = (ctx.contactName ?? "").trim();
  const displayName = (silent ? contactName : f.callerName || contactName || formatCallerName(clean(call?.caller_name, 100))) || shownNumber || "Unknown caller";
  const verification = call ? carrierWords(call.caller_attestation, call.caller_attestation_validated) : "";
  const line = ctx.line ?? lineOfCall([BUILTIN_DEFAULT_LINE], call);
  const media = ctx.media ?? { recording: false, transcript: true };
  const duration = call?.duration_secs ?? null;
  const outcome = outcomeFor({
    route: call?.route ?? "assistant",
    endedBy: f.endedBy,
    silent,
    durationSecs: duration,
    fallbackReason: null,
    screening: null,
    assistantName: ctx.assistantName,
  });
  const length = formatLength(duration);
  // A call that rang the owner's phones first says how long; the length and cost only count the assistant.
  const rang = ringMeta(call?.app_ring_secs, call?.cell_ring_secs);
  const meta = [length ? `${length} call` : "", costShort(duration, ctx.centsPerMinute), ...rang];
  const metaText = [length ? `${length} call` : "", costLine(duration, ctx.centsPerMinute), ...rang].filter((m) => m !== "").join(". ");
  const notes: string[] = [];
  if (!call) notes.push("This summary could not be matched to a call record.");
  else if (ctx.match?.how === "recent") notes.push("Matched to this call by time. Check it is the right one.");

  const actions = ctx.actions ?? blockOnly(ctx.blockUrl);
  const historyUrl = ctx.historyUrl ?? ctx.viewUrl;
  // The number is shown once: as the name when there is no name, otherwise in the contact rows. The
  // carrier's verdict sits beside it either way.
  const numberIsHeading = displayName === shownNumber;
  const contacts = numberIsHeading ? contactDetails(silent ? null : f, null) : contactDetails(silent ? null : f, number, verification || null);
  const base = {
    line,
    time: formatLocalTime(call?.started_at ?? call?.received_at ?? null),
    outcome,
    meta,
    metaText,
    notes,
    actions,
    historyUrl,
    name: displayName,
    headingNote: numberIsHeading ? verification : "",
    match: contactMatch(contactName, silent ? "" : f.callerName),
  };

  if (silent) {
    return renderCallEmail(
      {
        ...base,
        subject: `No message: silent call from ${shownNumber || displayName}`,
        preheader: preheaderFor(line, [], outcome, silentWords(f.endedBy, ctx.assistantName)),
        flags: [],
        details: [],
        contacts,
        about: silentWords(f.endedBy, ctx.assistantName),
        // Nothing to do but decide about the number: the panel holds only Block and Send to voicemail.
        nextStep: "",
        nextTone: "neutral",
        prominent: true,
        extraPanels: [],
        facts: [],
        missing: [],
        media: mediaButtons(ctx.viewUrl, media),
        quiet: [],
      },
      ctx.assetOrigin,
    );
  }

  const nextStep = nextStepFor(f);
  const extraPanels = ctx.extras?.panels ?? [];
  const flags = flagItems(f);
  // A proposed time's Confirm is the one filled button, and leads the inbox preview.
  const extraIsMain = extraPanels.some((x) => x.actions.some((b) => b.tone === "primary"));
  return renderCallEmail(
    {
      ...base,
      subject: subjectFor(f, displayName),
      preheader: preheaderFor(
        line,
        flags,
        outcome,
        extraIsMain && extraPanels[0] ? `${extraPanels[0].title}: ${extraPanels[0].lines.slice(0, 2).join(", ")}` : nextStep ? `Next step: ${nextStep}` : f.gist,
      ),
      flags,
      details: [[typeWords(f), f.callerTitle, f.organization !== displayName ? f.organization : ""]],
      contacts,
      about: f.gist,
      translation: translationNote(f),
      nextStep,
      nextTone: "neutral",
      prominent: actionsProminent(actions, flags.length > 0 || f.isSpam),
      extraPanels,
      facts: factRows(f),
      missing: showMissing(f) ? f.missing : [],
      media: mediaButtons(ctx.viewUrl, media),
      quiet: ctx.extras?.quiet ?? [],
    },
    ctx.assetOrigin,
  );
}
