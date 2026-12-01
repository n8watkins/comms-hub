// The block list as the owner API sees it. Storage is shared with the signed links (blocklist.ts), so a
// number blocked from an email shows here and the other way round.

import { addBlock, isBlocked, removeBlock } from "../blocklist";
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

export async function listBlocked(db: D1Database): Promise<BlockedNumber[]> {
  const { results } = await db
    .prepare(
      `SELECT b.number, b.note, b.created_at,
              (SELECT MAX(c.received_at) FROM calls c WHERE c.from_number = b.number) AS last_call_at,
              (SELECT COUNT(*) FROM calls c WHERE c.from_number = b.number) AS calls
       FROM blocked_numbers b ORDER BY b.created_at DESC, b.number`,
    )
    .all<{ number: string; note: string | null; created_at: string; last_call_at: string | null; calls: number }>();
  return results.map((r) => ({ number: r.number, note: r.note, createdAt: r.created_at, lastCallAt: r.last_call_at, calls: r.calls }));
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
