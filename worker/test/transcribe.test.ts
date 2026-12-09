// Voicemail transcripts (src/transcribe.ts): off by default, and when switched on the words reach the
// voicemail email and the call page, without ever delaying the call or holding back the email.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCallLink } from "../src/links";
import {
  MAX_TRANSCRIPT_CHARS,
  PENDING_STALE_MS,
  TRANSCRIBE_MODEL,
  toBase64,
  transcriptWithin,
  transcriptionOn,
  voicemailTranscriptOf,
} from "../src/transcribe";
import { FakeAi, FakeTelnyx, INITIATED, TEST_LINK_SECRET, callEvent, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type SentEmail, type TestKeys } from "./helpers";

const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3, 4, 5, 250, 251, 252, 253, 254, 255]);
const RECORD_STATE = btoa(JSON.stringify({ c: "v3:cc-1", s: "record" }));
const PENDING_WORDS = "The transcript is not ready yet. Listen to the message instead.";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let ai: FakeAi;
let sent: SentEmail[];
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  await resetDb();
  for (const o of (await env.RECORDINGS.list()).objects) await env.RECORDINGS.delete(o.key);
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  telnyx.files.set("https://rec.example.test/1.mp3", { bytes: AUDIO, type: "audio/mpeg" });
  ai = new FakeAi();
  sent = [];
  worker = makeWorker(telnyx);
});

function envWith(transcription: string): Env {
  return makeEnv(keys, sent, {}, { VOICEMAIL_TRANSCRIPTION: transcription, AI: ai.asBinding() });
}

async function send(e: Env, event: unknown, ctx?: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), e, ctx);
}

function saved(extra: Record<string, unknown> = {}, id?: string) {
  return callEvent(
    "call.recording.saved",
    {
      client_state: RECORD_STATE,
      recording_id: "rec-1",
      recording_started_at: "2026-12-01T10:00:08.000Z",
      recording_ended_at: "2026-12-01T10:00:38.000Z",
      recording_urls: { mp3: "https://rec.example.test/1.mp3" },
      ...extra,
    },
    id,
  );
}

/** A call flagged as spam goes straight to voicemail. */
async function voicemailCall(e: Env): Promise<void> {
  await send(e, callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely" }));
}

const stored = () =>
  env.DB.prepare("SELECT voicemail_transcript, voicemail_transcript_status, voicemail_transcript_at FROM calls WHERE call_session_id = 'sess-1'").first<
    Record<string, string | null>
  >();

async function callPage(e: Env): Promise<string> {
  const link = await buildCallLink("https://hub.example.test", TEST_LINK_SECRET, "view", "sess-1", 3600);
  const res = await worker.fetch(new Request(link ?? ""), e);
  expect(res.status).toBe(200);
  return res.text();
}

describe("the VOICEMAIL_TRANSCRIPTION switch", () => {
  it("is on only for 'on'", () => {
    expect(transcriptionOn("on")).toBe(true);
    expect(transcriptionOn(" ON ")).toBe(true);
    for (const v of [undefined, "", "off", "yes", "true", "1", "onn"]) expect([v, transcriptionOn(v)]).toEqual([v, false]);
  });

  // The value in wrangler.jsonc is the owner's choice (on since 2026-12-08), so the test sets its own.
  it("when off, nothing is transcribed and nothing is written", async () => {
    const e = envWith("off");
    await voicemailCall(e);
    expect((await send(e, saved())).status).toBe(200);
    expect(ai.runs).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.html).not.toContain("What they said");
    expect(sent[0]?.html).not.toContain(PENDING_WORDS);
    expect(await stored()).toEqual({ voicemail_transcript: null, voicemail_transcript_status: null, voicemail_transcript_at: null });
    expect(await callPage(e)).not.toContain("What they said");
  });
});

describe("voicemail transcripts when switched on", () => {
  it("sends the stored audio to Whisper and puts the words in the email and on the call page", async () => {
    const e = envWith("on");
    await voicemailCall(e);
    expect((await send(e, saved())).status).toBe(200);

    expect(ai.runs).toHaveLength(1);
    expect(ai.runs[0]?.model).toBe(TRANSCRIBE_MODEL);
    expect(ai.runs[0]?.input).toMatchObject({ audio: toBase64(AUDIO), task: "transcribe", vad_filter: true });

    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.html).toContain("What they said");
    expect(mail.html).toContain("&ldquo;Hi, it is Alex. Please call me&nbsp;back.&rdquo;");
    expect(mail.text).toContain('"Hi, it is Alex. Please call me back."');
    expect(mail.html).toContain('src="https://hub.example.test/brand/icon-transcript-gray.png"');
    // The words are in the email already, so only Listen is offered.
    expect(mail.html).not.toContain(">Read transcript</a>");
    expect(mail.html).toContain(">Listen</a>");
    expect(await stored()).toMatchObject({ voicemail_transcript: "Hi, it is Alex. Please call me back.", voicemail_transcript_status: "ready" });

    const page = await callPage(e);
    expect(page).toContain("What they said");
    expect(page).toContain("Hi, it is Alex. Please call me back.");
  });

  it("transcribes and emails once for redelivered and concurrent events", async () => {
    const e = envWith("on");
    await voicemailCall(e);
    await Promise.all([send(e, saved({}, "e1")), send(e, saved({}, "e2")), send(e, saved({}, "e3"))]);
    await send(e, saved({}, "e1"));
    expect(ai.runs).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("still emails once, with Listen and no words, when Whisper fails", async () => {
    const e = envWith("on");
    ai.answer = () => Promise.reject(new Error("model overloaded"));
    await voicemailCall(e);
    expect((await send(e, saved())).status).toBe(200);
    // The call is hung up as always.
    expect(telnyx.last("hangup")).toBeDefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.html).toContain(">Listen</a>");
    expect(sent[0]?.html).not.toContain("What they said");
    expect(sent[0]?.html).not.toContain(">Read transcript</a>");
    expect(await stored()).toMatchObject({ voicemail_transcript: null, voicemail_transcript_status: "failed" });
    expect(await callPage(e)).not.toContain("What they said");
  });

  it("still emails once when the audio could not be stored, without calling Whisper", async () => {
    const e = envWith("on");
    telnyx.files.clear();
    await voicemailCall(e);
    expect((await send(e, saved())).status).toBe(200);
    expect(ai.runs).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.html).toContain(">Listen</a>");
    expect(await stored()).toMatchObject({ voicemail_transcript_status: "failed" });
  });

  it("shows nothing when no words were heard", async () => {
    const e = envWith("on");
    ai.answer = () => Promise.resolve({ text: "  \n " });
    await voicemailCall(e);
    await send(e, saved());
    expect(sent[0]?.html).not.toContain("What they said");
    expect(await stored()).toMatchObject({ voicemail_transcript: null, voicemail_transcript_status: "empty" });
  });

  it("does not hold the email back: a late transcript is 'not ready yet' in the email and on the page once stored", async () => {
    worker = makeWorker(telnyx, { transcriptWaitMs: 30 });
    const e = envWith("on");
    let finishAi: (v: { text: string }) => void = () => undefined;
    ai.answer = () => new Promise((resolve) => (finishAi = resolve));
    await voicemailCall(e);

    const background: Promise<unknown>[] = [];
    const res = await send(e, saved(), { waitUntil: (p) => background.push(p) });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.text).toContain(PENDING_WORDS);
    expect(sent[0]?.html).toContain("What they said");
    expect(sent[0]?.html).not.toContain(">Read transcript</a>");
    expect(await stored()).toMatchObject({ voicemail_transcript_status: "pending" });
    expect(await callPage(e)).toContain(PENDING_WORDS);

    finishAi({ text: "Sorry I missed you." });
    await Promise.all(background);
    expect(sent).toHaveLength(1);
    expect(await callPage(e)).toContain("Sorry I missed you.");
  });

  it("does not transcribe a recording under two seconds or an assistant call's recording", async () => {
    const e = envWith("on");
    await voicemailCall(e);
    await send(e, saved({ recording_ended_at: "2026-12-01T10:00:09.000Z" }));
    expect(ai.runs).toHaveLength(0);

    await resetDb();
    await send(e, callEvent("call.initiated", INITIATED));
    await send(e, saved({ client_state: undefined }, "assistant-rec"));
    expect(ai.runs).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("bounds and tidies the stored text", async () => {
    const e = envWith("on");
    ai.answer = () => Promise.resolve({ text: `  Hello\n\nthere  ${"word ".repeat(2000)}` });
    await voicemailCall(e);
    await send(e, saved());
    const text = (await stored())?.voicemail_transcript ?? "";
    expect(text.startsWith("Hello there word")).toBe(true);
    expect(text.length).toBe(MAX_TRANSCRIPT_CHARS);
  });

  it("escapes hostile words in the email and on the page", async () => {
    const e = envWith("on");
    ai.answer = () => Promise.resolve({ text: 'Call me <script>alert(1)</script> at www.evil.test' });
    await voicemailCall(e);
    await send(e, saved());
    expect(sent[0]?.html).not.toContain("<script>");
    expect(sent[0]?.html).not.toContain("evil.test");
    const page = await callPage(e);
    expect(page).not.toContain("<script>alert");
    expect(page).not.toContain("evil.test");
  });
});

describe("the deep health check", () => {
  const deep = (e: Env) =>
    worker.fetch(new Request("https://hub.example.test/health/deep", { headers: { authorization: `Bearer ${e.HEALTH_TOKEN}` } }), e);

  it("passes while off, and when on only with the AI binding", async () => {
    const checks = async (e: Env) => (await (await deep(e)).json<{ checks: Record<string, boolean> }>()).checks.transcription_config;
    expect(await checks(envWith("off"))).toBe(true);
    expect(await checks(envWith("on"))).toBe(true);
    expect(await checks({ ...envWith("on"), AI: undefined } as unknown as Env)).toBe(false);
  });
});

describe("voicemailTranscriptOf", () => {
  const now = new Date("2026-12-01T10:10:00.000Z");
  it("maps the stored columns to what is shown", () => {
    expect(voicemailTranscriptOf(null, now)).toBeNull();
    expect(voicemailTranscriptOf({}, now)).toBeNull();
    expect(voicemailTranscriptOf({ voicemail_transcript: "Hi", voicemail_transcript_status: "ready" }, now)).toEqual({ status: "ready", text: "Hi" });
    expect(voicemailTranscriptOf({ voicemail_transcript: null, voicemail_transcript_status: "ready" }, now)).toBeNull();
    expect(voicemailTranscriptOf({ voicemail_transcript_status: "empty" }, now)).toBeNull();
    expect(voicemailTranscriptOf({ voicemail_transcript_status: "failed" }, now)).toBeNull();
    const fresh = new Date(now.getTime() - 1000).toISOString();
    const stale = new Date(now.getTime() - PENDING_STALE_MS - 1).toISOString();
    expect(voicemailTranscriptOf({ voicemail_transcript_status: "pending", voicemail_transcript_at: fresh }, now)).toEqual({ status: "pending" });
    expect(voicemailTranscriptOf({ voicemail_transcript_status: "pending", voicemail_transcript_at: stale }, now)).toBeNull();
    expect(voicemailTranscriptOf({ voicemail_transcript_status: "pending", voicemail_transcript_at: null }, now)).toBeNull();
  });
});

describe("helpers", () => {
  it("encodes base64 like btoa, also past one chunk", () => {
    const big = new Uint8Array(70_000).map((_, i) => (i * 7) % 256);
    let binary = "";
    for (const b of big) binary += String.fromCharCode(b);
    expect(toBase64(big)).toBe(btoa(binary));
    expect(toBase64(new Uint8Array())).toBe("");
  });

  it("waits for the transcript only as long as asked", async () => {
    expect(await transcriptWithin(undefined, 10)).toBeNull();
    expect(await transcriptWithin(Promise.resolve({ status: "ready", text: "x" }), 1000)).toEqual({ status: "ready", text: "x" });
    expect(await transcriptWithin(new Promise(() => undefined), 5)).toEqual({ status: "pending" });
    expect(await transcriptWithin(Promise.reject(new Error("boom")), 1000)).toBeNull();
  });
});
