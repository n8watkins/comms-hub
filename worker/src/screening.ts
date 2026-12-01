// Spam-flag detection for an inbound call.
//
// Telnyx documents the "flag_calls" signal as: caller name "SPAM LIKELY", SIP header
// `X-Telnyx-Call-Screening: SPAM LIKELY`, and `call_screening_result: "spam_likely"` on the Call
// Control `call.initiated` webhook. It does not document which of those reach a TeXML voice URL
// request, so every plausible signal is checked here, in one place, and the full list of
// parameter NAMES of each request is stored so the first real calls reveal which one is used.

// "SPAM LIKELY" (caller name, SIP header), "spam_likely" (screening result) or "likely spam".
const SPAM_TEXT = /spam[\s_-]*likely|likely[\s_-]*spam/i;
// A parameter whose name mentions screening / spam / reputation and whose value is just "spam".
const SCREENING_NAME = /screen|spam|reputation/i;

export interface Screening {
  flagged: boolean;
  /** Which parameter triggered the flag (name only, never a value). */
  signal: string | null;
}

export function detectSpamFlag(params: URLSearchParams): Screening {
  for (const [name, value] of params) {
    if (SPAM_TEXT.test(value)) return { flagged: true, signal: name };
    if (SCREENING_NAME.test(name) && value.trim().toLowerCase() === "spam") {
      return { flagged: true, signal: name };
    }
  }
  return { flagged: false, signal: null };
}

/** Parameter names only, sorted, for the audit trail. Values may contain personal data. */
export function paramNames(params: URLSearchParams): string[] {
  return [...new Set([...params.keys()])].sort();
}
