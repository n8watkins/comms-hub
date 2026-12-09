// Voicemail transcripts: the words of a voicemail, written under it in the email and on the call page.
//
// Off unless the VOICEMAIL_TRANSCRIPTION var is "on" (README, "Voicemail transcripts", has the cost).
// When on, call.recording.saved for a voicemail starts transcribeVoicemail in the background, next to
// the R2 copy (recordings.ts): it waits for the copy, reads the audio from R2 and asks Workers AI
// (Whisper large v3 turbo) for the text, then stores it on the call (migration 0009). The voicemail email
// waits at most TRANSCRIPT_WAIT_MS for it; a later or failed transcript never holds the email back, and
// the call page reads the stored text whenever it is opened.
//
// Nothing here can affect the call or the email: every function catches its own errors, and a failure
// leaves the call with status 'failed' (the email and page then simply offer Listen).

import type { CopyOutcome } from "./recordings";
import { getRecording } from "./recordings";
import type { VoicemailTranscript } from "./voicemail";

/** Whisper large v3 turbo on Workers AI: $0.0005 per audio minute (Workers AI pricing page). */
export const TRANSCRIBE_MODEL = "@cf/openai/whisper-large-v3-turbo";
/** How long the voicemail email waits for the transcript before it goes out without the words. */
export const TRANSCRIPT_WAIT_MS = 6000;
/** A 'pending' transcript older than this is treated as failed: the Worker stopped part way. */
export const PENDING_STALE_MS = 5 * 60 * 1000;
/** Stored text is cut to this many characters (a 120-second voicemail is far shorter). */
export const MAX_TRANSCRIPT_CHARS = 5000;
/** Audio larger than this is not sent (120 seconds of Telnyx mp3 is well under 2 MB). */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export type TranscriptStatus = "pending" | "ready" | "empty" | "failed";

/** True only for VOICEMAIL_TRANSCRIPTION "on" (any case, spaces ignored); anything else is off. */
export function transcriptionOn(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "on";
}

/** Turns audio into text. Built from the AI binding by `whisper`; tests pass a fake. */
export type SpeechToText = (audio: Uint8Array) => Promise<string>;

/** Speech to text through the Workers AI binding. */
export function whisper(ai: Ai): SpeechToText {
  return async (audio) => {
    const result = await ai.run(TRANSCRIBE_MODEL, {
      audio: toBase64(audio),
      task: "transcribe",
      // Skips silence before decoding, so a quiet message does not come back as invented words.
      vad_filter: true,
    });
    return typeof result.text === "string" ? result.text : "";
  };
}

/** Base64 without Buffer (no nodejs_compat), in chunks so a large file does not overflow the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/** The stored columns of a call, as getCall returns them. */
export interface TranscriptColumns {
  voicemail_transcript?: string | null;
  voicemail_transcript_status?: string | null;
  voicemail_transcript_at?: string | null;
}

/**
 * What the email, the call page and the owner API show for a call: the text when it is ready, "pending"
 * while it runs, and null when there is none and none is coming (never tried, no words, failed, or a
 * 'pending' that went stale).
 */
export function voicemailTranscriptOf(row: TranscriptColumns | null | undefined, now: Date = new Date()): VoicemailTranscript | null {
  const status = row?.voicemail_transcript_status ?? null;
  if (status === "ready" && row?.voicemail_transcript) return { status: "ready", text: row.voicemail_transcript };
  if (status === "pending") {
    const since = Date.parse(row?.voicemail_transcript_at ?? "");
    if (Number.isFinite(since) && now.getTime() - since < PENDING_STALE_MS) return { status: "pending" };
  }
  return null;
}

export interface TranscribeDeps {
  db: D1Database;
  bucket: R2Bucket;
  speechToText: SpeechToText;
  log: (event: string, data?: Record<string, unknown>) => void;
}

/**
 * Claims the transcript for the call: only one run per call, so a redelivered event is not billed twice.
 * A run that went stale (the Worker stopped part way) can be claimed again.
 */
async function claim(db: D1Database, sessionId: string): Promise<boolean> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - PENDING_STALE_MS).toISOString();
  const result = await db
    .prepare(
      `UPDATE calls SET voicemail_transcript_status = 'pending', voicemail_transcript_at = ?2
       WHERE call_session_id = ?1
         AND (voicemail_transcript_status IS NULL OR (voicemail_transcript_status = 'pending' AND voicemail_transcript_at < ?3))`,
    )
    .bind(sessionId, now.toISOString(), staleBefore)
    .run();
  return result.meta.changes > 0;
}

async function finish(db: D1Database, sessionId: string, status: Exclude<TranscriptStatus, "pending">, text: string | null): Promise<void> {
  await db
    .prepare("UPDATE calls SET voicemail_transcript = ?2, voicemail_transcript_status = ?3, voicemail_transcript_at = ?4 WHERE call_session_id = ?1")
    .bind(sessionId, text, status, new Date().toISOString())
    .run();
}

/** Collapses whitespace and bounds the length; the text stays untrusted and is escaped where shown. */
export function tidyTranscript(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_TRANSCRIPT_CHARS);
}

/**
 * Transcribes a saved voicemail once and stores the result on the call. `audioReady` is the R2 copy
 * started for the same event. Resolves with what the email should show; never throws.
 */
export async function transcribeVoicemail(deps: TranscribeDeps, sessionId: string, audioReady: Promise<CopyOutcome>): Promise<VoicemailTranscript | null> {
  let claimed = false;
  try {
    claimed = await claim(deps.db, sessionId);
    if (!claimed) {
      // Another event for this call already ran it (or is running it): show what it stored.
      const row = await deps.db
        .prepare("SELECT voicemail_transcript, voicemail_transcript_status, voicemail_transcript_at FROM calls WHERE call_session_id = ?1")
        .bind(sessionId)
        .first<TranscriptColumns>();
      return voicemailTranscriptOf(row);
    }
    const copy = await audioReady;
    const recording = copy === "failed" ? null : await getRecording(deps.db, sessionId);
    const object = recording?.r2_key ? await deps.bucket.get(recording.r2_key) : null;
    if (!object) throw new Error(`no stored audio (copy ${copy})`);
    if (object.size > MAX_AUDIO_BYTES) {
      await object.body.cancel();
      throw new Error(`audio too large: ${object.size} bytes`);
    }
    const audio = new Uint8Array(await object.arrayBuffer());
    const started = Date.now();
    const text = tidyTranscript(await deps.speechToText(audio));
    await finish(deps.db, sessionId, text === "" ? "empty" : "ready", text === "" ? null : text);
    deps.log("voicemail_transcribed", { sessionId, chars: text.length, ms: Date.now() - started, bytes: audio.byteLength });
    return text === "" ? null : { status: "ready", text };
  } catch (error) {
    deps.log("voicemail_transcript_failed", { sessionId, message: String(error) });
    if (claimed) await finish(deps.db, sessionId, "failed", null).catch(() => undefined);
    return null;
  }
}

/**
 * The transcript if it arrives within `ms`, else "pending" (the email then says it is not ready and
 * offers Listen). A missing transcript promise (transcription off) is null at once.
 */
export async function transcriptWithin(
  transcript: Promise<VoicemailTranscript | null> | undefined,
  ms: number,
): Promise<VoicemailTranscript | null> {
  if (!transcript) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<VoicemailTranscript>((resolve) => {
    timer = setTimeout(() => resolve({ status: "pending" }), ms);
  });
  try {
    return await Promise.race([transcript.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}
