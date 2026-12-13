// The two webhook tools the assistant calls during a call:
//   POST /telnyx/tools/find-times   open slots from the owner's real calendar (free/busy only)
//   POST /telnyx/tools/hold-time    a tentative hold, never a booking
//
// Both are signed by Telnyx like every webhook (Ed25519, checked in index.ts before these run). The
// body is the flat arguments object of the tool. The one thing that ties a request to a call is
// `call_control_id`, which the tool definition presets (preset_body_fields: "{{call_control_id}}"), so
// the model can neither see nor set it. The Worker accepts a request only when that id belongs to an
// assistant call it knows is in progress, and takes the caller's number from its own call record, never
// from the request.
//
// The assistant is not trusted to keep to its instructions (it can be talked around, and caller ID can
// be faked), so every limit lives here, as a plain var, enforced with atomic SQL:
//   - find_times: at most FIND_TIMES_MAX_PER_CALL lookups per call, only up to MEETING_HORIZON_DAYS
//     ahead, never more than three slots, and nothing about why a time is not offered;
//   - hold_time: only a time that find_times returned in this same call, at most HOLD_MAX_PER_CALL hold
//     per call, HOLD_MAX_PER_NUMBER pending per caller number, HOLD_MAX_PENDING pending in total;
//   - the invitation email of a known contact is the one on file, and no invitation is sent before the
//     owner confirms from the summary email.
// A limit is answered with words to say, never with an error. No answer holds an event title, anything
// about what the owner is busy with, or an email address.

import { clean } from "../summary";
import { insertBooking, insertPendingLimited, newId, pendingBusy, setEventId, deleteBooking } from "./bookings";
import {
  MAX_SLOTS,
  candidateStarts,
  createHoldEvent,
  findSlots,
  firstDay,
  freeBusy,
  isOpen,
  lastDay,
  parsePreferredDay,
  searchRange,
  type Busy,
  type MeetingKind,
} from "./calendar";
import { GoogleError, type GoogleClient } from "./client";
import type { MeetingRules } from "./config";
import { lookupContact } from "./contacts";
import { validEmail } from "./contactactions";
import { dayBefore, dayOf, spokenSlot } from "./time";

export interface ToolDeps {
  db: D1Database;
  google: GoogleClient | null;
  /** The shared meeting rules; a call's own line may change some of them (rulesForLine). */
  rules: MeetingRules;
  /**
   * The rules for one line: its meeting settings over the shared ones, its own booking calendar, and every line's
   * calendar as busy (linesettings.ts). Without it, every call uses `rules`, as before lines existed.
   */
  rulesForLine?: (lineId: string | null) => Promise<MeetingRules>;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

export interface ToolAnswer {
  status: number;
  body: Record<string, unknown>;
}

const reply = (body: Record<string, unknown>, status = 200): ToolAnswer => ({ status, body });

/** A call that began longer ago than this is not in progress, whatever its record says. */
const LIVE_WINDOW_MS = 6 * 3_600_000;

const INTERVIEW = /\binterview/i;

function parseKind(value: unknown): MeetingKind | "interview" | null {
  const v = typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
  if (v === "interview") return "interview";
  if (v === "call" || v === "phone" || v === "phone_call" || v === "video") return "call";
  if (v === "in_person" || v === "inperson" || v === "meeting" || v === "meet") return "in_person";
  return null;
}

function controlId(args: Record<string, unknown>): string | null {
  const raw = args.call_control_id;
  return typeof raw === "string" && raw !== "" && !raw.includes("{{") && raw.length <= 200 ? raw : null;
}

interface LiveCall {
  controlId: string;
  /** The caller's number from the Worker's own call record (E.164), or null. */
  from: string | null;
  /** The line the call came in on (migration 0024); null for the default line or a row without one. */
  lineId: string | null;
}

/** The assistant call this request belongs to, or null when the Worker does not know it as in progress. */
async function liveCall(deps: ToolDeps, args: Record<string, unknown>, nowMs: number): Promise<LiveCall | null> {
  const id = controlId(args);
  if (!id) return null;
  const since = new Date(nowMs - LIVE_WINDOW_MS).toISOString();
  const row = await deps.db
    .prepare(
      `SELECT * FROM calls
       WHERE call_control_id = ?1 AND route = 'assistant' AND status IN ('initiated', 'answered') AND received_at >= ?2`,
    )
    .bind(id, since)
    .first<{ from_number: string | null; line_id?: string | null }>();
  return row ? { controlId: id, from: row.from_number, lineId: row.line_id ?? null } : null;
}

/** The rules for the call's line; the shared ones when lines are not wired in or the line's cannot be read. */
async function rulesOf(deps: ToolDeps, call: LiveCall): Promise<MeetingRules> {
  if (!deps.rulesForLine) return deps.rules;
  try {
    return await deps.rulesForLine(call.lineId);
  } catch (error) {
    deps.log("line_rules_failed", { message: String(error) });
    return deps.rules;
  }
}

const rejected = (rules: MeetingRules): ToolAnswer =>
  reply({ status: "rejected", say: `I can't do that right now. I'll pass your request to ${rules.ownerFirstName}.` }, 403);

const unavailable = (rules: MeetingRules): ToolAnswer =>
  reply({
    status: "unavailable",
    say: `I can't see ${rules.ownerFirstName}'s calendar right now. I'll take your details and he will get back to you with a time.`,
  });

const callLimit = (rules: MeetingRules): ToolAnswer =>
  reply({ status: "limit", say: `I can't hold another time on this call, but I'll pass your preference to ${rules.ownerFirstName}.` });

const holdLimit = (rules: MeetingRules): ToolAnswer =>
  reply({ status: "limit", say: `I can't hold a time right now, but I'll pass your request to ${rules.ownerFirstName}, and he will get back to you.` });

const lookupLimit = (rules: MeetingRules): ToolAnswer =>
  reply({ status: "limit", say: `I can't look up more times on this call, but I'll pass your preference to ${rules.ownerFirstName}.` });

function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} or ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`;
}

function interviewAnswer(rules: MeetingRules): ToolAnswer {
  return reply({
    status: "interview",
    say: `Interviews are something ${rules.ownerFirstName} arranges himself, so I won't offer a time. I'll pass this along and he will reach out to you.`,
  });
}

const offerKey = (kind: MeetingKind, startMs: number): string => `${kind}|${new Date(startMs).toISOString()}`;

// -- find_times ----------------------------------------------------------------------------------------

export async function findTimes(deps: ToolDeps, args: Record<string, unknown>): Promise<ToolAnswer> {
  const nowMs = deps.now?.() ?? Date.now();
  const call = await liveCall(deps, args, nowMs);
  if (!call) return rejected(deps.rules);
  const rules = await rulesOf(deps, call);
  const kind = parseKind(args.kind);
  if (kind === "interview") return interviewAnswer(rules);
  if (!kind) return reply({ status: "need_kind", say: "Would you like a phone call, or to meet in person?" });
  if (!deps.google) return unavailable(rules);

  // At most N lookups per call: one atomic upsert whose WHERE clause holds the limit.
  const claim = await deps.db
    .prepare(
      `INSERT INTO call_tool_state (call_control_id, find_count, created_at) VALUES (?1, 1, ?2)
       ON CONFLICT(call_control_id) DO UPDATE SET find_count = find_count + 1 WHERE find_count < ?3`,
    )
    .bind(call.controlId, new Date(nowMs).toISOString(), rules.findTimesPerCall)
    .run();
  if (claim.meta.changes !== 1) return lookupLimit(rules);

  const preferred = parsePreferredDay(args.preferred_day, rules, nowMs);
  if (preferred && dayBefore(lastDay(rules, nowMs), preferred)) {
    return reply({ status: "none", say: `I can only look ${rules.horizonDays} days ahead. ${rules.ownerFirstName} will get back to you with options for that time.` });
  }
  try {
    const range = searchRange(rules, nowMs, preferred);
    const busy: Busy[] = [...(await freeBusy(deps.google, rules.busyCalendarIds, range.from, range.to, rules.timeZone)), ...(await pendingBusy(deps.db))];
    const slots = findSlots(rules, kind, busy, nowMs, preferred, MAX_SLOTS);
    if (slots.length === 0) {
      return reply({ status: "none", say: `I don't see an open time soon. ${rules.ownerFirstName} will get back to you with some options.` });
    }
    // Remember what was offered on this call: hold_time accepts nothing else.
    const state = await deps.db.prepare("SELECT offered FROM call_tool_state WHERE call_control_id = ?1").bind(call.controlId).first<{ offered: string }>();
    const offered = new Set<string>(parseOffered(state?.offered));
    for (const s of slots) offered.add(offerKey(kind, s.startMs));
    await deps.db.prepare("UPDATE call_tool_state SET offered = ?2 WHERE call_control_id = ?1").bind(call.controlId, JSON.stringify([...offered])).run();
    return reply({
      status: "ok",
      kind,
      say: `${rules.ownerFirstName} has ${slots.length === 1 ? "this time" : "these times"} open: ${listWords(slots.map((s) => s.spoken))}. Would any of those work?`,
      slots: slots.map((s) => ({ start: new Date(s.startMs).toISOString(), spoken: s.spoken })),
    });
  } catch (error) {
    deps.log("find_times_failed", { message: error instanceof GoogleError ? error.message : String(error) });
    return unavailable(rules);
  }
}

function parseOffered(value: string | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

// -- hold_time ---------------------------------------------------------------------------------------------

/** Is this exact start one the rules allow, and still open? Asks the calendar, so a made-up time is refused. */
async function slotStillOpen(deps: ToolDeps, rules: MeetingRules, google: GoogleClient, kind: MeetingKind, startMs: number, nowMs: number): Promise<"open" | "taken" | "invalid"> {
  const day = dayOf(startMs, rules.timeZone);
  if (startMs <= nowMs || dayBefore(day, firstDay(rules, nowMs)) || dayBefore(lastDay(rules, nowMs), day)) return "invalid";
  if (!candidateStarts(rules, kind, day).includes(startMs)) return "invalid";
  const from = startMs - 3_600_000;
  const to = startMs + 3_600_000 + rules.slotMinutes * 60_000;
  const busy = [...(await freeBusy(google, rules.busyCalendarIds, from, to, rules.timeZone)), ...(await pendingBusy(deps.db))];
  return isOpen(rules, busy, startMs) ? "open" : "taken";
}

async function releaseHold(db: D1Database, controlId: string): Promise<void> {
  await db.prepare("UPDATE call_tool_state SET hold_count = MAX(hold_count - 1, 0) WHERE call_control_id = ?1").bind(controlId).run();
}

export async function holdTime(deps: ToolDeps, args: Record<string, unknown>): Promise<ToolAnswer> {
  const nowMs = deps.now?.() ?? Date.now();
  const call = await liveCall(deps, args, nowMs);
  if (!call) return rejected(deps.rules);
  const rules = await rulesOf(deps, call);
  const number = call.from;
  const kindRaw = parseKind(args.kind);
  const reason = clean(args.reason, 300);
  const name = clean(args.caller_name, 100);

  // Interviews are never held. The call is flagged for the owner in the summary email, once per call.
  if (kindRaw === "interview" || INTERVIEW.test(reason) || (typeof args.kind === "string" && INTERVIEW.test(args.kind))) {
    const known = await deps.db.prepare("SELECT 1 AS hit FROM bookings WHERE call_control_id = ?1 AND status = 'interview'").bind(call.controlId).first();
    if (!known) {
      await insertBooking(deps.db, {
        id: newId(),
        status: "interview",
        kind: "interview",
        starts_at: null,
        ends_at: null,
        caller_number: number,
        call_control_id: call.controlId,
        guest_name: name || "Caller",
        guest_email: null,
        email_is_new: 0,
        reason: reason || "interview",
        created_at: new Date(nowMs).toISOString(),
        expires_at: null,
        line_id: call.lineId,
      });
    }
    return interviewAnswer(rules);
  }
  if (!kindRaw) return reply({ status: "need_kind", say: "Would you like a phone call, or to meet in person?" });
  const kind: MeetingKind = kindRaw;
  if (name === "") return reply({ status: "need_name", say: "May I have your name for the calendar?" });
  if (reason === "") return reply({ status: "need_reason", say: "What would you like to talk about?" });
  const startMs = typeof args.start === "string" ? Date.parse(args.start) : NaN;
  if (Number.isNaN(startMs)) return reply({ status: "need_slot", say: "Which of those times would you like?" });
  if (!deps.google) return unavailable(rules);

  // Only a time that find_times returned in this same call (and with this kind).
  const state = await deps.db.prepare("SELECT offered FROM call_tool_state WHERE call_control_id = ?1").bind(call.controlId).first<{ offered: string }>();
  if (!parseOffered(state?.offered).includes(offerKey(kind, startMs))) {
    return reply({ status: "need_slot", say: "I can only hold one of the times I offered. Let me look at the times again." });
  }

  // The guest's email. A known contact's is the one on file (read here; never returned or spoken). A
  // caller without one on file spells it out; it is only stored, and Google emails it nothing until the
  // owner confirms.
  const contact = number ? await lookupContact(deps.db, number) : null;
  const onFile = contact?.email?.toLowerCase() ?? null;
  const given = typeof args.email === "string" ? args.email.trim().toLowerCase().replace(/\s+/g, "") : "";
  if (!onFile && given !== "" && !validEmail(given)) {
    return reply({ status: "need_email", say: "I didn't catch that email address. Could you spell it out for me, slowly?" });
  }
  const email = onFile ?? (given !== "" ? given : null);
  if (!email) return reply({ status: "need_email", say: "What email address should the calendar invitation go to? Please spell it out." });

  // At most one hold per call: claim it before anything is created.
  const claim = await deps.db
    .prepare("UPDATE call_tool_state SET hold_count = hold_count + 1 WHERE call_control_id = ?1 AND hold_count < ?2")
    .bind(call.controlId, rules.holdsPerCall)
    .run();
  if (claim.meta.changes !== 1) return callLimit(rules);

  try {
    const open = await slotStillOpen(deps, rules, deps.google, kind, startMs, nowMs);
    if (open !== "open") {
      await releaseHold(deps.db, call.controlId);
      return reply({ status: "taken", say: "That time is no longer available. Let me find another one for you." });
    }
    const id = newId();
    const endMs = startMs + rules.slotMinutes * 60_000;
    const inserted = await insertPendingLimited(
      deps.db,
      {
        id,
        status: "pending",
        kind,
        starts_at: new Date(startMs).toISOString(),
        ends_at: new Date(endMs).toISOString(),
        caller_number: number,
        call_control_id: call.controlId,
        guest_name: name,
        guest_email: email,
        email_is_new: onFile ? 0 : 1,
        reason,
        created_at: new Date(nowMs).toISOString(),
        expires_at: new Date(nowMs + rules.holdExpiryHours * 3_600_000).toISOString(),
        line_id: call.lineId,
      },
      { perNumber: rules.holdsPerNumber, total: rules.holdsPending },
    );
    if (!inserted) {
      await releaseHold(deps.db, call.controlId);
      return holdLimit(rules);
    }
    try {
      const eventId = await createHoldEvent(deps.google, rules, {
        bookingId: id,
        guestName: name,
        kindLabel: kind === "call" ? "call" : "in person",
        reason,
        startMs,
        endMs,
      });
      await setEventId(deps.db, id, eventId, rules.calendarId);
    } catch (error) {
      await deleteBooking(deps.db, id);
      throw error;
    }
    const spoken = spokenSlot(startMs, nowMs, rules.timeZone);
    return reply({
      status: "held",
      when: spoken,
      say: `I've penciled in ${spoken}. ${rules.ownerFirstName} will confirm, and you'll get a calendar invitation by email.`,
    });
  } catch (error) {
    await releaseHold(deps.db, call.controlId);
    deps.log("hold_time_failed", { message: error instanceof GoogleError ? error.message : String(error) });
    return unavailable(rules);
  }
}
