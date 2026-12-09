// The block list and the voicemail list as the owner API sees them. Storage is shared with the signed
// links (blocklist.ts), so a number put on a list from an email shows here and the other way round, and
// the same rule holds: a number is on at most one list (adding it to one takes it off the other).

import { addBlock, addVoicemail, isBlocked, isVoicemailListed, removeBlock, removeVoicemail } from "../blocklist";
import { isE164 } from "../links";

export const MAX_NOTE_LENGTH = 120;

export interface BlockedNumber {
  number: string;
  note: string | null;
  createdAt: string;
  /** The most recent call from the number, and how many calls it made, from the call history. */
  lastCallAt: string | null;
  calls: number;
}

export function cleanNote(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const note = value
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NOTE_LENGTH)
    .trim();
  return note === "" ? null : note;
}

/** Accepts E.164 as typed by a person: spaces, dashes, dots and parentheses are dropped; a 10-digit US number gets +1. */
export function normalizeNumber(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const compact = value.trim().replace(/[\s().-]/g, "");
  const candidate = /^\d{10}$/.test(compact) ? `+1${compact}` : /^1\d{10}$/.test(compact) ? `+${compact}` : compact;
  return isE164(candidate) ? candidate : null;
}

const LIST_TABLES = { blocked: "blocked_numbers", voicemail: "voicemail_numbers" } as const;

/** One list, newest first, each number with its call history. */
async function listWithCalls(db: D1Database, list: keyof typeof LIST_TABLES): Promise<BlockedNumber[]> {
  const { results } = await db
    .prepare(
      `SELECT b.number, b.note, b.created_at,
              (SELECT MAX(c.received_at) FROM calls c WHERE c.from_number = b.number) AS last_call_at,
              (SELECT COUNT(*) FROM calls c WHERE c.from_number = b.number) AS calls
       FROM ${LIST_TABLES[list]} b ORDER BY b.created_at DESC, b.number`,
    )
    .all<{ number: string; note: string | null; created_at: string; last_call_at: string | null; calls: number }>();
  return results.map((r) => ({ number: r.number, note: r.note, createdAt: r.created_at, lastCallAt: r.last_call_at, calls: r.calls }));
}

export async function listBlocked(db: D1Database): Promise<BlockedNumber[]> {
  return listWithCalls(db, "blocked");
}

/** The voicemail list: numbers that skip the assistant and go straight to voicemail. */
export async function listVoicemail(db: D1Database): Promise<BlockedNumber[]> {
  return listWithCalls(db, "voicemail");
}

/** Puts a number on the voicemail list (and off the block list). `created` is false when it was already on it. */
export async function sendToVoicemail(db: D1Database, number: string, note: string | null): Promise<{ created: boolean }> {
  const already = await isVoicemailListed(db, number);
  if (!already) await addVoicemail(db, number, note);
  return { created: !already };
}

/** Takes a number off the voicemail list. False when it was not on it. */
export async function unsendToVoicemail(db: D1Database, number: string): Promise<boolean> {
  if (!(await isVoicemailListed(db, number))) return false;
  await removeVoicemail(db, number);
  return true;
}

/** Blocks a number. `created` is false when it was already blocked (the old note is kept). */
export async function block(db: D1Database, number: string, note: string | null): Promise<{ created: boolean }> {
  const already = await isBlocked(db, number);
  if (!already) await addBlock(db, number, note);
  return { created: !already };
}

/** Unblocks a number. False when it was not blocked. */
export async function unblock(db: D1Database, number: string): Promise<boolean> {
  if (!(await isBlocked(db, number))) return false;
  await removeBlock(db, number);
  return true;
}
