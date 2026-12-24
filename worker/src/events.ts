// Call Control event handling: the call flow and the call history.
//
// Flow for an inbound call (all commands are issued by this Worker; Telnyx only sends events):
//   call.initiated  -> flagged: answer, then on call.answered speak the greeting, on call.speak.ended
//                      start the recording, on call.recording.saved hang up.
//                   -> clear:   answer with the assistant attached (`answer` with `assistant.id`, which is the
//                      documented way for a still-unanswered inbound leg).
//   call.conversation.start_failed, or a failing assistant answer -> same voicemail path, so the caller is
//                      never left in silence.
// The route is carried in `client_state` (base64 JSON), so the flow works even when D1 is down.
//
// Guardrails, checked in this order on `call.initiated`:
//   1. blocked number   -> `reject` the unanswered call (never answered, so it costs nothing).
//   1b. voicemail list  -> voicemail with fallback_reason voicemail_list: no assistant, no ringing.
//                          Checked only after the block list, so the block list wins.
//   2. spam flag        -> voicemail.
//   3. spending limit   -> voicemail with fallback_reason daily_limit / monthly_limit, and one email per period,
//                          or open_calls_limit when MAX_OPEN_ASSISTANT_CALLS assistant calls are already open.
//   4. human-first      -> ring the owner's phone app and/or cell (RING_MODE, see ring.ts); the caller's leg
//                          stays unanswered until a human accepts, and falls through to 5 otherwise.
//   5. otherwise        -> the assistant, given only through one claim (limits.ts, claimAssistant) that checks
//                          3 again atomically; a refused claim is the voicemail of 3.
// D1 trouble in 1 or 1b fails open: the call is handled as if no guardrail applied. D1 trouble in 3 or 5
// fails to voicemail (fallback_reason limit_unavailable): never the assistant without a working limit,
// never silence. D1 trouble skips 4.

import { isBlocked, isVoicemailListed } from "./blocklist";
import { VOICEMAIL_LIST_REASON } from "./emailkit";
import {
  announceLimits,
  assistantAllowed,
  checkLimits,
  claimAssistant,
  LIMIT_UNAVAILABLE_REASON,
  OPEN_CALLS_REASON,
  type AlertEmail,
  type LimitConfig,
  type LimitStatus,
} from "./limits";
import {
  hasSeenEvent,
  markEventSeen,
  markVoicemailFallback,
  getCall,
  parseAttestation,
  parseTranscript,
  parseValidated,
  saveTranscript,
  upsertCall,
  type CallPatch,
  type Route,
} from "./calls";
import { copyRecording } from "./recordings";
import { assistantIdFor, BUILTIN_DEFAULT_LINE, lineById, lineForNumber, loadLines, storedLineId, type Line } from "./lines";
import { readHoursForLine } from "./linesettings";
import { defaultHours } from "./ringhours";
import { cancelRinging, decodeLegState, decodeWaitState, handleLegEvent, ringPlan, startRinging, type RingConfig, type RingDeps } from "./ring";
import { detectSpamFlag, payloadKeys } from "./screening";
import { TelnyxCommandError, type TelnyxClient } from "./telnyx";
import { transcribeVoicemail, type SpeechToText } from "./transcribe";
import { MIN_VOICEMAIL_SECONDS, emailVoicemail } from "./voicemail";
import type { CallEmails } from "./digest";

/** What the caller hears before the tone; OWNER_NAME (the name callers know the owner by) is optional. */
export function voicemailGreeting(ownerName: string | undefined): string {
  const name = (ownerName ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  return name ? `You've reached ${name}. Please leave a message after the tone.` : "Please leave a message after the tone.";
}
// The same voice the assistant uses (assistant/receptionist.json), so the line sounds like one system.
export const VOICEMAIL_VOICE = "Telnyx.Ultra.a7a59115-2425-4192-844c-1e98ec7d6877";
export const VOICEMAIL_MAX_SECONDS = 120;

// "apology" belongs to the failover Worker (failover/), which speaks it when this Worker is down;
// if this Worker receives the end of that message, it hangs up.
type Step = "ai" | "greeting" | "record" | "apology";

interface State {
  /** The call control id, because `call.recording.saved` does not carry one. */
  c: string;
  /** Where the call is in the flow. */
  s: Step;
}

export function encodeState(state: State): string {
  return btoa(JSON.stringify(state));
}

export function decodeState(value: unknown): State | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed = JSON.parse(atob(value)) as Partial<State>;
    if (typeof parsed.c === "string" && (parsed.s === "ai" || parsed.s === "greeting" || parsed.s === "record" || parsed.s === "apology")) {
      return { c: parsed.c, s: parsed.s };
    }
  } catch {
    // Not our state: treat as absent.
  }
  return null;
}

export interface CallEvent {
  id: string;
  type: string;
  occurredAt: string | null;
  payload: Record<string, unknown>;
}

/** Pulls the event out of Telnyx's `{data:{id,event_type,occurred_at,payload}}` envelope. */
export function parseCallEvent(body: unknown): CallEvent | null {
  if (body === null || typeof body !== "object") return null;
  const data = (body as { data?: unknown }).data;
  if (data === null || typeof data !== "object") return null;
  const { id, event_type: type, occurred_at: occurredAt, payload } = data as Record<string, unknown>;
  if (typeof id !== "string" || typeof type !== "string") return null;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  return { id, type, occurredAt: typeof occurredAt === "string" ? occurredAt : null, payload: payload as Record<string, unknown> };
}

export interface EventDeps {
  db: D1Database;
  client: TelnyxClient;
  assistantId: string;
  limits: LimitConfig;
  /** Sends an owner email (spending-limit notices and the voicemail email). */
  sendMail: (email: AlertEmail) => Promise<void>;
  /** The R2 bucket that keeps copies of the recordings. */
  bucket: R2Bucket;
  /** This Worker's own origin and the link secret, for the links in the voicemail email. */
  origin: string;
  linkSecret: string;
  /** The ASSISTANT_NAME var as set (may be missing or empty). */
  assistantName?: string;
  /** The OWNER_NAME var as set: the name in the voicemail greeting (may be missing or empty). */
  ownerName?: string;
  /** The HUB_URL var as set, for "Open in call history" in the voicemail email. */
  hubUrl?: string;
  /** CALL_EMAILS: in "daily", a voicemail waits for the daily list instead of its own email. Default "each". */
  callEmails?: CallEmails;
  /** Human-first routing settings (RING_MODE and friends). */
  ring: RingConfig;
  /**
   * Voicemail transcripts (transcribe.ts): set only when VOICEMAIL_TRANSCRIPTION is "on". `waitMs` is how
   * long the voicemail email waits for the words (default TRANSCRIPT_WAIT_MS).
   */
  transcription?: { speechToText: SpeechToText; waitMs?: number } | null;
  /** The clock, for quiet hours. Defaults to the real time. */
  now?: () => Date;
  /** Phone notifications (push/notify.ts): tells the owner's phone about a saved voicemail. Never throws. */
  notifyVoicemail?: (callId: string, recordingSecs: number | null) => Promise<void>;
  /** Runs work after the event has been answered (`ctx.waitUntil`). It must never throw. */
  background: (work: Promise<unknown>) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * The carrier's verdict on the caller's number. call.initiated carries `shaken_stir_attestation` ("A",
 * "B" or "C") and `shaken_stir_validated` (true or false), per Telnyx's Call Control webhook schema,
 * only when the application has inbound `shaken_stir_enabled`; otherwise both are missing and nothing is
 * stored.
 */
function callerVerification(p: Record<string, unknown>): Pick<CallPatch, "attestation" | "attestationValidated"> {
  return { attestation: parseAttestation(p.shaken_stir_attestation), attestationValidated: parseValidated(p.shaken_stir_validated) };
}

/** A D1 failure must never stop a call from being answered: log it and carry on. */
async function bestEffort(deps: EventDeps, op: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    deps.log("db_error", { op, message: String(error) });
  }
}

function secondsBetween(startIso: string | null, endIso: string | null): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round((end - start) / 1000);
}

// -- Commands ---------------------------------------------------------------------------------

async function answerPlain(deps: EventDeps, callControlId: string, sessionId: string, step: Step): Promise<void> {
  await deps.client.command(
    callControlId,
    "answer",
    { client_state: encodeState({ c: callControlId, s: step }) },
    `answer-vm-${sessionId}`,
  );
}

async function speakGreeting(deps: EventDeps, callControlId: string, sessionId: string): Promise<void> {
  await deps.client.command(
    callControlId,
    "speak",
    {
      payload: voicemailGreeting(deps.ownerName),
      payload_type: "text",
      voice: VOICEMAIL_VOICE,
      client_state: encodeState({ c: callControlId, s: "greeting" }),
    },
    `speak-${sessionId}`,
  );
}

async function startRecording(deps: EventDeps, callControlId: string, sessionId: string): Promise<void> {
  await deps.client.command(
    callControlId,
    "record_start",
    {
      format: "mp3",
      channels: "single",
      play_beep: true,
      max_length: VOICEMAIL_MAX_SECONDS,
      client_state: encodeState({ c: callControlId, s: "record" }),
    },
    `record-${sessionId}`,
  );
}

/** Hang up after the voicemail. If the caller already hung up, there is nothing left to do. */
async function hangUp(deps: EventDeps, callControlId: string, sessionId: string): Promise<void> {
  try {
    await deps.client.command(callControlId, "hangup", {}, `hangup-${sessionId}`);
  } catch (error) {
    if (error instanceof TelnyxCommandError && !error.retryable) {
      deps.log("hangup_skipped", { sessionId, status: error.status });
      return;
    }
    throw error;
  }
}

/** True for a number on the block list. A D1 failure fails open (not blocked) and is logged. */
async function blockedNumber(deps: EventDeps, from: string | null): Promise<boolean> {
  if (!from) return false;
  try {
    return await isBlocked(deps.db, from);
  } catch (error) {
    deps.log("db_error", { op: "block_check", message: String(error) });
    return false;
  }
}

/** True for a number on the voicemail list. A D1 failure fails open (not listed: the call goes on) and is logged. */
async function voicemailListed(deps: EventDeps, from: string | null): Promise<boolean> {
  if (!from) return false;
  try {
    return await isVoicemailListed(deps.db, from);
  } catch (error) {
    deps.log("db_error", { op: "voicemail_list_check", message: String(error) });
    return false;
  }
}

/**
 * The spending status, or null when it cannot be read. Unlike the lists, the limits fail closed, to
 * voicemail: the greeting and the recording cost cents, the assistant up to its full length, and a D1
 * outage would otherwise switch the spending limit off for as long as it lasts.
 */
async function spendingStatus(deps: EventDeps, sessionId: string | null): Promise<LimitStatus | null> {
  try {
    // The call itself is left out: a redelivered event of a call already given the assistant must not
    // count that call against itself.
    return await checkLimits(deps.db, deps.limits, deps.now?.(), sessionId);
  } catch (error) {
    deps.log("db_error", { op: "limit_check", message: String(error) });
    return null;
  }
}

/** Why a call that cannot have the assistant goes to voicemail, from a status read just now. */
function voicemailReasonFor(status: LimitStatus | null, deps: EventDeps): string | null {
  if (status === null) return LIMIT_UNAVAILABLE_REASON;
  if (status.reason) return status.reason;
  if (!assistantAllowed(status, deps.limits)) return OPEN_CALLS_REASON;
  return null;
}

/**
 * Claims the assistant for the call (limits.ts, claimAssistant): null when the call may have it, else the
 * voicemail reason. Without a session id or a stored row nothing can be counted, so the call goes to voicemail.
 */
async function claimForAssistant(deps: EventDeps, sessionId: string | null): Promise<{ reason: string; status: LimitStatus | null } | null> {
  if (sessionId) {
    try {
      if (await claimAssistant(deps.db, sessionId, deps.limits, deps.now?.())) return null;
    } catch (error) {
      deps.log("db_error", { op: "assistant_claim", message: String(error) });
      return { reason: LIMIT_UNAVAILABLE_REASON, status: null };
    }
  }
  // Refused: read the status once more, only to say why (another call may have filled the last place).
  // A refusal the status does not explain means the call could not be counted (no session id, no stored row).
  const status = sessionId ? await spendingStatus(deps, sessionId) : null;
  return { reason: voicemailReasonFor(status, deps) ?? LIMIT_UNAVAILABLE_REASON, status };
}

/**
 * The plain voicemail path for a call the limits keep from the assistant: the greeting, the reason on the
 * row, and the once-per-period email for a spending limit. After human-first ringing the caller may have
 * hung up meanwhile; a refused answer (4xx) then only means nobody is left.
 */
async function answerVoicemailForLimit(
  deps: EventDeps,
  callControlId: string,
  key: string,
  sessionId: string | null,
  refusal: { reason: string; status: LimitStatus | null },
  afterRinging: boolean,
): Promise<void> {
  deps.log("assistant_refused", { sessionId, reason: refusal.reason });
  try {
    await answerPlain(deps, callControlId, key, "greeting");
  } catch (error) {
    if (afterRinging && error instanceof TelnyxCommandError && !error.retryable) {
      deps.log("caller_gone", { sessionId, message: String(error) });
      return;
    }
    throw error;
  }
  if (sessionId) await bestEffort(deps, "fallback", () => markVoicemailFallback(deps.db, sessionId, refusal.reason));
  if (refusal.status?.reason) await announceLimits(deps.db, refusal.status, deps.sendMail, deps.log);
}

/**
 * Gives the call to the line's assistant when the limits allow it at this instant, else to plain voicemail. A line
 * without an assistant (`assistantId` null) gets voicemail (fallback_reason no_assistant_configured).
 */
async function assistantOrVoicemail(
  deps: EventDeps,
  callControlId: string,
  key: string,
  sessionId: string | null,
  afterRinging: boolean,
  assistantId: string | null,
): Promise<void> {
  if (!assistantId) {
    deps.log("config_error", { missing: "ASSISTANT_ID" });
    await answerVoicemailForLimit(deps, callControlId, key, sessionId, { reason: NO_ASSISTANT_REASON, status: null }, afterRinging);
    return;
  }
  const refusal = await claimForAssistant(deps, sessionId);
  if (refusal) {
    await answerVoicemailForLimit(deps, callControlId, key, sessionId, refusal, afterRinging);
    return;
  }
  await answerWithAssistant(deps, callControlId, key, sessionId, afterRinging, assistantId);
}

const NO_ASSISTANT_REASON = "no_assistant_configured";

/** The lines, read once per call; while D1 is down only the built-in default line exists. */
async function linesFor(deps: EventDeps, dbOk: boolean): Promise<Line[]> {
  return dbOk ? loadLines(deps.db, deps.log) : [BUILTIN_DEFAULT_LINE];
}

/**
 * Rejects a blocked caller without answering. A failure is logged but never raised: raising would
 * make Telnyx try the failover webhook, which would answer the call and cost money.
 */
async function rejectBlocked(deps: EventDeps, event: CallEvent, sessionId: string | null, callControlId: string, lineId: string | null): Promise<void> {
  const p = event.payload;
  deps.log("initiated", { sessionId, route: "blocked", payloadKeys: payloadKeys(p) });
  if (sessionId) {
    const screening = detectSpamFlag(p);
    await bestEffort(deps, "blocked", () =>
      upsertCall(deps.db, sessionId, {
        callControlId,
        callLegId: str(p.call_leg_id),
        from: str(p.from),
        to: str(p.to),
        direction: "incoming",
        startedAt: str(p.start_time) ?? event.occurredAt,
        screening: screening.flagged ? "flagged" : "clear",
        screeningSignal: screening.signal,
        callerName: str(p.caller_id_name),
        ...callerVerification(p),
        route: "blocked",
        status: "initiated",
        lineId,
      }),
    );
  }
  try {
    await deps.client.command(callControlId, "reject", { cause: "CALL_REJECTED" }, `reject-${sessionId ?? callControlId}`);
  } catch (error) {
    deps.log("reject_failed", { sessionId, message: String(error) });
  }
}

// -- Event handlers ---------------------------------------------------------------------------

/**
 * Answers the caller with the assistant attached; if that fails, with the voicemail greeting instead.
 * After human-first ringing (`afterRinging`), the caller may have hung up in the meantime: a plain answer
 * that is refused outright (4xx) then means there is nobody left to answer, and it is only logged.
 */
async function answerWithAssistant(
  deps: EventDeps,
  callControlId: string,
  key: string,
  sessionId: string | null,
  afterRinging: boolean,
  assistantId: string,
): Promise<void> {
  try {
    await deps.client.command(
      callControlId,
      "answer",
      { assistant: { id: assistantId }, client_state: encodeState({ c: callControlId, s: "ai" }) },
      `answer-${key}`,
    );
  } catch (error) {
    deps.log("assistant_answer_failed", { sessionId, message: String(error) });
    try {
      await answerPlain(deps, callControlId, key, "greeting");
    } catch (plainError) {
      if (afterRinging && plainError instanceof TelnyxCommandError && !plainError.retryable) {
        deps.log("caller_gone", { sessionId, message: String(plainError) });
        return;
      }
      throw plainError;
    }
    // Marked only once the fallback answer worked, so a retried delivery still sees the original route.
    if (sessionId) await bestEffort(deps, "fallback", () => markVoicemailFallback(deps.db, sessionId, "assistant_answer_failed"));
  }
}

function ringDeps(deps: EventDeps): RingDeps {
  return {
    db: deps.db,
    client: deps.client,
    config: deps.ring,
    defaultVoice: VOICEMAIL_VOICE,
    log: deps.log,
    toAssistant: async (callerControlId, sessionId, lineId) => {
      deps.log("ring_fall_through", { sessionId });
      // The line's own assistant answers (the default line's when the leg named none).
      const line = lineById(await linesFor(deps, true), lineId);
      // The limits are checked again here, as one claim: other calls may have taken the assistant while
      // the owner's phones rang. The claim also sets the route to `assistant`.
      await assistantOrVoicemail(deps, callerControlId, sessionId, sessionId, true, assistantIdFor(line, deps.assistantId));
    },
  };
}

async function onInitiated(deps: EventDeps, event: CallEvent, sessionId: string | null, dbOk: boolean): Promise<void> {
  const p = event.payload;
  if (p.direction !== "incoming") return;
  const callControlId = str(p.call_control_id);
  if (!callControlId) {
    deps.log("initiated_without_call_control_id", { sessionId });
    return;
  }
  // The line is the number that was called; a number no line has is the default line, as every call was before.
  const lines = await linesFor(deps, dbOk);
  const line = lineForNumber(lines, str(p.to));
  if (await blockedNumber(deps, str(p.from))) {
    await rejectBlocked(deps, event, sessionId, callControlId, storedLineId(line));
    return;
  }
  const assistantId = assistantIdFor(line, deps.assistantId);
  const screening = detectSpamFlag(p);
  let route: Route = screening.flagged ? "voicemail" : "assistant";
  let fallbackReason: string | null = null;
  // The owner's voicemail list: straight to voicemail, whatever else applies (but never past the block list).
  if (await voicemailListed(deps, str(p.from))) {
    route = "voicemail";
    fallbackReason = VOICEMAIL_LIST_REASON;
  }
  // Never send a caller to nowhere: without an assistant id, take a message instead.
  if (route === "assistant" && !assistantId) {
    deps.log("config_error", { missing: "ASSISTANT_ID" });
    route = "voicemail";
    fallbackReason = NO_ASSISTANT_REASON;
  }
  // Spending limits and open assistant calls: only matter for a call that would otherwise reach the
  // assistant. This read decides whether to ring the owner at all; the assistant itself is only given
  // through claimAssistant, which checks the same again in one statement.
  let limitStatus: LimitStatus | null = null;
  if (route === "assistant") {
    limitStatus = await spendingStatus(deps, sessionId);
    const reason = voicemailReasonFor(limitStatus, deps);
    if (reason) {
      route = "voicemail";
      fallbackReason = reason;
    }
  }
  // Human-first: ring the owner before the assistant. Only while D1 works (the ringing leg must be findable
  // again to cancel it) and with everything a Dial needs; otherwise straight to the assistant.
  const connectionId = str(p.connection_id);
  // The owner's saved hours are read only when ringing is possible at all; a failed read falls back to the variables.
  const ringable = route === "assistant" && deps.ring.mode !== "off" && !deps.ring.dnd && dbOk;
  const hours = ringable ? await readHoursForLine(deps.db, line.id, defaultHours(deps.ring), deps.log) : null;
  let steps = route === "assistant" ? ringPlan(deps.ring, (deps.now ?? (() => new Date()))(), deps.log, hours) : [];
  if (steps.length > 0 && (!dbOk || !sessionId || !connectionId)) {
    deps.log("ring_skipped", { reason: !dbOk ? "db_unavailable" : "missing_ids" });
    steps = [];
  }
  deps.log("initiated", { sessionId, route, ring: steps, flagged: screening.flagged, signal: screening.signal, payloadKeys: payloadKeys(p) });

  const patch: CallPatch = {
    callControlId,
    callLegId: str(p.call_leg_id),
    from: str(p.from),
    to: str(p.to),
    direction: "incoming",
    startedAt: str(p.start_time) ?? event.occurredAt,
    screening: screening.flagged ? "flagged" : "clear",
    screeningSignal: screening.signal,
    callerName: str(p.caller_id_name),
    ...callerVerification(p),
    // While a human is rung the route stays open; it becomes `human` or `assistant` when that is decided.
    route: steps.length > 0 ? null : route,
    status: "initiated",
    lineId: storedLineId(line),
  };
  let stored = false;
  if (sessionId) {
    await bestEffort(deps, "initiated", async () => {
      await upsertCall(deps.db, sessionId, patch);
      if (fallbackReason) await markVoicemailFallback(deps.db, sessionId, fallbackReason);
      stored = true;
    });
  }

  const key = sessionId ?? callControlId;
  if (route === "voicemail") {
    await answerPlain(deps, callControlId, key, "greeting");
    if (limitStatus?.reason) await announceLimits(deps.db, limitStatus, deps.sendMail, deps.log);
    return;
  }
  if (steps.length > 0 && sessionId && connectionId) {
    if (stored) {
      await startRinging(
        ringDeps(deps),
        {
          callerControlId: callControlId,
          sessionId,
          from: str(p.from),
          to: str(p.to),
          connectionId,
          carrierName: patch.callerName,
          attestation: patch.attestation,
          attestationValidated: patch.attestationValidated,
          // Kept out of client_state for the default line, so a single line rings exactly as before.
          lineId: line.isDefault ? null : line.id,
          announceLine: lines.length > 1 ? line.id : null,
        },
        steps,
      );
      return;
    }
    deps.log("ring_skipped", { reason: "db_unavailable" });
  }
  await assistantOrVoicemail(deps, callControlId, key, sessionId, false, assistantId);
}

async function onAnswered(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  const p = event.payload;
  if (sessionId) {
    await bestEffort(deps, "answered", () =>
      upsertCall(deps.db, sessionId, { callControlId: str(p.call_control_id), status: "answered", answeredAt: event.occurredAt }),
    );
  }
  const state = decodeState(p.client_state);
  const callControlId = str(p.call_control_id) ?? state?.c ?? null;
  // Only the voicemail path speaks; with the assistant attached to the answer, Telnyx starts it.
  if (state?.s === "greeting" && callControlId) await speakGreeting(deps, callControlId, sessionId ?? callControlId);
}

async function onSpeakEnded(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  const p = event.payload;
  const state = decodeState(p.client_state);
  if (p.status === "call_hangup") return;
  if (state?.s === "apology") {
    await hangUp(deps, str(p.call_control_id) ?? state.c, sessionId ?? state.c);
    return;
  }
  if (state?.s !== "greeting") return;
  const callControlId = str(p.call_control_id) ?? state.c;
  await startRecording(deps, callControlId, sessionId ?? callControlId);
}

async function onRecordingSaved(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  const p = event.payload;
  const urls = (p.recording_urls ?? {}) as { mp3?: unknown; wav?: unknown };
  const startedAt = str(p.recording_started_at);
  const endedAt = str(p.recording_ended_at);
  if (sessionId) {
    await bestEffort(deps, "recording", () =>
      upsertCall(deps.db, sessionId, {
        recordingUrl: str(urls.mp3) ?? str(urls.wav),
        recordingStartedAt: startedAt,
        recordingEndedAt: endedAt,
        recordingSecs: secondsBetween(startedAt, endedAt),
      }),
    );
  }
  const state = decodeState(p.client_state);
  let callControlId = str(p.call_control_id) ?? state?.c ?? null;
  let isVoicemail = state?.s === "record";
  // No usable client_state on the event: fall back to what was stored for the call.
  if (!state && sessionId) {
    try {
      const row = await getCall(deps.db, sessionId);
      if (row?.route === "voicemail") {
        isVoicemail = true;
        callControlId = callControlId ?? row.call_control_id;
      }
    } catch (error) {
      deps.log("db_error", { op: "recording_lookup", message: String(error) });
    }
  }
  if (isVoicemail && callControlId) await hangUp(deps, callControlId, sessionId ?? callControlId);

  // After the hangup, and after this event is answered: keep a copy of the audio, transcribe a voicemail
  // (when switched on) and tell the owner about it. None of them can delay or fail the call.
  if (sessionId) {
    const publicUrls = (p.public_recording_urls ?? {}) as { mp3?: unknown; wav?: unknown };
    const links = [urls.mp3, urls.wav, publicUrls.mp3, publicUrls.wav].map(str).filter((u): u is string => u !== null);
    const copy = copyRecording({ db: deps.db, bucket: deps.bucket, client: deps.client, log: deps.log }, sessionId, links, str(p.recording_id));
    deps.background(copy);
    if (isVoicemail) {
      const recordingSecs = secondsBetween(startedAt, endedAt);
      // The transcript reads the audio from R2 once the copy above is done. The email waits a few seconds
      // for it at most; the call page shows it whenever it is stored.
      const transcript =
        deps.transcription && (recordingSecs === null || recordingSecs >= MIN_VOICEMAIL_SECONDS)
          ? transcribeVoicemail({ db: deps.db, bucket: deps.bucket, speechToText: deps.transcription.speechToText, log: deps.log }, sessionId, copy)
          : undefined;
      if (transcript) deps.background(transcript);
      deps.background(
        emailVoicemail(
          {
            db: deps.db,
            send: deps.sendMail,
            origin: deps.origin,
            linkSecret: deps.linkSecret,
            assistantName: deps.assistantName,
            hubUrl: deps.hubUrl,
            callEmails: deps.callEmails,
            log: deps.log,
            transcriptWaitMs: deps.transcription?.waitMs,
          },
          sessionId,
          recordingSecs,
          transcript,
        ),
      );
      if (deps.notifyVoicemail) deps.background(deps.notifyVoicemail(sessionId, recordingSecs));
    }
  }
}

async function onHangup(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  const p = event.payload;
  if (sessionId) {
    await bestEffort(deps, "hangup", async () => {
      // The length counts from the answer when it is known: a caller who first waited while the owner's
      // phones rang (human-first routing) was not talking, or billed for the assistant, during that time.
      // Without a known answer it counts from the start of the call, as before.
      const answeredAt = (await getCall(deps.db, sessionId).catch(() => null))?.answered_at ?? null;
      await upsertCall(deps.db, sessionId, {
        callControlId: str(p.call_control_id),
        status: "completed",
        endedAt: event.occurredAt,
        durationSecs: secondsBetween(answeredAt, event.occurredAt) ?? secondsBetween(str(p.start_time), event.occurredAt),
        hangupCause: str(p.hangup_cause),
        hangupSource: str(p.hangup_source),
      });
    });
  }
  // The caller hung up while one of the owner's phones may still be ringing: stop it at once. The caller's
  // leg names the ringing leg in its client_state; without any state of ours, D1 is asked instead.
  if (decodeWaitState(p.client_state) || !decodeState(p.client_state)) {
    await cancelRinging(ringDeps(deps), p.client_state, sessionId);
  }
}

async function onConversation(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  const p = event.payload;
  const ended = event.type === "call.conversation.ended";
  await bestEffort(deps, event.type, () =>
    upsertCall(deps.db, sessionId, {
      callControlId: str(p.call_control_id),
      conversationId: str(p.conversation_id),
      endReason: ended ? str(p.reason) : null,
    }),
  );
  if (ended) await bestEffort(deps, "transcript", () => saveTranscript(deps.db, sessionId, parseTranscript(p.messages)));
  // On a Call Control application the leg stays connected (and billed) after the assistant stops,
  // for example on its silence timeout. Seen live on 2026-11-30: the caller sat in silence for 55
  // seconds. So the Worker ends the call itself, unless the assistant handed the call to someone else.
  const callControlId = str(p.call_control_id);
  if (ended && callControlId && !CONVERSATION_CONTINUES.has(str(p.reason) ?? "")) {
    await hangUp(deps, callControlId, sessionId);
  }
}

/** Reasons for a conversation ending that mean the call goes on without the assistant. */
const CONVERSATION_CONTINUES = new Set(["handoff", "transfer"]);

async function onStartFailed(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  const p = event.payload;
  const state = decodeState(p.client_state);
  const callControlId = str(p.call_control_id) ?? state?.c ?? null;
  deps.log("assistant_start_failed", { sessionId, reason: str(p.reason) });
  if (sessionId) {
    await bestEffort(deps, "fallback", () =>
      markVoicemailFallback(deps.db, sessionId, `assistant_start_failed:${str(p.reason) ?? "unknown"}`),
    );
  }
  if (callControlId) await speakGreeting(deps, callControlId, sessionId ?? callControlId);
}

/**
 * Handles one verified Call Control event. Throws (so the route answers 5xx and Telnyx redelivers)
 * only when a command fails in a way worth retrying; the event is marked handled afterwards.
 */
export async function handleCallEvent(deps: EventDeps, event: CallEvent): Promise<"handled" | "duplicate"> {
  let seen = false;
  let dbOk = true;
  try {
    seen = await hasSeenEvent(deps.db, event.id);
  } catch (error) {
    dbOk = false;
    deps.log("db_error", { op: "seen_check", message: String(error) });
  }
  if (seen) return "duplicate";

  const sessionId = str(event.payload.call_session_id);
  // Events of the owner's own legs (human-first routing) carry their own state; they never create or
  // change a call row of their own session, only the caller's.
  const legState = decodeLegState(event.payload.client_state);
  if (legState) await handleLegEvent(ringDeps(deps), event, legState);
  else await dispatch(deps, event, sessionId, dbOk);

  await bestEffort(deps, "mark_seen", () =>
    markEventSeen(deps.db, {
      id: event.id,
      type: event.type,
      callSessionId: sessionId,
      occurredAt: event.occurredAt,
      payloadKeys: payloadKeys(event.payload),
    }),
  );
  return "handled";
}

async function dispatch(deps: EventDeps, event: CallEvent, sessionId: string | null, dbOk: boolean): Promise<void> {
  switch (event.type) {
    case "call.initiated":
      await onInitiated(deps, event, sessionId, dbOk);
      break;
    case "call.answered":
      await onAnswered(deps, event, sessionId);
      break;
    case "call.speak.ended":
      await onSpeakEnded(deps, event, sessionId);
      break;
    case "call.recording.saved":
      await onRecordingSaved(deps, event, sessionId);
      break;
    case "call.hangup":
      await onHangup(deps, event, sessionId);
      break;
    case "call.conversation.created":
    case "call.conversation.ended":
      await onConversation(deps, event, sessionId);
      break;
    case "call.conversation.start_failed":
      await onStartFailed(deps, event, sessionId);
      break;
    default:
      break;
  }
}
