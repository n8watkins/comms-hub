// Texting's settings (worker/README.md, "Texting (built, switched off)").
//
// TEXTING is the one switch. Anything but "on" is off: the messaging webhook acknowledges and stores nothing,
// every texting API route answers 404 texting_off, GET /api/status says `texting: false`, and nothing can send.
// The caps are plain vars; a missing or unusable value falls back to its default.

export const TEXTING_PATH = "/telnyx/messaging";

export const DEFAULT_DAILY_CAP = 50;
export const DEFAULT_HOURLY_PER_NUMBER_CAP = 10;
/** The highest cap a var may set, so a typo cannot open the gates. */
export const MAX_CAP = 1000;

export interface TextingEnv {
  TEXTING?: string;
  TEXT_DAILY_CAP?: string;
  TEXT_HOURLY_PER_NUMBER_CAP?: string;
  TELNYX_MESSAGING_PROFILE_ID?: string;
  BUSINESS_NUMBER?: string;
}

export function textingOn(env: Pick<TextingEnv, "TEXTING">): boolean {
  return (env.TEXTING ?? "").trim().toLowerCase() === "on";
}

export interface TextLimits {
  /** Outgoing texts in any rolling 24 hours, to everyone together. */
  dailyCap: number;
  /** Outgoing texts to one number in any rolling hour. */
  hourlyPerNumberCap: number;
}

function cap(value: string | undefined, fallback: number): number {
  const text = (value ?? "").trim();
  if (!/^\d{1,4}$/.test(text)) return fallback;
  const n = Number(text);
  return n >= 1 && n <= MAX_CAP ? n : fallback;
}

export function readTextLimits(env: Pick<TextingEnv, "TEXT_DAILY_CAP" | "TEXT_HOURLY_PER_NUMBER_CAP">): TextLimits {
  return {
    dailyCap: cap(env.TEXT_DAILY_CAP, DEFAULT_DAILY_CAP),
    hourlyPerNumberCap: cap(env.TEXT_HOURLY_PER_NUMBER_CAP, DEFAULT_HOURLY_PER_NUMBER_CAP),
  };
}

/** Telnyx messaging profile ids are UUIDs. */
const PROFILE_ID = /^[0-9a-fA-F-]{16,64}$/;

/** The messaging profile texts are sent with, or null while it is not set up. */
export function messagingProfileId(env: Pick<TextingEnv, "TELNYX_MESSAGING_PROFILE_ID">): string | null {
  const value = (env.TELNYX_MESSAGING_PROFILE_ID ?? "").trim();
  return PROFILE_ID.test(value) ? value : null;
}
