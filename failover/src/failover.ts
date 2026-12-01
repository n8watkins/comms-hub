// The safety net for calls. Telnyx sends events here only when the main Worker's webhook fails
// (the Call Control application's failover webhook URL). Deliberately small, with no database.
//
//   call.initiated (incoming) -> answer with the assistant attached (same command as the main Worker).
//                                If that fails: plain answer, then speak a short apology.
//                                If even the plain answer fails, do nothing more (the call is gone or
//                                already answered, and speaking into someone else's flow is wrong).
//   call.speak.ended (apology) -> hang up.
//   anything else             -> ignored.

import { TelnyxCommandError, type TelnyxClient } from "./telnyx";

export const APOLOGY =
  "Sorry, we are having a technical problem and cannot take your call right now. Please try again a little later. Goodbye.";
// The same voice as the voicemail greeting of the main Worker and the assistant.
export const APOLOGY_VOICE = "Telnyx.Ultra.a7a59115-2425-4192-844c-1e98ec7d6877";

type Step = "ai" | "apology";

// Same shape as the main Worker's client_state (base64 JSON {c, s}), so either Worker can read it.
export function encodeState(state: { c: string; s: Step }): string {
  return btoa(JSON.stringify(state));
}

export function decodeState(value: unknown): { c: string; s: string } | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed = JSON.parse(atob(value)) as { c?: unknown; s?: unknown };
    return typeof parsed.c === "string" && typeof parsed.s === "string" ? { c: parsed.c, s: parsed.s } : null;
  } catch {
    return null;
  }
}

export interface CallEvent {
  id: string;
  type: string;
  payload: Record<string, unknown>;
}

export function parseCallEvent(body: unknown): CallEvent | null {
  if (body === null || typeof body !== "object") return null;
  const data = (body as { data?: unknown }).data;
  if (data === null || typeof data !== "object") return null;
  const { id, event_type: type, payload } = data as Record<string, unknown>;
  if (typeof id !== "string" || typeof type !== "string") return null;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  return { id, type, payload: payload as Record<string, unknown> };
}

export interface FailoverDeps {
  client: TelnyxClient;
  assistantId: string;
  log: (event: string, data?: Record<string, unknown>) => void;
  /** Pause between two attempts; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
}

export type Outcome = "ignored" | "answered_with_assistant" | "apologised" | "gave_up" | "hung_up";

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

const SPEAK_RETRY_DELAY_MS = 600;

/**
 * Speaks the apology right after the answer command returned. Whether the call is ready to speak at
 * that moment is not settled in Telnyx's documentation, so one retry follows a short pause.
 */
async function speak(deps: FailoverDeps, callControlId: string, key: string, state: string): Promise<void> {
  const body = { payload: APOLOGY, payload_type: "text", voice: APOLOGY_VOICE, client_state: state };
  try {
    await deps.client.command(callControlId, "speak", body, `failover-speak-${key}`);
  } catch (first) {
    deps.log("failover_speak_retry", { key, message: String(first) });
    await (deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(SPEAK_RETRY_DELAY_MS);
    await deps.client.command(callControlId, "speak", body, `failover-speak-retry-${key}`);
  }
}

async function apologise(deps: FailoverDeps, callControlId: string, key: string): Promise<Outcome> {
  const state = encodeState({ c: callControlId, s: "apology" });
  try {
    await deps.client.command(callControlId, "answer", { client_state: state }, `failover-answer-plain-${key}`);
  } catch (error) {
    // Most likely the call was already answered or has ended: leave it alone.
    deps.log("failover_plain_answer_failed", { key, message: String(error) });
    if (error instanceof TelnyxCommandError && error.retryable) throw error;
    return "gave_up";
  }
  try {
    await speak(deps, callControlId, key, state);
  } catch (error) {
    deps.log("failover_speak_failed", { key, message: String(error) });
    // The caller is on the line and would hear silence: end the call instead.
    try {
      await deps.client.command(callControlId, "hangup", {}, `failover-hangup-${key}`);
    } catch (hangupError) {
      deps.log("failover_hangup_failed", { key, message: String(hangupError) });
    }
    return "gave_up";
  }
  return "apologised";
}

/** Handles one verified event. Throws only for an error worth a redelivery (network, 429, 5xx). */
export async function handleFailoverEvent(deps: FailoverDeps, event: CallEvent): Promise<Outcome> {
  const p = event.payload;
  const callControlId = str(p.call_control_id);
  if (!callControlId) return "ignored";
  const key = str(p.call_session_id) ?? callControlId;

  if (event.type === "call.speak.ended") {
    const state = decodeState(p.client_state);
    if (state?.s !== "apology") return "ignored";
    try {
      await deps.client.command(callControlId, "hangup", {}, `failover-hangup-${key}`);
    } catch (error) {
      // The caller may already have hung up.
      if (error instanceof TelnyxCommandError && !error.retryable) return "hung_up";
      throw error;
    }
    return "hung_up";
  }

  // The leg stays connected after the assistant stops (for example on its silence timeout), so end it,
  // unless the assistant handed the call to someone else.
  if (event.type === "call.conversation.ended") {
    const reason = str(p.reason) ?? "";
    if (reason === "handoff" || reason === "transfer") return "ignored";
    try {
      await deps.client.command(callControlId, "hangup", {}, `failover-hangup-${key}`);
    } catch (error) {
      if (error instanceof TelnyxCommandError && !error.retryable) return "hung_up";
      throw error;
    }
    return "hung_up";
  }

  if (event.type !== "call.initiated" || p.direction !== "incoming") return "ignored";
  deps.log("failover_call", { key });
  if (deps.assistantId) {
    try {
      await deps.client.command(
        callControlId,
        "answer",
        { assistant: { id: deps.assistantId }, client_state: encodeState({ c: callControlId, s: "ai" }) },
        `failover-answer-${key}`,
      );
      return "answered_with_assistant";
    } catch (error) {
      deps.log("failover_assistant_answer_failed", { key, message: String(error) });
    }
  }
  return apologise(deps, callControlId, key);
}
