// The email after a voicemail is saved: who called, when, how long, why it was voicemail, a link to
// listen (the call page) and the block link. Sent once per call, claimed in D1 like the other emails.

import { claimVoicemailEmail, getCall, markVoicemailEmailed, releaseVoicemailEmail, type CallRow } from "./calls";
import { buttons, formatLength, formatLocalTime, heading, paragraph, pill, shell, smallPrint, topRow } from "./emailkit";
import { EMAIL_LINK_TTL_SECONDS, buildCallLink, buildLink } from "./links";
import { assistantNameCapitalized, assistantName } from "./assistant";
import { formatPhone } from "./phone";
import { clean } from "./summary";
import type { Email } from "./summaryemail";

/** A recording shorter than this is silence or a hang-up: no email. */
export const MIN_VOICEMAIL_SECONDS = 2;

/** Why the caller got voicemail, in plain words. */
export function voicemailReason(call: Pick<CallRow, "screening" | "fallback_reason">, assistantVar?: string): string {
  const reason = call.fallback_reason ?? "";
  const name = assistantName(assistantVar);
  if (reason === "daily_limit") return `The daily spending limit was reached, so ${name} did not pick up.`;
  if (reason === "monthly_limit") return `The monthly spending limit was reached, so ${name} did not pick up.`;
  if (reason !== "") return `${assistantNameCapitalized(assistantVar)} could not start on this call, so it went to voicemail.`;
  if (call.screening === "flagged") return `Telnyx flagged the call as suspected spam, so ${name} did not pick up.`;
  return "The call went to voicemail.";
}

export interface VoicemailEmailContext {
  call: CallRow;
  recordingSecs: number | null;
  viewUrl: string | null;
  blockUrl: string | null;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
}

export function composeVoicemailEmail(ctx: VoicemailEmailContext): Email {
  const { call } = ctx;
  const number = formatPhone(call.from_number);
  const idName = clean(call.caller_name, 100);
  const who = idName || number || "Unknown caller";
  const length = formatLength(ctx.recordingSecs);
  const when = formatLocalTime(call.started_at ?? call.received_at);
  const reason = voicemailReason(call, ctx.assistantName);
  const subject = clean(`Voicemail: ${who}${length ? ` (${length})` : ""}`, 70);
  const sub = idName && number ? number : "";
  const meta = [when, length ? `${length} message` : ""].filter((p) => p !== "").join(" · ");
  const small = ["N8 Builds line"];

  const rows = [
    topRow(pill("Voicemail", { bg: "#fef3c7", fg: "#78350f" }), meta),
    heading(who, sub),
    paragraph(reason),
    buttons([
      ...(ctx.viewUrl ? [{ label: "Listen", href: ctx.viewUrl, tone: "primary" as const }] : []),
      ...(ctx.blockUrl ? [{ label: "Block this number", href: ctx.blockUrl, tone: "danger" as const }] : []),
    ]),
    smallPrint(small),
  ].join("\n");

  const text = [
    "VOICEMAIL",
    meta,
    "",
    who,
    sub,
    "",
    reason,
    "",
    ctx.viewUrl ? `Listen: ${ctx.viewUrl}` : "",
    ctx.blockUrl ? `Block this number: ${ctx.blockUrl}` : "",
    "",
    ...small,
    "",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");

  return { subject, text, html: shell(subject, reason, rows) };
}

export interface VoicemailDeps {
  db: D1Database;
  send: (email: Email) => Promise<void>;
  origin: string;
  linkSecret: string;
  log: (event: string, data?: Record<string, unknown>) => void;
  assistantName?: string;
  /** Pause between the two send attempts; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_PAUSE_MS = 1000;

/**
 * Emails the owner about a saved voicemail, exactly once per call. Nothing is sent for a recording
 * shorter than two seconds. Never throws: a failed send releases the claim and is logged, because
 * answering the event with 5xx would also send it to the failover Worker.
 */
export async function emailVoicemail(deps: VoicemailDeps, sessionId: string, recordingSecs: number | null): Promise<"emailed" | "skipped" | "duplicate" | "failed"> {
  if (recordingSecs !== null && recordingSecs < MIN_VOICEMAIL_SECONDS) return "skipped";
  let claimed = false;
  try {
    claimed = await claimVoicemailEmail(deps.db, sessionId);
    if (!claimed) return "duplicate";
    const call = await getCall(deps.db, sessionId);
    if (!call) {
      await releaseVoicemailEmail(deps.db, sessionId);
      return "skipped";
    }
    const viewUrl = await buildCallLink(deps.origin, deps.linkSecret, "view", sessionId, EMAIL_LINK_TTL_SECONDS);
    const blockUrl = call.from_number ? await buildLink(deps.origin, deps.linkSecret, "block", call.from_number, EMAIL_LINK_TTL_SECONDS) : null;
    const email = composeVoicemailEmail({ call, recordingSecs, viewUrl, blockUrl, assistantName: deps.assistantName });
    try {
      await deps.send(email);
    } catch {
      await (deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(RETRY_PAUSE_MS);
      await deps.send(email);
    }
    await markVoicemailEmailed(deps.db, sessionId);
    return "emailed";
  } catch (error) {
    deps.log("voicemail_email_failed", { sessionId, message: String(error) });
    if (claimed) await releaseVoicemailEmail(deps.db, sessionId).catch(() => undefined);
    return "failed";
  }
}
