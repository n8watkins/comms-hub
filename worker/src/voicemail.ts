// The email after a voicemail is saved: who called, when, how long, why it was voicemail, a link to
// listen (the call page) and the block link. Sent once per call, claimed in D1 like the other emails.

import { claimVoicemailEmail, getCall, markVoicemailEmailed, releaseVoicemailEmail, type CallRow } from "./calls";
import { VOICEMAIL_LIST_REASON, escapeHtml, formatLength, formatLocalTime, noOrphan, outcomeFor, ringMeta, type NumberAction } from "./emailkit";
import { EMAIL_LINK_TTL_SECONDS, buildCallLink, hubCallUrl } from "./links";
import { assistantNameCapitalized, assistantName } from "./assistant";
import { listState, numberActions } from "./blocklist";
import { BUILTIN_DEFAULT_LINE, lineOfCall, loadLines, type Line } from "./lines";
import { formatCallerName, formatPhone } from "./phone";
import { clean } from "./summary";
import { actionsProminent, blockOnly, fitWords, mediaButtons, renderCallEmail, type Email } from "./summaryemail";
import { carrierWords, contactDetails, contactMatch } from "./summaryfields";
import { lookupContact } from "./google/contacts";
import { TRANSCRIPT_WAIT_MS, transcriptWithin } from "./transcribe";
import { emailsEachCall, type CallEmails } from "./digest";

/** A recording shorter than this is silence or a hang-up: no email. */
export const MIN_VOICEMAIL_SECONDS = 2;

/** Why the caller got voicemail, in plain words. */
export function voicemailReason(call: Pick<CallRow, "screening" | "fallback_reason">, assistantVar?: string): string {
  const reason = call.fallback_reason ?? "";
  const name = assistantName(assistantVar);
  if (reason === VOICEMAIL_LIST_REASON) return `This number is on your voicemail list, so ${name} did not pick up.`;
  if (reason === "daily_limit") return `The daily spending limit was reached, so ${name} did not pick up.`;
  if (reason === "monthly_limit") return `The monthly spending limit was reached, so ${name} did not pick up.`;
  if (reason === "open_calls_limit") return `${assistantNameCapitalized(assistantVar)} was already on as many calls as allowed at once, so this one went to voicemail.`;
  if (reason === "limit_unavailable") return `The spending limit could not be checked, so ${name} did not pick up.`;
  if (reason !== "") return `${assistantNameCapitalized(assistantVar)} could not start on this call, so it went to voicemail.`;
  if (call.screening === "flagged") return `Telnyx flagged the call as suspected spam, so ${name} did not pick up.`;
  return "The call went to voicemail.";
}

/**
 * The words of a voicemail, as speech to text produced them. "ready" carries the text; "pending"
 * means transcription was started but has not finished. No value at all means the voicemail has no
 * transcript and none is coming, so nothing is shown.
 */
export type VoicemailTranscript = { status: "ready"; text: string } | { status: "pending" };

/** The transcript text cleaned for display (one paragraph, no links, bounded), or "" when there is none. */
export function voicemailWords(t: VoicemailTranscript | null | undefined): string {
  return t?.status === "ready" ? clean(t.text, 2000) : "";
}

export const VOICEMAIL_PENDING = "The transcript is not ready yet. Listen to the message instead.";

export interface VoicemailEmailContext {
  call: CallRow;
  recordingSecs: number | null;
  viewUrl: string | null;
  /** Block and Send to voicemail (or their undo); without it, `blockUrl` alone gives a Block action. */
  actions?: NumberAction[];
  /** @deprecated pass `actions`. */
  blockUrl?: string | null;
  /** The call in the Hub's call history; without it, "Open in call history" opens the call page. */
  historyUrl?: string | null;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
  /** What the caller said, when there is a transcript of the voicemail. */
  voicemailTranscript?: VoicemailTranscript | null;
  /** This Worker's origin, for the line icon. Without it the line chip is text only. */
  assetOrigin?: string | null;
  /** The owner's Google contact name for the caller's number, when the number is in the contacts. */
  contactName?: string | null;
  /** The line the call came in on; read from the row against the built-in default line when missing. */
  line?: Line;
}

export function composeVoicemailEmail(ctx: VoicemailEmailContext): Email {
  const { call } = ctx;
  const number = formatPhone(call.from_number);
  const idName = formatCallerName(clean(call.caller_name, 100));
  const contactName = (ctx.contactName ?? "").trim();
  const who = contactName || idName || number || "Unknown caller";
  const verification = carrierWords(call.caller_attestation, call.caller_attestation_validated);
  const numberIsHeading = who === number;
  const actions = ctx.actions ?? blockOnly(ctx.blockUrl);
  const length = formatLength(ctx.recordingSecs);
  const subject = clean(`Voicemail: ${who}${length ? ` (${length})` : ""}`, 70);
  const line = ctx.line ?? lineOfCall([BUILTIN_DEFAULT_LINE], call);
  const outcome = outcomeFor({
    route: "voicemail",
    endedBy: "",
    silent: false,
    durationSecs: ctx.recordingSecs,
    fallbackReason: call.fallback_reason,
    screening: call.screening,
    assistantName: ctx.assistantName,
  });
  const time = formatLocalTime(call.started_at ?? call.received_at);
  const meta = [length ? `${length} message` : "", ...ringMeta(call.app_ring_secs, call.cell_ring_secs)];
  const t = ctx.voicemailTranscript ?? null;
  const words = voicemailWords(t);
  const said = words !== "" ? noOrphan(`&ldquo;${escapeHtml(words)}&rdquo;`) : t?.status === "pending" ? noOrphan(escapeHtml(VOICEMAIL_PENDING)) : "";
  const saidText = words !== "" ? `"${words}"` : t?.status === "pending" ? VOICEMAIL_PENDING : "";
  // Listen only: the words, when there are any, are already in "What they said" above, so a Read
  // transcript button would only repeat them (and while they are pending, the panel says to listen).
  const media = mediaButtons(ctx.viewUrl, { recording: true, transcript: false });
  // Why it was voicemail, when that says more than the outcome line already does.
  const reason = call.fallback_reason || call.screening === "flagged" ? voicemailReason(call, ctx.assistantName) : "";

  const preheader = [`${line.name}.`, `${outcome.text}.`, length ? `${length} message.` : "", words !== "" ? `"${fitWords(words, 120)}"` : ""]
    .filter((p) => p !== "")
    .join(" ");
  return renderCallEmail(
    {
      subject,
      preheader,
      line,
      time,
      outcome,
      meta,
      metaText: meta.filter((m) => m !== "").join(". "),
      flags: [],
      name: who,
      details: [],
      // The number is shown once: as the name when nothing names the caller, otherwise as Callback. The
      // carrier's verdict sits beside it either way.
      headingNote: numberIsHeading ? verification : "",
      match: contactMatch(contactName, ""),
      contacts: numberIsHeading ? [] : contactDetails(null, call.from_number, verification),
      about: reason,
      said: said ? { title: "What they said", html: said, text: saidText } : null,
      nextStep: "Listen to the message.",
      nextTone: "neutral",
      actions,
      // Buttons for a call flagged as spam or a number on a list; quiet links otherwise.
      prominent: actionsProminent(actions, call.screening === "flagged" || call.fallback_reason === VOICEMAIL_LIST_REASON),
      extraPanels: [],
      facts: [],
      missing: [],
      media,
      historyUrl: ctx.historyUrl ?? ctx.viewUrl,
      quiet: [],
      notes: [],
    },
    ctx.assetOrigin,
  );
}

export interface VoicemailDeps {
  db: D1Database;
  send: (email: Email) => Promise<void>;
  origin: string;
  linkSecret: string;
  log: (event: string, data?: Record<string, unknown>) => void;
  assistantName?: string;
  /** The HUB_URL var as set (may be missing or empty). */
  hubUrl?: string;
  /**
   * CALL_EMAILS (digest.ts). In "daily" a voicemail gets no email of its own: it is on the daily list.
   * A voicemail carries no flags, so none of them goes out at once. Default "each".
   */
  callEmails?: CallEmails;
  /** Pause between the two send attempts; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for the transcript before sending without it (default TRANSCRIPT_WAIT_MS). */
  transcriptWaitMs?: number;
}

const RETRY_PAUSE_MS = 1000;

/**
 * Emails the owner about a saved voicemail, exactly once per call. Nothing is sent for a recording
 * shorter than two seconds. Never throws: a failed send releases the claim and is logged, because
 * answering the event with 5xx would also send it to the failover Worker.
 *
 * `transcript` is the transcription started for the same event (transcribe.ts), when it is switched on.
 * After the claim, the email waits for it at most `transcriptWaitMs`; a late one is shown as "not ready
 * yet", and a failed one as nothing (Listen is always there).
 */
export async function emailVoicemail(
  deps: VoicemailDeps,
  sessionId: string,
  recordingSecs: number | null,
  transcript?: Promise<VoicemailTranscript | null>,
): Promise<"emailed" | "skipped" | "duplicate" | "failed" | "deferred"> {
  if (recordingSecs !== null && recordingSecs < MIN_VOICEMAIL_SECONDS) return "skipped";
  if (!emailsEachCall(deps.callEmails ?? "each", false)) return "deferred";
  let claimed = false;
  try {
    claimed = await claimVoicemailEmail(deps.db, sessionId);
    if (!claimed) return "duplicate";
    const words = await transcriptWithin(transcript, deps.transcriptWaitMs ?? TRANSCRIPT_WAIT_MS);
    const call = await getCall(deps.db, sessionId);
    if (!call) {
      await releaseVoicemailEmail(deps.db, sessionId);
      return "skipped";
    }
    const viewUrl = await buildCallLink(deps.origin, deps.linkSecret, "view", sessionId, EMAIL_LINK_TTL_SECONDS);
    const state = await listState(deps.db, call.from_number);
    const actions = await numberActions(deps.origin, deps.linkSecret, call.from_number, state, EMAIL_LINK_TTL_SECONDS, deps.assistantName);
    const contact = call.from_number ? await lookupContact(deps.db, call.from_number).catch(() => null) : null;
    // The line the call came in on: its brand on the email, and its own summary address when it has one.
    const line = lineOfCall(await loadLines(deps.db, deps.log), call);
    const composed = composeVoicemailEmail({
      call,
      line,
      recordingSecs,
      viewUrl,
      actions,
      contactName: contact?.display_name ?? null,
      historyUrl: hubCallUrl(deps.hubUrl, sessionId),
      assistantName: deps.assistantName,
      assetOrigin: deps.origin,
      voicemailTranscript: words,
    });
    const email = line.summaryEmail ? { ...composed, to: line.summaryEmail } : composed;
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
