// The summary email for one assistant call: HTML (phone first) plus a plain-text alternative.

import type { CallMatch } from "./calls";
import { box, buttons, escapeHtml, factsTable, flagRow, formatLength, formatLocalTime, heading, paragraph, pill, shell, smallPrint, topRow, type PillColors } from "./emailkit";
import { assistantName } from "./assistant";
import { formatPhone } from "./phone";
import { clean } from "./summary";
import { FLAG_LABELS, TYPE_LABELS, factRows, flagPrefix, isBlockFirst, nextStepFor, normalizeSummary, type CallerType, type Flag, type SummaryFields } from "./summaryfields";

export interface Email {
  subject: string;
  text: string;
  html: string;
}

const TYPE_COLORS: Record<CallerType, PillColors> = {
  recruiter: { bg: "#dbeafe", fg: "#1e3a8a" },
  client: { bg: "#d1fae5", fg: "#065f46" },
  meetup_contact: { bg: "#ede9fe", fg: "#4c1d95" },
  collaborator: { bg: "#cffafe", fg: "#155e75" },
  personal: { bg: "#fce7f3", fg: "#831843" },
  sales: { bg: "#ffedd5", fg: "#7c2d12" },
  robocall_or_scam: { bg: "#fee2e2", fg: "#7f1d1d" },
  other: { bg: "#e5e7eb", fg: "#374151" },
};

/** Pill colors for a flag: red where blocking is likely, blue for crisis and official calls, amber for the rest. */
export function flagColors(flag: Flag): PillColors {
  if (flag === "crisis" || flag === "legal_or_official") return { bg: "#dbeafe", fg: "#1e3a8a" };
  if (["sales_pitch", "robocall", "abusive", "refused_to_identify", "possible_ai_caller"].includes(flag)) return { bg: "#fee2e2", fg: "#7f1d1d" };
  return { bg: "#fef3c7", fg: "#78350f" };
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

const dollars = (cents: number): string => (cents < 100 ? `${Math.round(cents)} cents` : `$${(cents / 100).toFixed(2)}`);

/** Billed minutes (rounded up, at least one) times the per-minute rate, in words; "" when the length is unknown. */
export function costLine(durationSecs: number | null, centsPerMinute: number): string {
  if (durationSecs === null || !Number.isFinite(durationSecs)) return "";
  const minutes = Math.max(1, Math.ceil(durationSecs / 60));
  return `Estimated cost: ${dollars(minutes * centsPerMinute)} (${minutes} billed ${minutes === 1 ? "minute" : "minutes"})`;
}

/** True when the summary holds nothing the caller said: a silent call still produces a summary. */
export function isSilent(f: SummaryFields): boolean {
  return !f.isSpam && f.flags.every((x) => x === "silent") && !f.gist && !f.wants && !f.callerName && !f.organization && !f.role && !f.callback && !f.emailGiven && !f.goodTimes;
}

function composeSilentEmail(ctx: SummaryEmailContext, displayName: string): Email {
  const call = ctx.match?.call ?? null;
  const number = call?.from_number ?? "";
  const shownNumber = formatPhone(number);
  const subject = `No message: silent call from ${shownNumber || displayName}`;
  const meta = [formatLocalTime(call?.started_at ?? call?.received_at ?? null), formatLength(call?.duration_secs ?? null), `answered by ${assistantName(ctx.assistantName)}`]
    .filter((p) => p !== "")
    .join(" · ");
  const small = [costLine(call?.duration_secs ?? null, ctx.centsPerMinute), "N8 Builds line"].filter((l) => l !== "");
  const rows = [
    topRow(pill("No message", TYPE_COLORS.other), meta),
    heading(shownNumber || displayName, ""),
    paragraph("The caller did not say anything."),
    box("Next step", "Nothing to do.", "next"),
    buttons([
      ...(ctx.viewUrl ? [{ label: "Full transcript", href: ctx.viewUrl, tone: "primary" as const }] : []),
      ...(ctx.blockUrl ? [{ label: "Block this number", href: ctx.blockUrl, tone: "danger" as const }] : []),
    ]),
    smallPrint(small),
  ].join("\n");
  const text = [
    "NO MESSAGE",
    meta,
    "",
    shownNumber || displayName,
    "",
    "The caller did not say anything.",
    "",
    "NEXT STEP\nNothing to do.",
    "",
    ctx.viewUrl ? `Full transcript: ${ctx.viewUrl}` : "",
    ctx.blockUrl ? `Block this number: ${ctx.blockUrl}` : "",
    "",
    ...small,
    "",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
  return { subject, text, html: shell(subject, "The caller did not say anything.", rows) };
}

/** The summary email for one assistant call. */
export function composeSummaryEmail(summary: Record<string, unknown>, ctx: SummaryEmailContext): Email {
  const f = normalizeSummary(summary);
  const call = ctx.match?.call ?? null;
  const number = call?.from_number ?? "";
  const displayName = f.callerName || clean(call?.caller_name, 100) || formatPhone(number) || "Unknown caller";
  if (isSilent(f)) return composeSilentEmail(ctx, displayName);
  const subject = subjectFor(f, displayName);
  const label = TYPE_LABELS[f.callerType];

  const meta = [formatLocalTime(call?.started_at ?? call?.received_at ?? null), formatLength(call?.duration_secs ?? null), `answered by ${assistantName(ctx.assistantName)}`]
    .filter((p) => p !== "")
    .join(" · ");
  const sub = [f.organization, formatPhone(number)].filter((p) => p !== "" && p !== displayName).join(" · ");
  const rows = factRows(f);
  const nextStep = nextStepFor(f);
  const blockFirst = isBlockFirst(f);
  const blockButton = ctx.blockUrl ? [{ label: "Block this number", href: ctx.blockUrl, tone: "danger" as const }] : [];
  const viewButton = ctx.viewUrl ? [{ label: "Full transcript", href: ctx.viewUrl, tone: "primary" as const }] : [];
  const notices: string[] = [];
  if (!call) notices.push("This summary could not be matched to a call record.");
  else if (ctx.match?.how === "recent") notices.push("Matched to this call by time. Check it is the right one.");
  const endedEarly = f.endedBy === "assistant_ended_early" ? `${assistantName(ctx.assistantName)} ended the call early.` : "";
  const small = [costLine(call?.duration_secs ?? null, ctx.centsPerMinute), endedEarly, ...notices, "N8 Builds line"].filter((l) => l !== "");

  const htmlRows = [
    topRow(pill(f.isSpam ? `Possible spam · ${label}` : label, TYPE_COLORS[f.isSpam ? "robocall_or_scam" : f.callerType]), meta),
    heading(displayName, sub),
    flagRow(f.flags.map((x) => ({ label: FLAG_LABELS[x], colors: flagColors(x) }))),
    f.gist ? paragraph(f.gist) : "",
    nextStep ? box("Next step", escapeHtml(nextStep), "next") : "",
    factsTable(rows),
    f.missing.length > 0 ? box("Still missing", f.missing.map((m) => `&bull; ${escapeHtml(m)}`).join("<br>"), "missing") : "",
    buttons(blockFirst ? [...blockButton, ...viewButton] : [...viewButton, ...blockButton]),
    smallPrint(small),
  ]
    .filter((r) => r !== "")
    .join("\n");

  const text = [
    `${f.isSpam ? "POSSIBLE SPAM - " : ""}${label}`,
    meta,
    "",
    displayName,
    sub,
    f.flags.length > 0 ? `FLAGGED: ${f.flags.map((x) => FLAG_LABELS[x]).join(", ")}` : "",
    "",
    f.gist,
    nextStep ? `\nNEXT STEP\n${nextStep}` : "",
    "",
    ...rows.map(([k, v]) => `${k}: ${v || "not given"}`),
    f.missing.length > 0 ? `\nSTILL MISSING\n${f.missing.map((m) => `- ${m}`).join("\n")}` : "",
    "",
    ...(blockFirst
      ? [ctx.blockUrl ? `Block this number: ${ctx.blockUrl}` : "", ctx.viewUrl ? `Full transcript: ${ctx.viewUrl}` : ""]
      : [ctx.viewUrl ? `Full transcript: ${ctx.viewUrl}` : "", ctx.blockUrl ? `Block this number: ${ctx.blockUrl}` : ""]),
    "",
    ...small,
    "",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");

  return { subject, text, html: shell(subject, f.gist || nextStep, htmlRows) };
}
