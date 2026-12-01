// The private page for one call, and the audio route behind its player.
//
//   GET /calls/<session id>/<expiry>/<signature>   the page (who, when, summary, transcript, audio, block)
//   GET /audio/<session id>/<expiry>/<signature>   the recording from R2, with range requests
//
// Both are reached only through links signed with LINK_SECRET (see links.ts). A link that is wrong,
// expired, or for a call that does not exist gets the same plain 403, so it never says whether a call
// exists. The audio is served by the Worker itself, never through a public bucket URL.

import { getCall, getTranscript, type CallRow, type TranscriptMessage } from "./calls";
import { escapeHtml, formatLength, formatLocalTime } from "./emailkit";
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
import { assistantName, assistantNameCapitalized } from "./assistant";
import { formatPhone } from "./phone";
import { clean } from "./summary";
import { FLAG_LABELS, TYPE_LABELS, factRows, isBlockFirst, nextStepFor, normalizeSummary, type Flag, type SummaryFields } from "./summaryfields";

function flagClass(flag: Flag): string {
  if (flag === "crisis" || flag === "legal_or_official") return "flag care";
  if (["sales_pitch", "robocall", "abusive", "refused_to_identify", "possible_ai_caller"].includes(flag)) return "flag hot";
  return "flag";
}

function flagsHtml(flags: Flag[]): string {
  if (flags.length === 0) return "";
  return `<div class="flags"><b>Flagged</b>${flags.map((x) => `<span class="${flagClass(x)}">${escapeHtml(FLAG_LABELS[x])}</span>`).join("")}</div>`;
}

export interface CallPageDeps extends RecordingDeps {
  linkSecret: string;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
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

// -- The page -----------------------------------------------------------------------------------

function nonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const CSS = `
:root{--bg:#f3f4f6;--card:#fff;--ink:#111827;--muted:#6b7280;--line:#e5e7eb;--accent:#1d4ed8;--next-bg:#fff6d6;--next-edge:#e0a800;--next-ink:#3d2f00;--miss-bg:#fdeceb;--miss-edge:#d9534f;--miss-ink:#6e1a14;--assistant:#eef2ff;--caller:#f3f4f6;--danger:#b42318}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f17;--card:#141a24;--ink:#e5e7eb;--muted:#9aa3b2;--line:#263041;--accent:#8ab4ff;--next-bg:#3a3010;--next-edge:#e0a800;--next-ink:#fde9a8;--miss-bg:#3a1714;--miss-edge:#e5645c;--miss-ink:#fbc9c4;--assistant:#1c2740;--caller:#1b2230;--danger:#ff8a80}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:40rem;margin:0 auto;padding:16px}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:0 0 16px}
h1{font-size:1.6rem;line-height:1.2;margin:0 0 4px;overflow-wrap:anywhere}
h2{font-size:.8rem;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:0 0 10px}
.sub{color:var(--muted);margin:0}
.pill{display:inline-block;padding:2px 10px;border-radius:999px;background:var(--line);font-size:.8rem;font-weight:700;margin:0 0 8px}
.pill.warn{background:#fee2e2;color:#7f1d1d}
.box{border-left:4px solid;border-radius:6px;padding:10px 12px;margin:12px 0 0}
.next{background:var(--next-bg);border-color:var(--next-edge);color:var(--next-ink)}
.miss{background:var(--miss-bg);border-color:var(--miss-edge);color:var(--miss-ink)}
.box b{display:block;font-size:.75rem;letter-spacing:.05em;text-transform:uppercase}
.box ul{margin:4px 0 0;padding-left:1.2rem}
dl{margin:12px 0 0;display:grid;grid-template-columns:7.5rem 1fr;gap:0}
dt,dd{margin:0;padding:7px 0;border-top:1px solid var(--line)}
dt{color:var(--muted);font-size:.9rem}
dd{overflow-wrap:anywhere}
.none{color:var(--muted);font-style:italic}
audio{width:100%;margin:4px 0 0}
.msg{margin:0 0 10px;padding:10px 12px;border-radius:12px;overflow-wrap:anywhere;white-space:pre-wrap}
.msg.assistant{background:var(--assistant)}
.msg.caller{background:var(--caller)}
.who{display:block;font-size:.8rem;font-weight:700;color:var(--muted);margin:0 0 2px}
.flags{margin:10px 0 0;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.flags b{font-size:.75rem;letter-spacing:.05em;text-transform:uppercase;color:var(--muted);margin-right:2px}
.flag{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.8rem;font-weight:700;background:#fef3c7;color:#78350f}
.flag.hot{background:#fee2e2;color:#7f1d1d}
.flag.care{background:#dbeafe;color:#1e3a8a}
.btn{display:block;text-align:center;font-weight:700;text-decoration:none;padding:13px 16px;border-radius:10px;border:2px solid var(--danger);color:var(--danger);min-height:48px}
`;

function routeLabel(route: string | null, assistant: string | undefined): string {
  if (route === "assistant") return `Answered by ${assistantName(assistant)}`;
  if (route === "voicemail") return "Voicemail";
  if (route === "blocked") return "Blocked, never answered";
  return "Call";
}

function fallbackWords(call: CallRow, assistant: string | undefined): string {
  const reason = call.fallback_reason ?? "";
  if (reason === "daily_limit") return "The daily spending limit was reached.";
  if (reason === "monthly_limit") return "The monthly spending limit was reached.";
  if (reason !== "") return `${assistantNameCapitalized(assistant)} could not start on this call.`;
  if (call.route === "voicemail" && call.screening === "flagged") return "Telnyx flagged the call as suspected spam.";
  return "";
}

function relative(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function transcriptHtml(call: CallRow, messages: TranscriptMessage[], assistant: string | undefined): string {
  const shown = messages.filter((m) => m.role !== "system" && m.role !== "tool");
  if (shown.length === 0) {
    return `<p class="none">No transcript was saved for this call.</p>`;
  }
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

function summaryHtml(f: SummaryFields): string {
  const rows = factRows(f)
    .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${v ? escapeHtml(v) : `<span class="none">not given</span>`}</dd>`)
    .join("");
  return [
    f.gist ? `<p>${escapeHtml(f.gist)}</p>` : "",
    nextStepFor(f) ? `<div class="box next"><b>Next step</b>${escapeHtml(nextStepFor(f))}</div>` : "",
    `<dl>${rows}</dl>`,
    f.missing.length > 0 ? `<div class="box miss"><b>Still missing</b><ul>${f.missing.map((m) => `<li>${escapeHtml(m)}</li>`).join("")}</ul></div>` : "",
  ].join("");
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

function audioHtml(recording: RecordingRow | null, audioUrl: string | null): string {
  if (recording?.stored_at && audioUrl) return `<audio controls preload="metadata" src="${escapeHtml(audioUrl)}"></audio>`;
  if (recording) return `<p class="none">The recording is still being saved. Reload this page in a minute.</p>`;
  return `<p class="none">There is no recording for this call.</p>`;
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
  const action = blocked ? "unblock" : "block";
  const blockUrl = call.from_number ? await buildLink(origin, deps.linkSecret, action, call.from_number, PAGE_LINK_TTL_SECONDS) : null;

  const number = formatPhone(call.from_number);
  const idName = clean(call.caller_name, 100);
  const name = summary?.callerName || idName || number || "Unknown caller";
  const sub = [summary?.organization, number].filter((p): p is string => typeof p === "string" && p !== "" && p !== name).join(" · ");
  const length = formatLength(call.duration_secs ?? call.recording_secs);
  const meta = [formatLocalTime(call.started_at ?? call.received_at), length].filter((p) => p !== "").join(" · ");
  const route = routeLabel(call.route, deps.assistantName);
  const endedEarly = summary?.endedBy === "assistant_ended_early" ? `${assistantNameCapitalized(deps.assistantName)} ended the call early` : "";
  const why = [fallbackWords(call, deps.assistantName), endedEarly].filter((p) => p !== "").join(". ");
  const blockButton = blockUrl ? `<section><a class="btn" href="${escapeHtml(blockUrl)}">${blocked ? "Unblock this number" : "Block this number"}</a></section>` : "";
  const blockFirst = !blocked && summary !== null && isBlockFirst(summary);
  const label = summary ? TYPE_LABELS[summary.callerType] : "";

  const n = nonce();
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(`Call from ${name}`)}</title>
<style nonce="${n}">${CSS}</style></head>
<body><main>
<section>
${label ? `<span class="pill${summary?.isSpam ? " warn" : ""}">${escapeHtml(summary?.isSpam ? `Possible spam · ${label}` : label)}</span>` : ""}
<h1>${escapeHtml(name)}</h1>
${sub ? `<p class="sub">${escapeHtml(sub)}</p>` : ""}
${summary ? flagsHtml(summary.flags) : ""}
<p class="sub">${escapeHtml(meta)}</p>
<p class="sub">${escapeHtml([route, why].filter((p) => p !== "").join(". "))}</p>
</section>
${blockFirst ? blockButton : ""}
${summary ? `<section><h2>Summary</h2>${summaryHtml(summary)}</section>` : ""}
<section><h2>Recording</h2>${audioHtml(recording, audioUrl)}</section>
<section><h2>Transcript</h2>${transcriptHtml(call, messages, deps.assistantName)}</section>
${blockFirst ? "" : blockButton}
</main></body></html>`;

  const res = page(html);
  res.headers.set(
    "content-security-policy",
    `default-src 'none'; style-src 'nonce-${n}'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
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
