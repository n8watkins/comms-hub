// The email the owner gets when proposed times expired without a decision (sent by the cron job).
// Built with the same kit as the call emails (see emailkit.ts): status strip, who, a panel per hold, and
// one main action. The cron job has no request, so there is no origin: the line chip is text only and
// the only links are tel: links to call the person back.

import { escapeHtml, footnote, formatLocalTime, identity, minorLines, noOrphan, panel, paragraph, shell, strip, type Button } from "../emailkit";
import { lineFor, type Line } from "../lines";
import { formatPhone } from "../phone";

export interface ExpiredHold {
  kind: string;
  guestName: string;
  /** ISO start of the proposed time, or null. */
  startsAt: string | null;
  reason: string;
  /** The caller's number (E.164), or null. */
  callerNumber: string | null;
  /** The number the caller dialed, for the line chip; null when unknown. */
  toNumber: string | null;
}

export interface HoldEmail {
  subject: string;
  text: string;
  html: string;
}

export const kindLabel = (kind: string): string => (kind === "in_person" ? "In person" : kind === "interview" ? "Interview" : "Call");

/** One line for every hold, or null (the "All lines" chip) when they came in on different lines. */
function commonLine(holds: ExpiredHold[]): Line | null {
  const lines = new Set(holds.map((h) => lineFor(h.toNumber).id));
  return lines.size === 1 ? lineFor(holds[0]?.toNumber) : null;
}

function callBack(h: ExpiredHold, main: boolean): Button | null {
  if (!h.callerNumber || !/^\+[1-9]\d{6,14}$/.test(h.callerNumber)) return null;
  return { label: `Call ${h.guestName.split(" ")[0] || "them"} back`, href: `tel:${h.callerNumber}`, tone: main ? "primary" : "secondary" };
}

export function composeHoldExpiredEmail(holds: ExpiredHold[], now: Date = new Date()): HoldEmail {
  const one = holds.length === 1 ? holds[0] : undefined;
  const subject = one ? `Hold expired: ${one.guestName}` : `${holds.length} holds expired`;
  const outcome = { text: one ? "Proposed time expired" : `${holds.length} proposed times expired`, tone: "warn" as const };
  const intro = `You did not confirm or decline ${one ? "this proposed time" : "these proposed times"} in time, so ${one ? "the hold was" : "the holds were"} removed from your calendar. Nobody was told.`;
  const panels = holds.map((h) => {
    const lines = [`${kindLabel(h.kind)} with ${h.guestName}`, h.startsAt ? formatLocalTime(h.startsAt) : "", h.reason ? `About: ${h.reason}` : ""].filter((l) => l !== "");
    const [head = "", second = "", ...rest] = lines;
    const inner = [`<strong>${noOrphan(escapeHtml(head))}</strong>`, second ? noOrphan(escapeHtml(second)) : ""].filter((x) => x !== "").join("<br>") + minorLines(rest);
    return { h, lines, html: panel("Was proposed", inner, "neutral", callBack(h, holds.length === 1)) };
  });

  const rows = [
    strip({ line: commonLine(holds), time: formatLocalTime(now.toISOString()), outcome, meta: ["Removed from your calendar"] }),
    one ? identity(one.guestName, [[one.callerNumber ? formatPhone(one.callerNumber) : ""]]) : "",
    paragraph(intro),
    ...panels.map((p) => p.html),
    footnote(["Reach out to them if you still want to meet."]),
  ]
    .filter((r) => r !== "")
    .join("\n");

  const text = [
    outcome.text,
    "",
    intro,
    ...panels.flatMap((p) => {
      const button = callBack(p.h, false);
      return ["", ...p.lines, p.h.callerNumber ? `Number: ${formatPhone(p.h.callerNumber)}` : "", button ? `${button.label}: ${button.href}` : ""].filter((l, i) => i === 0 || l !== "");
    }),
    "",
    "Reach out to them if you still want to meet.",
    "",
  ].join("\n");

  return { subject, text, html: shell(subject, `${outcome.text}. Removed from your calendar. Nobody was told.`, rows) };
}
