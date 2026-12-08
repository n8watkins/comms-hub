// The summary email for one assistant call: HTML (phone first) plus a plain-text alternative.
// The layout is described at the top of emailkit.ts; the call page follows the same order.

import type { CallMatch } from "./calls";
import {
  actionPair,
  costShort,
  dollars,
  billedMinutes,
  escapeHtml,
  factsTable,
  flags,
  footnote,
  formatLength,
  formatLocalTime,
  identity,
  minorLines,
  noOrphan,
  outcomeFor,
  panel,
  ringMeta,
  paragraph,
  quietLinks,
  shell,
  strip,
  type Button,
  type FlagLevel,
  type Outcome,
  type PanelTone,
} from "./emailkit";
import { lineFor, type Line } from "./lines";
import { formatCallerName, formatPhone } from "./phone";
import { clean } from "./summary";
import { FLAG_LABELS, TYPE_LABELS, factRows, flagPrefix, isBlockFirst, nextStepFor, normalizeSummary, type Flag, type SummaryFields } from "./summaryfields";

export interface Email {
  subject: string;
  text: string;
  html: string;
}

const BLOCK_LEVEL: readonly Flag[] = ["sales_pitch", "robocall", "abusive", "refused_to_identify", "possible_ai_caller"];

/** How a flag is shown: block-worthy (red, filled), needs care (violet, filled: crisis, legal), or a note (outlined). */
export function flagLevel(flag: Flag): FlagLevel {
  if (flag === "crisis" || flag === "legal_or_official") return "care";
  return BLOCK_LEVEL.includes(flag) ? "block" : "info";
}

/** "Still missing" helps only when the owner may follow up: not for a pitch, a robocall, spam or a call to block. */
export function showMissing(f: SummaryFields): boolean {
  return f.missing.length > 0 && !f.isSpam && !isBlockFirst(f) && f.callerType !== "sales" && f.callerType !== "robocall_or_scam";
}

/** The caller-type words under the name: "Recruiter", or "Possible spam (Sales)". */
export function typeWords(f: SummaryFields): string {
  const label = TYPE_LABELS[f.callerType];
  return f.isSpam ? `Possible spam (${label})` : f.callerType === "other" ? "" : label;
}

/** What exists for a call: the page offers Listen only with a recording and Read transcript only with a transcript. */
export interface CallMedia {
  recording: boolean;
  transcript: boolean;
}

export interface SummaryEmailContext {
  match: CallMatch;
  /** The signed "Block this number" link, or null. */
  blockUrl: string | null;
  /** The signed link to the call page (transcript and audio), or null. */
  viewUrl: string | null;
  centsPerMinute: number;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
  /** What the call page has. Without it only Read transcript is offered. */
  media?: CallMedia;
  /** This Worker's origin, for the line icon. Without it the line chip is text only. */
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
}

export interface SummaryExtras {
  panels: ExtraPanel[];
  quiet: QuietAction[];
}

/** Headline in bold, the next line (the time) in the body size, the rest as smaller secondary lines. */
function extraPanelHtml(p: ExtraPanel): string {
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

/** Links to the two places on the call page. Plain `#name` anchors only. */
export function mediaButtons(viewUrl: string | null, media: CallMedia, primary: "recording" | "transcript" | null): Button[] {
  if (!viewUrl) return [];
  const out: Button[] = [];
  if (media.recording) out.push({ label: "Listen", href: `${viewUrl}#recording`, tone: primary === "recording" ? "primary" : "secondary" });
  if (media.transcript) out.push({ label: "Read transcript", href: `${viewUrl}#transcript`, tone: primary === "transcript" ? "primary" : "secondary" });
  return out;
}

interface Parts {
  subject: string;
  preheader: string;
  line: Line;
  time: string;
  outcome: Outcome;
  meta: string[];
  name: string;
  details: string[][];
  flagItems: Array<{ label: string; level: FlagLevel }>;
  about: string;
  nextStep: string;
  /** The action that goes with the next step (Block on a block-first call). */
  nextAction: Button | null;
  /** Red with Block, violet for crisis and official calls, otherwise neutral. */
  nextTone: PanelTone;
  facts: Array<[string, string]>;
  missing: string[];
  media: Button[];
  /** Panels after the next step (a proposed time), and quiet optional actions (Save contact). */
  extraPanels: ExtraPanel[];
  quiet: QuietAction[];
  /** Block as a quiet link when it is not the next step's action. */
  quietBlock: string | null;
  notes: string[];
  /** "Estimated cost: 6 cents (1 billed minute)" for the plain text. meta[0] must be the length. */
  costDetail: string;
}

function render(p: Parts, assetOrigin: string | null | undefined): Email {
  const html = [
    strip({ line: p.line, assetOrigin, time: p.time, outcome: p.outcome, meta: p.meta }),
    identity(p.name, p.details),
    flags(p.flagItems),
    p.about ? paragraph(p.about) : "",
    p.nextStep ? panel("Next step", noOrphan(escapeHtml(p.nextStep)), p.nextTone, p.nextAction) : "",
    ...p.extraPanels.map(extraPanelHtml),
    factsTable(p.facts),
    p.missing.length > 0 ? panel("Still missing", p.missing.map((m) => `&bull;&nbsp;${escapeHtml(m)}`).join("<br>"), "warn") : "",
    actionPair(p.media),
    // Optional steps (Save contact) first, then Block when it is not the main action.
    quietLinks([
      ...p.quiet.map((q) => ({ label: q.label, href: q.href, tone: "action" as const })),
      ...(p.quietBlock ? [{ label: "Block this number", href: p.quietBlock }] : []),
    ]),
    footnote(p.notes),
  ]
    .filter((r) => r !== "")
    .join("\n");

  const given = p.facts.filter(([, v]) => v !== "");
  const text = [
    [`${p.line.name} line`, p.time].filter((x) => x !== "").join(", "),
    p.outcome.text,
    // The length, then the cost in full (the HTML shows the short "about 6 cents"), then how long the
    // owner's phones rang first, if they did.
    [p.meta[0] ?? "", p.costDetail, ...p.meta.slice(2)].filter((m) => m !== "").join(". "),
    "",
    p.name,
    ...p.details.map((parts) => parts.filter((x) => x !== "").join(", ")),
    p.flagItems.length > 0 ? `\nFlagged: ${p.flagItems.map((x) => x.label).join(", ")}` : "",
    "",
    p.about,
    p.nextStep ? `\nNext step: ${p.nextStep}` : "",
    p.nextAction ? `${p.nextAction.label}: ${p.nextAction.href}` : "",
    ...p.extraPanels.map((x) => `\n${extraPanelText(x)}`),
    "",
    ...given.map(([k, v]) => `${k}: ${v}`),
    p.missing.length > 0 ? `\nStill missing:\n${p.missing.map((m) => `- ${m}`).join("\n")}` : "",
    "",
    ...p.media.map((b) => `${b.label}: ${b.href}`),
    ...p.quiet.map((q) => `${q.label}: ${q.href}`),
    p.quietBlock ? `Block this number: ${p.quietBlock}` : "",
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

/** The inbox preview line: which line, what happened, then the most useful next words. */
function preheaderFor(line: Line, outcome: Outcome, rest: string): string {
  return [`${line.name} line.`, `${outcome.text}.`, rest].filter((p) => p !== "" && p !== ".").join(" ");
}

/** The summary email for one assistant call. */
export function composeSummaryEmail(summary: Record<string, unknown>, ctx: SummaryEmailContext): Email {
  const f = normalizeSummary(summary);
  const call = ctx.match?.call ?? null;
  const number = call?.from_number ?? "";
  const shownNumber = formatPhone(number);
  const silent = isSilent(f);
  const displayName = (silent ? "" : f.callerName || formatCallerName(clean(call?.caller_name, 100))) || shownNumber || "Unknown caller";
  const line = ctx.line ?? lineFor(call?.to_number);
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
  const meta = [length ? `${length} call` : "", costShort(duration, ctx.centsPerMinute), ...ringMeta(call?.app_ring_secs, call?.cell_ring_secs)];
  const notes: string[] = [];
  if (!call) notes.push("This summary could not be matched to a call record.");
  else if (ctx.match?.how === "recent") notes.push("Matched to this call by time. Check it is the right one.");

  const blockFirst = isBlockFirst(f);
  const blockButton: Button | null = ctx.blockUrl ? { label: "Block this number", href: ctx.blockUrl, tone: "danger" } : null;
  const base = {
    line,
    time: formatLocalTime(call?.started_at ?? call?.received_at ?? null),
    outcome,
    meta,
    costDetail: costLine(duration, ctx.centsPerMinute),
    notes,
  };

  if (silent) {
    return render(
      {
        ...base,
        subject: `No message: silent call from ${shownNumber || displayName}`,
        preheader: preheaderFor(line, outcome, "Nothing to do."),
        name: displayName,
        details: [],
        flagItems: [],
        // "No one spoke" in the strip already says it; the plain text keeps the sentence.
        about: "",
        nextStep: "Nothing to do.",
        nextAction: null,
        nextTone: "neutral",
        facts: [],
        missing: [],
        media: mediaButtons(ctx.viewUrl, media, null),
        extraPanels: [],
        quiet: [],
        quietBlock: ctx.blockUrl,
      },
      ctx.assetOrigin,
    );
  }

  const nextStep = nextStepFor(f);
  const nextAction = blockFirst ? blockButton : null;
  const extraPanels = ctx.extras?.panels ?? [];
  // One filled button per email: a proposed time's Confirm takes over from Read transcript.
  const extraIsMain = extraPanels.some((x) => x.actions.some((b) => b.tone === "primary"));
  return render(
    {
      ...base,
      subject: subjectFor(f, displayName),
      preheader: preheaderFor(
        line,
        outcome,
        extraIsMain && extraPanels[0] ? `${extraPanels[0].title}: ${extraPanels[0].lines.slice(0, 2).join(", ")}` : nextStep ? `Next step: ${nextStep}` : f.gist,
      ),
      name: displayName,
      details: [[typeWords(f), f.organization !== displayName ? f.organization : ""], [shownNumber !== displayName ? shownNumber : ""]],
      flagItems: f.flags.map((x) => ({ label: FLAG_LABELS[x], level: flagLevel(x) })),
      about: f.gist,
      nextStep,
      nextAction,
      nextTone: nextAction ? "danger" : f.flags.some((x) => flagLevel(x) === "care") ? "care" : "neutral",
      facts: factRows(f),
      missing: showMissing(f) ? f.missing : [],
      // Read transcript is the main way into a normal call; on a block-first call Block is the main action.
      media: mediaButtons(ctx.viewUrl, media, blockFirst || extraIsMain ? null : "transcript"),
      extraPanels,
      quiet: ctx.extras?.quiet ?? [],
      quietBlock: nextAction ? null : ctx.blockUrl,
    },
    ctx.assetOrigin,
  );
}
