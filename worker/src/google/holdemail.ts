// The email the owner gets when proposed times expired without a decision (sent by the cron job).
// Built with the same kit as the call emails (see emailkit.ts): brand row, what happened, who, a panel
// per hold with its Call back button, and "Open in call history" for each call. The cron job has no
// request, so the brand icon and the call page link need WORKER_URL (the origin passed in here); without
// it the brand is text only and only the Hub (HUB_URL) can be linked.
//
// It carries no Block or Send to voicemail: these are people the owner chose to meet.

import { contactTable, escapeHtml, footnote, formatLocalTime, historyLink, identity, minorLines, noOrphan, panel, paragraph, shell, strip, type Button } from "../emailkit";
import { BUILTIN_DEFAULT_LINE, lineForNumber, type Line } from "../lines";
import { formatPhone } from "../phone";

export interface ExpiredHold {
  kind: string;
  guestName: string;
  /** ISO start of the proposed time, or null. */
  startsAt: string | null;
  reason: string;
  /** The caller's number (E.164), or null. */
  callerNumber: string | null;
  /** The number the caller dialed, for the brand; null when unknown. */
  toNumber: string | null;
  /** The hold's line (migration 0024); when missing, found from toNumber. */
  line?: Line;
  /** The call in the Hub, or its signed call page; null when neither can be linked. */
  historyUrl?: string | null;
}

export interface HoldEmail {
  subject: string;
  text: string;
  html: string;
}

export const kindLabel = (kind: string): string => (kind === "in_person" ? "In person" : kind === "interview" ? "Interview" : "Call");

/** The line of a hold: the one given, else the number the caller dialed against the built-in default line. */
const holdLine = (h: ExpiredHold): Line => h.line ?? lineForNumber([BUILTIN_DEFAULT_LINE], h.toNumber);

/** One line for every hold, or null ("All lines") when they came in on different lines. */
function commonLine(holds: ExpiredHold[]): Line | null {
  const lines = new Set(holds.map((h) => holdLine(h).id));
  return lines.size === 1 && holds[0] ? holdLine(holds[0]) : null;
}

const E164 = /^\+[1-9]\d{6,14}$/;

function callBack(h: ExpiredHold, main: boolean): Button | null {
  if (!h.callerNumber || !E164.test(h.callerNumber)) return null;
  return { label: `Call ${h.guestName.split(" ")[0] || "them"} back`, href: `tel:${h.callerNumber}`, tone: main ? "primary" : "secondary", icon: "phone" };
}

export function composeHoldExpiredEmail(holds: ExpiredHold[], now: Date = new Date(), assetOrigin: string | null = null): HoldEmail {
  const one = holds.length === 1 ? holds[0] : undefined;
  const subject = one ? `Hold expired: ${one.guestName}` : `${holds.length} holds expired`;
  const outcome = { text: one ? "Proposed time expired" : `${holds.length} proposed times expired`, tone: "warn" as const };
  const intro = `You did not confirm or decline ${one ? "this proposed time" : "these proposed times"} in time, so ${one ? "the hold was" : "the holds were"} removed from your calendar. Nobody was told.`;
  const panels = holds.map((h) => {
    const lines = [`${kindLabel(h.kind)} with ${h.guestName}`, h.startsAt ? formatLocalTime(h.startsAt) : "", h.reason ? `About: ${h.reason}` : ""].filter((l) => l !== "");
    const [head = "", second = "", ...rest] = lines;
    // With several holds, each panel names its number, since there is no single "who" above.
    const extra = !one && h.callerNumber ? [...rest, `Number: ${formatPhone(h.callerNumber)}`] : rest;
    const inner = [`<strong>${noOrphan(escapeHtml(head))}</strong>`, second ? noOrphan(escapeHtml(second)) : ""].filter((x) => x !== "").join("<br>") + minorLines(extra);
    return { h, lines, html: panel("Was proposed", inner, "neutral", callBack(h, holds.length === 1), "", assetOrigin) };
  });

  const line = commonLine(holds);
  const rows = [
    strip({ line, assetOrigin, time: formatLocalTime(now.toISOString()), outcome, meta: ["Removed from your calendar"] }),
    one ? identity(one.guestName, []) : "",
    one?.callerNumber ? contactTable([{ label: "Callback", value: formatPhone(one.callerNumber), tel: one.callerNumber }], assetOrigin) : "",
    paragraph(intro),
    ...panels.flatMap((p) => [p.html, historyLink(p.h.historyUrl ?? null)]),
    footnote(["Reach out to them if you still want to meet."]),
  ]
    .filter((r) => r !== "")
    .join("\n");

  const text = [
    [line ? line.name : "All lines", formatLocalTime(now.toISOString())].filter((x) => x !== "").join(", "),
    outcome.text,
    "",
    intro,
    ...panels.flatMap((p) => {
      const button = callBack(p.h, false);
      return [
        "",
        ...p.lines,
        p.h.callerNumber ? `Callback: ${formatPhone(p.h.callerNumber)}` : "",
        button ? `${button.label}: ${button.href}` : "",
        p.h.historyUrl ? `Open in call history: ${p.h.historyUrl}` : "",
      ].filter((l, i) => i === 0 || l !== "");
    }),
    "",
    "Reach out to them if you still want to meet.",
    "",
  ].join("\n");

  return { subject, text, html: shell(subject, `${outcome.text}. Removed from your calendar. Nobody was told.`, rows) };
}
