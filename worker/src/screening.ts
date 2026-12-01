// Spam-flag detection for an inbound call, from the `call.initiated` payload.
//
// Telnyx documents the flag_calls signal as `call_screening_result: "spam_likely"` on the
// `call.initiated` event (a support article also shows an object form with action/reputation/
// shaken_stir_attestation), and as the caller name "SPAM LIKELY". A missing field is not flagged.

const SPAM_TEXT = /spam[\s_-]*likely|likely[\s_-]*spam/i;

export interface Screening {
  flagged: boolean;
  /** Which payload field triggered the flag (name only). */
  signal: "call_screening_result" | "caller_id_name" | null;
}

function indicatesSpam(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  return SPAM_TEXT.test(typeof value === "string" ? value : JSON.stringify(value));
}

export function detectSpamFlag(payload: Record<string, unknown>): Screening {
  if (indicatesSpam(payload.call_screening_result)) return { flagged: true, signal: "call_screening_result" };
  if (indicatesSpam(payload.caller_id_name)) return { flagged: true, signal: "caller_id_name" };
  return { flagged: false, signal: null };
}

/** Field names only, sorted, for the audit trail. Values may contain personal data. */
export function payloadKeys(payload: Record<string, unknown>): string[] {
  return Object.keys(payload).sort();
}
