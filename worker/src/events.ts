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

import {
  hasSeenEvent,
  markEventSeen,
  markVoicemailFallback,
  getCall,
  upsertCall,
  type CallPatch,
  type Route,
} from "./calls";
import { detectSpamFlag, payloadKeys } from "./screening";
import { TelnyxCommandError, type TelnyxClient } from "./telnyx";

export const VOICEMAIL_GREETING =
  "You've reached Nathan Watkins. Please leave a message after the tone. This call is recorded.";
// The same voice Juno uses (assistant/receptionist.json), so the line sounds like one system.
export const VOICEMAIL_VOICE = "Telnyx.Ultra.a7a59115-2425-4192-844c-1e98ec7d6877";
export const VOICEMAIL_MAX_SECONDS = 120;

type Step = "ai" | "greeting" | "record";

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
    if (typeof parsed.c === "string" && (parsed.s === "ai" || parsed.s === "greeting" || parsed.s === "record")) {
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
  log: (event: string, data?: Record<string, unknown>) => void;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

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
      payload: VOICEMAIL_GREETING,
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

// -- Event handlers ---------------------------------------------------------------------------

async function onInitiated(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  const p = event.payload;
  if (p.direction !== "incoming") return;
  const callControlId = str(p.call_control_id);
  if (!callControlId) {
    deps.log("initiated_without_call_control_id", { sessionId });
    return;
  }
  const screening = detectSpamFlag(p);
  let route: Route = screening.flagged ? "voicemail" : "assistant";
  // Never send a caller to nowhere: without an assistant id, take a message instead.
  let fallbackReason: string | null = null;
  if (route === "assistant" && !deps.assistantId) {
    deps.log("config_error", { missing: "ASSISTANT_ID" });
    route = "voicemail";
    fallbackReason = "no_assistant_configured";
  }
  deps.log("initiated", { sessionId, route, flagged: screening.flagged, signal: screening.signal, payloadKeys: payloadKeys(p) });

  const patch: CallPatch = {
    callControlId,
    callLegId: str(p.call_leg_id),
    from: str(p.from),
    to: str(p.to),
    direction: "incoming",
    startedAt: str(p.start_time) ?? event.occurredAt,
    screening: screening.flagged ? "flagged" : "clear",
    screeningSignal: screening.signal,
    route,
    status: "initiated",
  };
  if (sessionId) {
    await bestEffort(deps, "initiated", async () => {
      await upsertCall(deps.db, sessionId, patch);
      if (fallbackReason) await markVoicemailFallback(deps.db, sessionId, fallbackReason);
    });
  }

  const key = sessionId ?? callControlId;
  if (route === "voicemail") {
    await answerPlain(deps, callControlId, key, "greeting");
    return;
  }
  try {
    await deps.client.command(
      callControlId,
      "answer",
      { assistant: { id: deps.assistantId }, client_state: encodeState({ c: callControlId, s: "ai" }) },
      `answer-${key}`,
    );
  } catch (error) {
    deps.log("assistant_answer_failed", { sessionId, message: String(error) });
    await answerPlain(deps, callControlId, key, "greeting");
    // Marked only once the fallback answer worked, so a retried delivery still sees the original route.
    if (sessionId) await bestEffort(deps, "fallback", () => markVoicemailFallback(deps.db, sessionId, "assistant_answer_failed"));
  }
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
  if (state?.s !== "greeting") return;
  if (p.status === "call_hangup") return;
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
}

async function onHangup(deps: EventDeps, event: CallEvent, sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  const p = event.payload;
  await bestEffort(deps, "hangup", () =>
    upsertCall(deps.db, sessionId, {
      callControlId: str(p.call_control_id),
      status: "completed",
      endedAt: event.occurredAt,
      durationSecs: secondsBetween(str(p.start_time), event.occurredAt),
      hangupCause: str(p.hangup_cause),
      hangupSource: str(p.hangup_source),
    }),
  );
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
  try {
    seen = await hasSeenEvent(deps.db, event.id);
  } catch (error) {
    deps.log("db_error", { op: "seen_check", message: String(error) });
  }
  if (seen) return "duplicate";

  const sessionId = str(event.payload.call_session_id);
  switch (event.type) {
    case "call.initiated":
      await onInitiated(deps, event, sessionId);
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
