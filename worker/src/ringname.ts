// The name the owner's phone app shows when the Worker rings it (ring.ts, the app step's Dial).
//
// Telnyx's Dial takes `from_display_name`: "The from_display_name string to be used as the caller id name
// (SIP From Display Name). The string should have a maximum of 128 characters, containing only letters,
// numbers, spaces, and -_~!.+ special characters. If ommited, the display name will be the same as the
// number in the from field." (developers.telnyx.com/api-reference/call-commands/dial, read 2026-12-13).
// The caller's number stays the caller id (`from`); only the name beside it changes.
//
// Where the name comes from, in order: the owner's Google contact for the number (the contacts cache in
// D1, never Google itself), else the name the carrier sent with the call (`caller_id_name`), else nothing.
// The lookup has RING_NAME_BUDGET_MS; a slow or failed lookup rings with no name, never later.
//
// Caller ID can be faked, so a name matched by number is only as good as the number. When the carrier
// says the number is not verified (STIR/SHAKEN attestation C, or a failed validation), the name carries
// NOT_VERIFIED. A call with attestation A or B, or with none sent at all, carries no marker: many real
// calls arrive without full attestation, and a warning on all of them would teach the owner to ignore it.

import type { Attestation } from "./calls";
import { lookupContact, normalizePhone } from "./google/contacts";

/** How long ringing may wait for the contacts lookup (one indexed D1 read, normally a few milliseconds). */
export const RING_NAME_BUDGET_MS = 300;
/** At most this many characters reach the phone (Telnyx allows 128; a ring screen shows far fewer). */
export const RING_NAME_MAX = 40;
/** Added after the name when the carrier says the number is not verified. */
export const NOT_VERIFIED = " - not verified";

/** Carrier names that say nothing about who is calling: no name is better than these. */
const EMPTY_CARRIER_NAMES = new Set(["UNKNOWN", "UNAVAILABLE", "ANONYMOUS", "PRIVATE", "WIRELESS CALLER", "CELL PHONE", "OUT OF AREA", "RESTRICTED"]);

/**
 * The name made safe for `from_display_name`: accents dropped (José becomes Jose), apostrophes removed
 * (O'Brien becomes OBrien), every other character Telnyx does not allow (quotes, control characters,
 * commas, brackets, other scripts) turned into a space, spaces collapsed, at most `max` characters.
 * Null when no letter is left.
 */
export function sanitizeDisplayName(raw: string | null | undefined, max = RING_NAME_MAX): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/['‘’ʼ]/g, "")
    .replace(/[^A-Za-z0-9 \-_~!.+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .replace(/[\s\-_~!.+]+$/, "")
    .replace(/^[\s\-_~!.+]+/, "");
  return /[A-Za-z]/.test(cleaned) ? cleaned : null;
}

/** True when the carrier positively says the number is not verified. Missing values say nothing. */
export function carrierSaysUnverified(attestation: Attestation | null, validated: boolean | null): boolean {
  return attestation === "C" || validated === false;
}

/** The carrier's caller name, unless it is empty, only the number, or a placeholder such as WIRELESS CALLER. */
function carrierName(raw: string | null): string | null {
  if (!raw) return null;
  if (!/[A-Za-z]/.test(raw)) return null;
  if (EMPTY_CARRIER_NAMES.has(raw.trim().toUpperCase().replace(/\s+/g, " "))) return null;
  return raw;
}

export interface RingNameInput {
  from: string | null;
  /** `caller_id_name` from call.initiated. */
  carrierName: string | null;
  attestation: Attestation | null;
  attestationValidated: boolean | null;
}

export interface RingNameDeps {
  db: D1Database;
  log: (event: string, data?: Record<string, unknown>) => void;
  budgetMs?: number;
}

/** The owner's contact name for the number, or null; null as well when the lookup fails or runs out of time. */
async function contactName(deps: RingNameDeps, from: string | null): Promise<string | null> {
  const phone = normalizePhone(from);
  if (!phone) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), deps.budgetMs ?? RING_NAME_BUDGET_MS);
  });
  try {
    const found = await Promise.race([lookupContact(deps.db, phone), late]);
    if (found === "late") {
      deps.log("ring_name_late", {});
      return null;
    }
    return found ? found.display_name || found.organization || null : null;
  } catch (error) {
    deps.log("ring_name_failed", { message: String(error) });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The display name for the app's ring, or null to send none. Never throws. */
export async function ringDisplayName(deps: RingNameDeps, input: RingNameInput): Promise<string | null> {
  const marked = carrierSaysUnverified(input.attestation, input.attestationValidated);
  const raw = (await contactName(deps, input.from)) ?? carrierName(input.carrierName);
  const name = sanitizeDisplayName(raw, marked ? RING_NAME_MAX - NOT_VERIFIED.length : RING_NAME_MAX);
  if (!name) return null;
  return marked ? `${name}${NOT_VERIFIED}` : name;
}
