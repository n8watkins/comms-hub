// The private page for one call, and the audio route behind its player.
//
//   GET /calls/<session id>/<expiry>/<signature>   the page (who, when, summary, recording, transcript, actions)
//   GET /audio/<session id>/<expiry>/<signature>   the recording from R2, with range requests
//
// Both are reached only through links signed with LINK_SECRET (see links.ts). A link that is wrong,
// expired, or for a call that does not exist gets the same plain 403, so it never says whether a call
// exists. The audio is served by the Worker itself, never through a public bucket URL.
//
// The page follows the email's order (see emailkit.ts), with the recording right under the summary:
// the emails' Listen and Read transcript buttons land on #recording and #transcript. The recording is
// offered the same way as in the emails: a Listen button with the play icon (a small script plays it
// and adds a seek bar; without the script the browser's own player shows instead).

import { getCall, getTranscript, type CallRow, type TranscriptMessage } from "./calls";
import { VOICEMAIL_LIST_REASON, costShort, escapeHtml, formatLength, formatLocalTime, outcomeFor, ringMeta, silentWords, flagTone, type NumberAction, type Tone } from "./emailkit";
import { lookupContact } from "./google/contacts";
import {
  AUDIO_LINK_TTL_SECONDS,
  AUDIO_PATH,
  CALL_PAGE_PATH,
  PAGE_LINK_TTL_SECONDS,
  buildCallLink,
  buildListsLink,
  hubCallUrl,
  hubListsUrl,
  verifyCallLink,
  type CallLinkAction,
} from "./links";
import { listState, numberActions, type ListState } from "./blocklist";
import { copyRecording, getRecording, needsRetry, type RecordingDeps, type RecordingRow } from "./recordings";
import { PERIOD_LABELS, isPeriod } from "./retention";
import { assistantNameCapitalized } from "./assistant";
import { BUILTIN_DEFAULT_LINE, lineOfCall, loadLines, type Line } from "./lines";
import { DEFAULT_CENTS_PER_MINUTE } from "./limits";
import { formatCallerName, formatPhone } from "./phone";
import { clean } from "./summary";
import { flagItems, isSilent, showMissing, typeWords, type CallMedia } from "./summaryemail";
import { NAME_DIFFERS, carrierWords, contactDetails, contactMatch, factRows, nextStepFor, normalizeSummary, translationNote, type SummaryFields } from "./summaryfields";
import { SHARED_CSS, brandHtml, fieldIcon, nonce, numberActionsPage, tokenVars } from "./pagekit";
import { svgIcon, verdictIcon } from "./icons";
import { DARK, FONT_STACK, LIGHT, RADIUS, TAP } from "./tokens";
import { VOICEMAIL_PENDING, voicemailWords, type VoicemailTranscript } from "./voicemail";
import { voicemailTranscriptOf } from "./transcribe";

export interface CallPageDeps extends RecordingDeps {
  linkSecret: string;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
  /** The HUB_URL var as set: when usable, the page links "Open in call history" to the call there. */
  hubUrl?: string;
  /** The estimated rate, for the cost line. Defaults to the built-in rate. */
  centsPerMinute?: number;
  /** Runs work after the response (`ctx.waitUntil`). It must never throw. */
  background: (work: Promise<unknown>) => void;
}

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};

function forbidden(): Response {
  return new Response("This link is not valid or has expired.", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", ...SECURITY_HEADERS },
  });
}

interface SignedPath {
  sessionId: string;
  exp: number;
  sig: string;
}

/** Reads `/<prefix>/<session id>/<expiry>/<signature>`; null for any other shape. */
function readPath(pathname: string, prefix: string): SignedPath | null {
  const parts = pathname.split("/");
  if (parts.length !== 5 || parts[0] !== "" || `/${parts[1]}` !== prefix) return null;
  const [, , sessionId, exp, sig] = parts as [string, string, string, string, string];
  if (!/^\d{1,12}$/.test(exp) || sig.length === 0 || sig.length > 100) return null;
  return { sessionId, exp: Number(exp), sig };
}

async function authorize(url: URL, prefix: string, action: CallLinkAction, secret: string): Promise<string | null> {
  const parsed = readPath(url.pathname, prefix);
  if (!parsed) return null;
  const check = await verifyCallLink(secret, action, parsed.sessionId, parsed.exp, parsed.sig);
  return check === "ok" ? parsed.sessionId : null;
}

/** Whether the call page has a recording and a transcript to show, so an email offers only what exists. */
export async function callMedia(db: D1Database, sessionId: string): Promise<CallMedia> {
  const [recording, messages] = await Promise.all([getRecording(db, sessionId).catch(() => null), getTranscript(db, sessionId).catch(() => [])]);
  return { recording: recording !== null, transcript: messages.some((m) => m.role !== "system" && m.role !== "tool") };
}

// -- The page -----------------------------------------------------------------------------------

/** The same icons as the email buttons (icons.ts), drawn inline so they follow the text color. */
const PLAY_ICON = svgIcon("listen");
const PAUSE_ICON = svgIcon("pause", 18, "ico off");
const DOC_ICON = svgIcon("transcript");
/** A field label with its muted icon; a label without one is indented so the words line up. */
function dtHtml(label: string, indent = true): string {
  const icon = fieldIcon(label);
  return `<dt${icon || !indent ? "" : ' class="noi"'}>${icon}${escapeHtml(label)}</dt>`;
}

/** The carrier's verdict after its shield (a check only when fully verified); the words wrap under themselves. */
function verdictHtml(words: string): string {
  return `${svgIcon(verdictIcon(words), 14, "dico")}<span>${escapeHtml(words)}</span>`;
}

/** An email address that may break only at the @, never mid-word. */
function emailHtml(value: string): string {
  const at = value.indexOf("@");
  return at > 0 ? `${escapeHtml(value.slice(0, at))}<wbr>${escapeHtml(value.slice(at))}` : escapeHtml(value);
}

/** The person before the contact match. */
const MATCH_ICON = svgIcon("contact", 16, "dico");

const CSS = `
:root{${tokenVars(LIGHT)};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{${tokenVars(DARK)}}}
*{box-sizing:border-box}
html{scroll-padding-top:12px}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 ${FONT_STACK};-webkit-text-size-adjust:100%}
main{max-width:36rem;margin:0 auto;padding:12px 8px 32px}
.card{background:var(--card);border:1px solid var(--line);border-radius:${RADIUS.card}px;padding:20px;margin:0 0 12px}
.card:target{outline:2px solid var(--action);outline-offset:2px}
${SHARED_CSS}
h1{font-size:22px;line-height:28px;margin:18px 0 0;overflow-wrap:break-word}
h2{font-size:15px;line-height:22px;margin:0 0 10px}
p,dd,li{margin:0;text-wrap:pretty}
.strip{display:flex;align-items:center;justify-content:space-between;gap:8px}
.time{font-size:13px;line-height:18px;color:var(--ink2);text-align:right}
.flagged{margin:14px 0 0;padding:12px 14px 14px;border-radius:${RADIUS.control}px;background:var(--danger-soft)}
.flagged h2{margin:0;font-size:18px;line-height:24px;font-weight:800;color:var(--danger-ink)}
.flagged.care{background:var(--care-soft)}.flagged.care h2{color:var(--care-ink)}
.flagged.warn{background:var(--warn-soft)}.flagged.warn h2{color:var(--warn-ink)}
.flagged ul{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.outcome{margin:14px 0 0;padding:10px 14px;border-radius:${RADIUS.control}px;background:var(--soft)}
.flagged+.outcome{margin-top:10px}
.outcome b{display:block;font-size:16px;line-height:22px;font-weight:600}
.outcome.ok b{color:var(--ok);font-weight:700}
.outcome.warn{background:var(--warn-soft)}.outcome.warn b{color:var(--warn-ink);font-weight:700}
.outcome.danger{background:var(--danger-soft)}.outcome.danger b{color:var(--danger-ink);font-weight:700}
.meta{display:block;font-size:13px;line-height:18px;color:var(--ink2);margin-top:2px}
.nw{white-space:nowrap}
.sub{color:var(--ink2);font-size:15px;line-height:22px}
.contact{margin:10px 0 0;display:grid;grid-template-columns:128px 1fr;align-items:baseline}
.contact dt,.contact dd{padding:3px 0;border:0}
.contact a{color:var(--action);font-weight:600;text-decoration:none;white-space:nowrap}
.flag{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;line-height:18px;font-weight:700;border:1px solid #aab2c0;color:var(--ink);background:var(--card)}
.flag.block{background:var(--danger);border-color:var(--danger);color:var(--on-danger)}
.flag.care{background:var(--care);border-color:var(--care);color:var(--on-care)}
.about{margin:14px 0 0}
.lang{margin:4px 0 0;font-size:13px;line-height:18px;font-weight:600;color:var(--ink2)}
.lang.tlang{margin:0 0 10px}
.panel{margin:16px 0 0;padding:12px 14px 14px;border-radius:${RADIUS.control}px;background:var(--soft)}
.panel h2{font-size:13px;line-height:18px;margin:0 0 4px}
.panel.warn{background:var(--warn-soft);color:var(--warn-ink)}
.panel ul{margin:0;padding-left:1.2rem}
dl{margin:0;display:grid;grid-template-columns:128px 1fr;align-items:baseline}
dt,dd{margin:0;padding:8px 0;border-top:1px solid var(--line);line-height:22px}
dt:first-of-type,dd:first-of-type{border-top:0}
dt{color:var(--ink2);font-size:14px;padding-right:12px;white-space:nowrap}
dt.noi{padding-left:22px}
.match .dico{margin:0 6px 0 -22px}
dd{font-size:15px;overflow-wrap:break-word;min-width:0}
.details .panel{margin-top:12px}
h2.ih{display:flex;align-items:center;gap:8px}
.icons{display:inline-flex}
.listen{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:${TAP + 4}px;margin:0;padding:12px 10px;border-radius:${RADIUS.control}px;border:2px solid #b9c6da;background:var(--card);color:var(--action);font:700 15px/20px ${FONT_STACK};cursor:pointer}
@media (prefers-color-scheme:dark){.listen{border-color:var(--line)}}
.contact .note,.vnote{display:flex;align-items:flex-start;font-size:13px;line-height:18px;font-weight:600;color:var(--ink2)}
.contact .note .dico,.vnote .dico{margin:2px 5px 0 0;vertical-align:0}
.contact .note.ok{color:var(--ok)}.contact .note.warn{color:var(--warn-ink)}
.vnote{margin:2px 0 0}
.vnote.ok{color:var(--ok)}.vnote.warn{color:var(--warn-ink)}
.match{margin:6px 0 0;padding-left:22px;color:var(--ink2);font-size:14px;line-height:21px}
.differs{display:inline-block;margin-top:6px;padding:2px 10px;border:1px solid #aab2c0;border-radius:999px;font-size:13px;line-height:18px;font-weight:600;color:var(--ink)}
.listen:focus-visible{outline:3px solid var(--action);outline-offset:2px}
.listen .len{font-weight:600;opacity:.85}
.seek{display:flex;align-items:center;gap:10px;margin:12px 0 0;font-size:13px;color:var(--ink2);font-variant-numeric:tabular-nums}
.seek input{flex:1;min-width:0;height:${TAP}px;margin:0;accent-color:var(--action)}
.player[hidden],.seek[hidden]{display:none}
audio{display:block;width:100%}
.none{color:var(--ink2)}
.said{font-size:17px;line-height:26px}
.msg{margin:0 0 10px;padding:10px 12px;border-radius:12px;overflow-wrap:break-word;white-space:pre-wrap;background:var(--soft)}
.msg.caller{background:var(--card);border:1px solid var(--line)}
.msg:last-child{margin-bottom:0}
.who{display:block;font-size:13px;font-weight:700;color:var(--ink2);margin:0 0 2px}
.foot{margin:0;padding:0 21px}
`;

/** Plays the recording from the Listen button, with a seek bar; the native player is the fallback. */
const PLAYER_SCRIPT = `(function(){var a=document.getElementById("rec");if(!a)return;var p=document.getElementById("player"),b=document.getElementById("play"),s=document.getElementById("seek"),r=document.getElementById("pos"),t=document.getElementById("tm"),l=b.querySelector(".lbl"),n=b.querySelector(".len"),i=b.querySelector(".icons");
function f(x){x=Math.max(0,Math.round(x||0));return Math.floor(x/60)+":"+String(x%60).padStart(2,"0")}
function d(){return isFinite(a.duration)&&a.duration>0?a.duration:Number(a.dataset.len)||0}
a.removeAttribute("controls");a.hidden=true;p.hidden=false;
function u(){r.max=String(d());r.value=String(a.currentTime);t.textContent=f(a.currentTime)+" / "+f(d())}
function m(){var on=!a.paused;l.textContent=on?"Pause":"Listen";i.children[0].classList.toggle("off",on);i.children[1].classList.toggle("off",!on);b.setAttribute("aria-pressed",on?"true":"false")}
b.addEventListener("click",function(){s.hidden=false;if(a.paused)a.play();else a.pause()});
a.addEventListener("play",m);a.addEventListener("pause",m);a.addEventListener("ended",m);
a.addEventListener("timeupdate",u);a.addEventListener("loadedmetadata",function(){u();n.textContent=f(d())});
r.addEventListener("input",function(){a.currentTime=Number(r.value)});m();})();`;

const TONE_CLASS: Record<Tone, string> = { neutral: "", ok: " ok", warn: " warn", danger: " danger" };

function relative(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** The time, allowed to break only between the day and the clock, so the brand row fits a 320 px phone. */
function timeHtml(time: string): string {
  return nw(time.replace(/^(.*?, \w+ \d+,) (.*)$/, "$1\n$2").split("\n")).replace(/ &middot; /g, " ");
}

function nw(parts: string[]): string {
  return parts
    .filter((p) => p !== "")
    .map((p) => `<span class="nw">${escapeHtml(p)}</span>`)
    .join(" &middot; ");
}

function messagesHtml(call: CallRow, messages: TranscriptMessage[], assistant: string | undefined): string {
  const shown = messages.filter((m) => m.role !== "system" && m.role !== "tool");
  if (shown.length === 0) return `<p class="none">No transcript was saved for this call.</p>`;
  const first = shown.map((m) => (m.sentAt ? Date.parse(m.sentAt) : NaN)).find((t) => !Number.isNaN(t));
  const startedMs = call.started_at ? Date.parse(call.started_at) : NaN;
  // Times are relative to the call's start; if that is unknown, to the first message.
  const origin = !Number.isNaN(startedMs) && first !== undefined && first >= startedMs ? startedMs : (first ?? NaN);
  return shown
    .map((m) => {
      const isAssistant = m.role === "assistant";
      const name = isAssistant ? assistantNameCapitalized(assistant) : m.role === "user" ? "Caller" : clean(m.role, 20) || "Other";
      const at = m.sentAt ? Date.parse(m.sentAt) : NaN;
      const time = Number.isNaN(at) || Number.isNaN(origin) ? "" : ` · ${relative((at - origin) / 1000)}`;
      return `<p class="msg ${isAssistant ? "assistant" : "caller"}"><span class="who">${escapeHtml(name)}${time}</span>${escapeHtml(m.content)}</p>`;
    })
    .join("");
}

/** The recording: a Listen button like the emails', a seek bar once it plays, and the native player as fallback. */
function audioHtml(recording: RecordingRow | null, audioUrl: string | null, lengthSecs: number | null): string {
  if (recording?.removed_at) {
    const label = isPeriod(recording.removed_after) && recording.removed_after !== "forever" ? PERIOD_LABELS[recording.removed_after] : null;
    return `<p class="none">${label ? `Recording removed after ${escapeHtml(label)}.` : "The recording was removed."}</p>`;
  }
  if (!(recording?.stored_at && audioUrl)) return `<p class="none">The recording is still being saved. Reload this page in a minute.</p>`;
  const len = lengthSecs !== null && lengthSecs > 0 ? relative(lengthSecs) : "";
  return `<audio id="rec" controls preload="metadata" src="${escapeHtml(audioUrl)}"${lengthSecs ? ` data-len="${Math.round(lengthSecs)}"` : ""}></audio>
<div id="player" class="player" hidden><button id="play" class="listen" type="button" aria-pressed="false"><span class="icons">${PLAY_ICON}${PAUSE_ICON}</span><span class="lbl">Listen</span><span class="len">${escapeHtml(len)}</span></button>
<div id="seek" class="seek" hidden><input id="pos" type="range" min="0" max="${Math.round(lengthSecs ?? 0)}" step="0.1" value="0" aria-label="Position in the recording"><span id="tm">0:00 / ${escapeHtml(len || "0:00")}</span></div></div>`;
}

export interface CallPageInput {
  call: CallRow;
  summary: SummaryFields | null;
  messages: TranscriptMessage[];
  recording: RecordingRow | null;
  /** The signed audio link, present once the recording is stored. */
  audioUrl: string | null;
  /** Block and Send to voicemail (or their undo) for the caller's number; empty when there is no number. */
  actions: NumberAction[];
  /** Where the number stands on the two lists, for the words next to the actions. */
  state?: ListState;
  /** The page of both lists (the Hub's, or the signed one), or null. */
  listsUrl?: string | null;
  /** The call in the Hub's call history, or null without a Hub. */
  historyUrl?: string | null;
  /** The owner's Google contact name for the caller's number, when the number is in the contacts. */
  contactName?: string | null;
  assistantName?: string;
  centsPerMinute: number;
  /** What a voicemail caller said; see VoicemailTranscript. Omitted or null: no such block. */
  voicemailTranscript?: VoicemailTranscript | null;
  /** The retention period the transcript and summary were removed after ("" when unknown), or null when not removed. */
  transcriptRemovedAfter?: string | null;
  /** The nonce of the page's style and script elements. */
  nonce: string;
  /** The line the call came in on; read from the row against the built-in default line when missing. */
  line?: Line;
}

/** The call page's HTML. Pure: everything it shows is passed in. */
export function renderCallPage(input: CallPageInput): string {
  const { call, summary } = input;
  const isVoicemail = call.route === "voicemail";
  const line = input.line ?? lineOfCall([BUILTIN_DEFAULT_LINE], call);
  const number = formatPhone(call.from_number);
  const idName = formatCallerName(clean(call.caller_name, 100));
  const silent = summary !== null && isSilent(summary);
  const contactName = (input.contactName ?? "").trim();
  const name = (silent ? contactName : summary?.callerName || contactName || idName) || number || "Unknown caller";
  const verification = carrierWords(call.caller_attestation, call.caller_attestation_validated);
  const vClass = (words: string): string => (words === "Number verified by carrier" ? " ok" : words === "Not verified" ? " warn" : "");
  const match = contactMatch(contactName, silent ? "" : (summary?.callerName ?? ""));
  const duration = isVoicemail ? call.recording_secs : (call.duration_secs ?? call.recording_secs);
  const length = formatLength(duration);
  const outcome = outcomeFor({
    route: call.route,
    endedBy: summary?.endedBy ?? "",
    silent,
    durationSecs: duration,
    fallbackReason: call.fallback_reason,
    screening: call.screening,
    assistantName: input.assistantName,
    answeredBy: call.answered_by,
  });
  // How long the owner's phones rang comes last: who answered, or that nobody did, is in the outcome.
  const rang = ringMeta(call.app_ring_secs, call.cell_ring_secs);
  const meta = isVoicemail
    ? [length ? `${length} message` : "", ...rang]
    : [length ? `${length} call` : "", call.route === "assistant" ? costShort(call.duration_secs, input.centsPerMinute) : "", ...rang];
  const details = summary && !silent ? [[typeWords(summary), summary.callerTitle, summary.organization !== name ? summary.organization : ""]] : [];
  // The summary is always in English; when the caller spoke another language, the page says so.
  const translation = silent ? "" : translationNote(summary);
  // The number is shown once: as the name when there is no name, otherwise as a labeled contact detail.
  // The carrier's verdict sits beside it either way.
  const numberIsHeading = name === number;
  const contacts = numberIsHeading ? contactDetails(silent ? null : summary, null) : contactDetails(silent ? null : summary, call.from_number, verification);
  // A silent call has nothing to do but decide about the number.
  const nextStep = silent ? "" : summary ? nextStepFor(summary) : isVoicemail ? "Listen to the message." : "";

  const flags = summary && !silent ? flagItems(summary) : [];
  const flagsHtml =
    flags.length > 0
      ? `<section class="flagged${flagTone(flags) === "danger" ? "" : ` ${flagTone(flags)}`}"><h2>Flagged</h2><ul>${flags.map((x) => `<li class="flag ${x.level}">${escapeHtml(x.label)}</li>`).join("")}</ul></section>`
      : "";
  const about = silent
    ? silentWords(summary?.endedBy ?? "", input.assistantName)
    : call.route === "human" && summary === null
      ? `You took this call yourself, so there is no summary or transcript from ${assistantNameCapitalized(input.assistantName)}.`
      : (summary?.gist ?? "");
  const contactHtml =
    contacts.length > 0
      ? `<dl class="contact">${contacts
          .map(
            (c) =>
              `${dtHtml(c.label)}<dd>${c.tel ? `<a href="tel:${escapeHtml(c.tel)}">${escapeHtml(c.value)}</a>` : c.value.includes("@") ? emailHtml(c.value) : escapeHtml(c.value)}${c.note ? `<span class="note${vClass(c.note)}">${verdictHtml(c.note)}</span>` : ""}</dd>`,
          )
          .join("")}</dl>`
      : "";
  const matchHtml = match.matches
    ? `<div class="match"><p>${MATCH_ICON}${escapeHtml(match.matches)}</p>${match.said ? `<p>${escapeHtml(match.said)}</p>` : ""}${match.differs ? `<span class="differs">${escapeHtml(NAME_DIFFERS)}</span>` : ""}</div>`
    : "";
  const listed = input.state?.blocked ? "This number is blocked." : input.state?.voicemail ? "This number goes straight to voicemail." : "";
  // Buttons where they may well be wanted (flagged, silent, spam, on a list); quiet links on an ordinary call.
  const prominent =
    silent ||
    flagItems(summary ?? normalizeSummary({})).length > 0 ||
    summary?.isSpam === true ||
    call.screening === "flagged" ||
    call.fallback_reason === VOICEMAIL_LIST_REASON ||
    Boolean(input.state?.blocked || input.state?.voicemail);
  const actionsHtml = numberActionsPage(input.actions, input.listsUrl ?? null, nextStep !== "", prominent);
  const nextHtml =
    nextStep || actionsHtml
      ? `<div class="panel"><h2>${nextStep ? "Next step" : "This number"}</h2>${nextStep ? `<p>${escapeHtml(nextStep)}</p>` : ""}${listed ? `<p class="none">${escapeHtml(listed)}</p>` : ""}${actionsHtml}</div>`
      : "";

  const head = `<article class="card">
<div class="strip">${brandHtml(line)}<span class="time">${timeHtml(formatLocalTime(call.started_at ?? call.received_at))}</span></div>
${flagsHtml}
<div class="outcome${TONE_CLASS[outcome.tone]}"><b>${escapeHtml(outcome.text)}</b>${meta.some((m) => m !== "") ? `<span class="meta">${nw(meta)}</span>` : ""}</div>
<h1>${escapeHtml(name)}</h1>
${details
  .filter((parts) => parts.some((p) => p !== ""))
  .map((parts) => `<p class="sub">${nw(parts)}</p>`)
  .join("\n")}
${numberIsHeading && verification ? `<p class="vnote${vClass(verification)}">${verdictHtml(verification)}</p>` : ""}
${matchHtml}
${contactHtml}
${about ? `<p class="about">${escapeHtml(about)}</p>` : ""}
${translation ? `<p class="lang">${escapeHtml(translation)}</p>` : ""}
${nextHtml}
</article>`;

  const recordingHtml = input.recording
    ? `<section class="card" id="recording"><h2>Recording</h2>${audioHtml(input.recording, input.audioUrl, duration)}</section>`
    : "";

  const words = voicemailWords(input.voicemailTranscript);
  const saidHtml =
    isVoicemail && input.voicemailTranscript
      ? `<section class="card" id="transcript"><h2 class="ih">${DOC_ICON}What they said</h2>${words !== "" ? `<p class="said">&ldquo;${escapeHtml(words)}&rdquo;</p>` : `<p class="none">${escapeHtml(VOICEMAIL_PENDING)}</p>`}</section>`
      : "";

  const facts = summary && !silent ? factRows(summary).filter(([, v]) => v !== "") : [];
  const missing = summary && !silent && showMissing(summary) ? summary.missing : [];
  const detailsHtml =
    facts.length > 0 || missing.length > 0
      ? `<section class="card details"><h2>Details</h2>${facts.length > 0 ? `<dl>${facts.map(([k, v]) => `${dtHtml(k, facts.some(([l]) => fieldIcon(l) !== ""))}<dd>${escapeHtml(v)}</dd>`).join("")}</dl>` : ""}${
          missing.length > 0 ? `<div class="panel warn"><h2>Still missing</h2><ul>${missing.map((m) => `<li>${escapeHtml(m)}</li>`).join("")}</ul></div>` : ""
        }</section>`
      : "";

  // A voicemail has no conversation; its words are in "What they said" above. A call the owner took
  // himself has no assistant conversation either.
  const removedAfter = input.transcriptRemovedAfter;
  const transcriptHtml =
    removedAfter != null
      ? `<section class="card" id="transcript"><h2 class="ih">${DOC_ICON}Transcript</h2><p class="none">${
          isPeriod(removedAfter) && removedAfter !== "forever"
            ? `Transcript and summary removed after ${escapeHtml(PERIOD_LABELS[removedAfter].toLowerCase())}.`
            : "The transcript and summary were removed."
        }</p></section>`
      : (isVoicemail || call.route === "human") && input.messages.length === 0
      ? ""
      : `<section class="card" id="transcript"><h2 class="ih">${DOC_ICON}Transcript</h2>${
          translation && summary && input.messages.some((m) => m.role !== "system" && m.role !== "tool") ? `<p class="lang tlang">As spoken, in ${escapeHtml(summary.spokenLanguage)}. The summary above is in English.</p>` : ""
        }${messagesHtml(call, input.messages, input.assistantName)}</section>`;

  const footHtml = input.historyUrl ? `<p class="foot"><a class="textlink" href="${escapeHtml(input.historyUrl)}">Open in call history</a></p>` : "";
  const hasPlayer = Boolean(input.recording?.stored_at && input.audioUrl);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(`Call from ${name}`)}</title>
<style nonce="${input.nonce}">${CSS}</style></head>
<body><main>
${head}
${recordingHtml}
${saidHtml}
${detailsHtml}
${transcriptHtml}
${footHtml}
</main>${hasPlayer ? `<script nonce="${input.nonce}">${PLAYER_SCRIPT}</script>` : ""}</body></html>`;
}

async function loadSummary(db: D1Database, sessionId: string): Promise<SummaryFields | null> {
  const row = await db
    .prepare("SELECT summary_json FROM insights WHERE call_session_id = ?1 ORDER BY received_at DESC LIMIT 1")
    .bind(sessionId)
    .first<{ summary_json: string }>();
  if (!row) return null;
  try {
    const parsed: unknown = JSON.parse(row.summary_json);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? normalizeSummary(parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function page(html: string): Response {
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS } });
}

export async function handleCallPage(request: Request, deps: CallPageDeps): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return forbidden();
  const url = new URL(request.url);
  const sessionId = await authorize(url, CALL_PAGE_PATH, "view", deps.linkSecret);
  if (!sessionId) return forbidden();

  let call: CallRow | null;
  try {
    call = await getCall(deps.db, sessionId);
  } catch (error) {
    deps.log("call_page_error", { message: String(error) });
    return forbidden();
  }
  if (!call) return forbidden();

  const [summary, messages, recording, state, contact, transcriptRemoved, lines] = await Promise.all([
    loadSummary(deps.db, sessionId).catch(() => null),
    getTranscript(deps.db, sessionId).catch(() => []),
    getRecording(deps.db, sessionId).catch(() => null),
    listState(deps.db, call.from_number),
    call.from_number ? lookupContact(deps.db, call.from_number).catch(() => null) : Promise.resolve(null),
    // Its own query, so the page still opens on a database without migration 0023.
    deps.db
      .prepare("SELECT transcript_removed_at, transcript_removed_after FROM calls WHERE call_session_id = ?1")
      .bind(sessionId)
      .first<{ transcript_removed_at: string | null; transcript_removed_after: string | null }>()
      .catch(() => null),
    loadLines(deps.db),
  ]);

  // A copy that failed earlier is tried again through the API, in the background.
  if (needsRetry(recording)) deps.background(copyRecording(deps, sessionId, [], recording?.recording_id ?? null));

  const origin = url.origin;
  const audioUrl = recording?.stored_at && !recording.removed_at ? await buildCallLink(origin, deps.linkSecret, "audio", sessionId, AUDIO_LINK_TTL_SECONDS) : null;
  const actions = await numberActions(origin, deps.linkSecret, call.from_number, state, PAGE_LINK_TTL_SECONDS, deps.assistantName);
  const listsUrl = hubListsUrl(deps.hubUrl) ?? (await buildListsLink(origin, deps.linkSecret, PAGE_LINK_TTL_SECONDS));

  const n = nonce();
  const res = page(
    renderCallPage({
      call,
      summary,
      messages,
      recording,
      audioUrl,
      actions,
      state,
      listsUrl,
      historyUrl: hubCallUrl(deps.hubUrl, sessionId),
      contactName: contact?.display_name ?? null,
      assistantName: deps.assistantName,
      centsPerMinute: deps.centsPerMinute ?? DEFAULT_CENTS_PER_MINUTE,
      // Stored by transcribe.ts after the voicemail; null while transcription is off or it failed.
      voicemailTranscript: voicemailTranscriptOf(call),
      transcriptRemovedAfter: transcriptRemoved?.transcript_removed_at ? (transcriptRemoved.transcript_removed_after ?? "") : null,
      nonce: n,
      line: lineOfCall(lines, call),
    }),
  );
  res.headers.set(
    "content-security-policy",
    `default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return res;
}

// -- The audio ----------------------------------------------------------------------------------

type ByteRange = { offset: number; length: number };

/** A single `bytes=` range against a file of `size` bytes; "none" for no usable header, "bad" when unsatisfiable. */
export function parseRange(header: string | null, size: number): ByteRange | "none" | "bad" {
  if (!header) return "none";
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return "none";
  const [, a = "", b = ""] = m;
  if (a === "" && b === "") return "none";
  if (a === "") {
    const suffix = Number(b);
    if (suffix === 0) return "bad";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const start = Number(a);
  if (start >= size) return "bad";
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (end < start) return "none";
  return { offset: start, length: end - start + 1 };
}

export async function handleAudio(request: Request, deps: Pick<CallPageDeps, "db" | "bucket" | "linkSecret" | "log">): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return forbidden();
  const sessionId = await authorize(new URL(request.url), AUDIO_PATH, "audio", deps.linkSecret);
  if (!sessionId) return forbidden();
  const recording = await getRecording(deps.db, sessionId).catch(() => null);
  if (!recording?.stored_at || !recording.r2_key) return forbidden();
  const head = await deps.bucket.head(recording.r2_key);
  if (!head) return forbidden();

  const headers = new Headers({
    ...SECURITY_HEADERS,
    "content-type": recording.content_type ?? head.httpMetadata?.contentType ?? "audio/mpeg",
    "accept-ranges": "bytes",
    etag: head.httpEtag,
    "content-security-policy": "default-src 'none'",
  });
  const range = parseRange(request.headers.get("range"), head.size);
  if (range === "bad") {
    headers.set("content-range", `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range === "none") {
    headers.set("content-length", String(head.size));
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    const object = await deps.bucket.get(recording.r2_key);
    return object ? new Response(object.body, { status: 200, headers }) : forbidden();
  }
  headers.set("content-length", String(range.length));
  headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
  if (request.method === "HEAD") return new Response(null, { status: 206, headers });
  const object = await deps.bucket.get(recording.r2_key, { range });
  return object ? new Response(object.body, { status: 206, headers }) : forbidden();
}
