// The private page for one call, and the audio route behind its player.
//
//   GET /calls/<session id>/<expiry>/<signature>   the page (who, when, summary, recording, transcript, block)
//   GET /audio/<session id>/<expiry>/<signature>   the recording from R2, with range requests
//
// Both are reached only through links signed with LINK_SECRET (see links.ts). A link that is wrong,
// expired, or for a call that does not exist gets the same plain 403, so it never says whether a call
// exists. The audio is served by the Worker itself, never through a public bucket URL.
//
// The page follows the email's order (see emailkit.ts), with the recording right under the summary:
// the emails' Listen and Read transcript buttons land on #recording and #transcript.

import { getCall, getTranscript, type CallRow, type TranscriptMessage } from "./calls";
import { costShort, escapeHtml, formatLength, formatLocalTime, outcomeFor, ringMeta, type Tone } from "./emailkit";
import {
  AUDIO_LINK_TTL_SECONDS,
  AUDIO_PATH,
  CALL_PAGE_PATH,
  PAGE_LINK_TTL_SECONDS,
  buildCallLink,
  buildLink,
  verifyCallLink,
  type CallLinkAction,
} from "./links";
import { isBlocked } from "./blocklist";
import { copyRecording, getRecording, needsRetry, type RecordingDeps, type RecordingRow } from "./recordings";
import { assistantNameCapitalized } from "./assistant";
import { BRAND_PATH, ICON_SIZE, LINES, lineFor, type Line } from "./lines";
import { DEFAULT_CENTS_PER_MINUTE } from "./limits";
import { formatPhone } from "./phone";
import { clean } from "./summary";
import { flagLevel, isSilent, showMissing, typeWords, type CallMedia } from "./summaryemail";
import { FLAG_LABELS, factRows, isBlockFirst, nextStepFor, normalizeSummary, type SummaryFields } from "./summaryfields";
import { DARK, FONT_STACK, LIGHT, RADIUS, TAP, type Palette } from "./tokens";
import { VOICEMAIL_PENDING, voicemailWords, type VoicemailTranscript } from "./voicemail";

export interface CallPageDeps extends RecordingDeps {
  linkSecret: string;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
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

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function vars(p: Palette): string {
  return `--page:${p.page};--card:${p.card};--line:${p.line};--ink:${p.ink};--ink2:${p.ink2};--soft:${p.soft};--action:${p.action};--on-action:${p.onAction};--danger:${p.danger};--on-danger:${p.onDanger};--danger-soft:${p.dangerSoft};--danger-ink:${p.dangerInk};--care:${p.care};--on-care:${p.onCare};--care-soft:${p.careSoft};--care-ink:${p.careInk};--warn-soft:${p.warnSoft};--warn-ink:${p.warnInk};--ok:${p.ok}`;
}

const LINE_CSS = Object.values(LINES)
  .map((l) => `.chip.l-${l.id}{background:${l.chipBg};color:${l.chipFg}}`)
  .join("");

const CSS = `
:root{${vars(LIGHT)};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{${vars(DARK)}}.chip{box-shadow:inset 0 0 0 1px rgba(255,255,255,.16)}}
*{box-sizing:border-box}
html{scroll-padding-top:12px}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 ${FONT_STACK};-webkit-text-size-adjust:100%}
main{max-width:36rem;margin:0 auto;padding:12px 8px 32px}
.card{background:var(--card);border:1px solid var(--line);border-radius:${RADIUS.card}px;padding:20px;margin:0 0 12px}
.card:target{outline:2px solid var(--action);outline-offset:2px}
h1{font-size:22px;line-height:28px;margin:18px 0 0;overflow-wrap:anywhere}
h2{font-size:15px;line-height:22px;margin:0 0 10px}
p,dd,li{margin:0;text-wrap:pretty}
.strip{display:flex;align-items:center;justify-content:space-between;gap:8px}
.chip{display:inline-flex;align-items:center;gap:8px;padding:4px 11px;border-radius:8px;font-size:13px;line-height:20px;font-weight:700;white-space:nowrap}
.chip.icon{padding-left:4px}
.chip img{display:block;border-radius:5px}
${LINE_CSS}
.time{font-size:13px;color:var(--ink2);white-space:nowrap;text-align:right}
.outcome{margin:12px 0 0;padding:10px 14px;border-radius:${RADIUS.control}px;background:var(--soft)}
.outcome b{display:block;font-size:16px;line-height:22px;font-weight:600}
.outcome.ok b{color:var(--ok);font-weight:700}
.outcome.warn{background:var(--warn-soft)}.outcome.warn b{color:var(--warn-ink);font-weight:700}
.outcome.danger{background:var(--danger-soft)}.outcome.danger b{color:var(--danger-ink);font-weight:700}
.meta{display:block;font-size:13px;line-height:18px;color:var(--ink2);margin-top:2px}
.nw{white-space:nowrap}
.sub{color:var(--ink2);font-size:15px;line-height:22px}
.flags{margin:14px 0 0}
.flags h2{font-size:13px;line-height:18px;color:var(--ink2);margin:0 0 6px}
.flags ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.flags+.about{margin-top:16px}
.flag{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;line-height:18px;font-weight:700;border:1px solid #aab2c0;color:var(--ink);background:var(--card)}
.flag.block{background:var(--danger);border-color:var(--danger);color:var(--on-danger)}
.flag.care{background:var(--care);border-color:var(--care);color:var(--on-care)}
.about{margin:14px 0 0}
.panel{margin:16px 0 0;padding:12px 14px 14px;border-radius:${RADIUS.control}px;background:var(--soft)}
.panel h2{font-size:13px;line-height:18px;margin:0 0 4px}
.panel.danger{background:var(--danger-soft)}.panel.danger h2{color:var(--danger-ink)}
.panel.care{background:var(--care-soft)}.panel.care h2{color:var(--care-ink)}
.panel.warn{background:var(--warn-soft);color:var(--warn-ink)}
.panel ul{margin:0;padding-left:1.2rem}
.btn{display:block;margin:12px 0 0;min-height:${TAP + 4}px;padding:12px 10px;border-radius:${RADIUS.control}px;font-weight:700;font-size:15px;line-height:20px;text-align:center;text-decoration:none;border:2px solid var(--danger);background:var(--danger);color:var(--on-danger)}
.btn:focus-visible,.quiet a:focus-visible{outline:3px solid var(--action);outline-offset:2px}
dl{margin:0;display:grid;grid-template-columns:104px 1fr}
dt,dd{margin:0;padding:8px 0;border-top:1px solid var(--line);line-height:22px}
dt:first-of-type,dd:first-of-type{border-top:0}
dt{color:var(--ink2);font-size:14px;padding-right:12px}
dd{font-size:15px;overflow-wrap:anywhere}
.details .panel{margin-top:12px}
audio{display:block;width:100%}
.none{color:var(--ink2)}
.said{font-size:17px;line-height:26px}
.msg{margin:0 0 10px;padding:10px 12px;border-radius:12px;overflow-wrap:anywhere;white-space:pre-wrap;background:var(--soft)}
.msg.caller{background:var(--card);border:1px solid var(--line)}
.msg:last-child{margin-bottom:0}
.who{display:block;font-size:13px;font-weight:700;color:var(--ink2);margin:0 0 2px}
.quiet{margin:0;padding:0 21px}
.quiet a{display:inline-block;padding:10px 0;min-height:${TAP}px;font-weight:700;font-size:14px;line-height:24px;color:var(--danger)}
.quiet span{color:var(--ink2);font-size:14px}
`;

const TONE_CLASS: Record<Tone, string> = { neutral: "", ok: " ok", warn: " warn", danger: " danger" };

function relative(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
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

function chipHtml(line: Line): string {
  const img = line.icon
    ? `<img src="${BRAND_PATH}/${line.icon.x1}" srcset="${BRAND_PATH}/${line.icon.x1} 1x, ${BRAND_PATH}/${line.icon.x2} 2x" width="${ICON_SIZE}" height="${ICON_SIZE}" alt="">`
    : "";
  return `<span class="chip l-${line.id}${line.icon ? " icon" : ""}">${img}${escapeHtml(line.name)}</span>`;
}

function audioHtml(recording: RecordingRow | null, audioUrl: string | null): string {
  if (recording?.stored_at && audioUrl) return `<audio controls preload="metadata" src="${escapeHtml(audioUrl)}"></audio>`;
  return `<p class="none">The recording is still being saved. Reload this page in a minute.</p>`;
}

export interface CallPageInput {
  call: CallRow;
  summary: SummaryFields | null;
  messages: TranscriptMessage[];
  recording: RecordingRow | null;
  /** The signed audio link, present once the recording is stored. */
  audioUrl: string | null;
  /** The signed block (or unblock) link, or null when the call has no number. */
  blockUrl: string | null;
  blocked: boolean;
  assistantName?: string;
  centsPerMinute: number;
  /** What a voicemail caller said; see VoicemailTranscript. Omitted or null: no such block. */
  voicemailTranscript?: VoicemailTranscript | null;
  /** The nonce of the page's one style element. */
  nonce: string;
}

/** The call page's HTML. Pure: everything it shows is passed in. */
export function renderCallPage(input: CallPageInput): string {
  const { call, summary } = input;
  const isVoicemail = call.route === "voicemail";
  const line = lineFor(call.to_number);
  const number = formatPhone(call.from_number);
  const idName = clean(call.caller_name, 100);
  const silent = summary !== null && isSilent(summary);
  const name = (silent ? "" : summary?.callerName || idName) || number || "Unknown caller";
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
  const details = summary && !silent ? [[typeWords(summary), summary.organization !== name ? summary.organization : ""], [number !== name ? number : ""]] : [[number !== name ? number : ""]];
  const blockFirst = !input.blocked && summary !== null && !silent && isBlockFirst(summary);
  const nextStep = silent ? "Nothing to do." : summary ? nextStepFor(summary) : "";
  const blockLabel = input.blocked ? "Unblock this number" : "Block this number";

  const flagsHtml =
    summary && summary.flags.length > 0
      ? `<div class="flags"><h2>Flagged</h2><ul>${[...summary.flags]
          .sort((a, b) => ["block", "care", "info"].indexOf(flagLevel(a)) - ["block", "care", "info"].indexOf(flagLevel(b)))
          .map((x) => `<li class="flag ${flagLevel(x)}">${escapeHtml(FLAG_LABELS[x])}</li>`)
          .join("")}</ul></div>`
      : "";
  // A silent call has nothing to summarize: "No one spoke" above says it.
  const about = silent ? "" : (summary?.gist ?? "");
  const care = !silent && summary !== null && summary.flags.some((x) => flagLevel(x) === "care");
  const nextHtml = nextStep
    ? `<div class="panel${blockFirst ? " danger" : care ? " care" : ""}"><h2>Next step</h2><p>${escapeHtml(nextStep)}</p>${blockFirst && input.blockUrl ? `<a class="btn" href="${escapeHtml(input.blockUrl)}">Block this number</a>` : ""}</div>`
    : "";

  const head = `<article class="card">
<div class="strip">${chipHtml(line)}<span class="time">${escapeHtml(formatLocalTime(call.started_at ?? call.received_at))}</span></div>
<div class="outcome${TONE_CLASS[outcome.tone]}"><b>${escapeHtml(outcome.text)}</b>${meta.some((m) => m !== "") ? `<span class="meta">${nw(meta)}</span>` : ""}</div>
<h1>${escapeHtml(name)}</h1>
${details
  .filter((parts) => parts.some((p) => p !== ""))
  .map((parts) => `<p class="sub">${nw(parts)}</p>`)
  .join("\n")}
${flagsHtml}
${about ? `<p class="about">${escapeHtml(about)}</p>` : ""}
${nextHtml}
</article>`;

  const recordingHtml = input.recording ? `<section class="card" id="recording"><h2>Recording</h2>${audioHtml(input.recording, input.audioUrl)}</section>` : "";

  const words = voicemailWords(input.voicemailTranscript);
  const saidHtml =
    isVoicemail && input.voicemailTranscript
      ? `<section class="card" id="transcript"><h2>What they said</h2>${words !== "" ? `<p class="said">&ldquo;${escapeHtml(words)}&rdquo;</p>` : `<p class="none">${escapeHtml(VOICEMAIL_PENDING)}</p>`}</section>`
      : "";

  const facts = summary && !silent ? factRows(summary).filter(([, v]) => v !== "") : [];
  const missing = summary && !silent && showMissing(summary) ? summary.missing : [];
  const detailsHtml =
    facts.length > 0 || missing.length > 0
      ? `<section class="card details"><h2>Details</h2>${facts.length > 0 ? `<dl>${facts.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join("")}</dl>` : ""}${
          missing.length > 0 ? `<div class="panel warn"><h2>Still missing</h2><ul>${missing.map((m) => `<li>${escapeHtml(m)}</li>`).join("")}</ul></div>` : ""
        }</section>`
      : "";

  // A voicemail has no conversation; its words are in "What they said" above. A call the owner took
  // himself has no assistant conversation either.
  const transcriptHtml = (isVoicemail || call.route === "human") && input.messages.length === 0 ? "" :`<section class="card" id="transcript"><h2>Transcript</h2>${messagesHtml(call, input.messages, input.assistantName)}</section>`;

  const quietHtml = input.blockUrl && !blockFirst ? `<p class="quiet">${input.blocked ? "<span>This number is blocked.</span> " : ""}<a href="${escapeHtml(input.blockUrl)}">${blockLabel}</a></p>` : "";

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
${quietHtml}
</main></body></html>`;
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

  const [summary, messages, recording, blocked] = await Promise.all([
    loadSummary(deps.db, sessionId).catch(() => null),
    getTranscript(deps.db, sessionId).catch(() => []),
    getRecording(deps.db, sessionId).catch(() => null),
    call.from_number ? isBlocked(deps.db, call.from_number).catch(() => false) : Promise.resolve(false),
  ]);

  // A copy that failed earlier is tried again through the API, in the background.
  if (needsRetry(recording)) deps.background(copyRecording(deps, sessionId, [], recording?.recording_id ?? null));

  const origin = url.origin;
  const audioUrl = recording?.stored_at ? await buildCallLink(origin, deps.linkSecret, "audio", sessionId, AUDIO_LINK_TTL_SECONDS) : null;
  const blockUrl = call.from_number ? await buildLink(origin, deps.linkSecret, blocked ? "unblock" : "block", call.from_number, PAGE_LINK_TTL_SECONDS) : null;

  const n = nonce();
  const res = page(
    renderCallPage({
      call,
      summary,
      messages,
      recording,
      audioUrl,
      blockUrl,
      blocked,
      assistantName: deps.assistantName,
      centsPerMinute: deps.centsPerMinute ?? DEFAULT_CENTS_PER_MINUTE,
      nonce: n,
    }),
  );
  res.headers.set(
    "content-security-policy",
    `default-src 'none'; style-src 'nonce-${n}'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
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
