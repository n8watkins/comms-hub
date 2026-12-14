// The account's lines for the owner API (worker/README.md, "Lines"):
//
//   GET /api/lines                               every line, default first, with its icon, chip colors and what is set
//   GET /api/lines/:id/settings                  one line's own settings, the shared ones and what applies
//   PUT /api/lines/:id/settings/ringing          {takeAll, schedules}: each a value of its own, or null for "Same as all lines"
//   PUT /api/lines/:id/settings/meetings         {meetings}: an object of the meeting settings the line sets itself, or null
//   GET /api/calls/ringing                       incoming calls ringing right now, with their line (for the app's push path)
//
// Only the settings that can differ per line are here; the number, the assistant, the booking calendar and the
// summary address are set on the server with scripts/line-set.mjs and shown only as set or not (never their values).

import type { MeetingRules } from "../google/config";
import { readMeetingRules } from "../google/config";
import { apiLine, last4, type ApiLine, type Line } from "../lines";
import {
  effectiveHours,
  parseMeetingOverrides,
  readLineSettings,
  rulesForLine,
  writeLineMeetings,
  writeLineRinging,
  type LineSettings,
  type MeetingOverrides,
} from "../linesettings";
import { readRingConfig } from "../ring";
import { defaultHours, parseRingHours, readRingHours, ringHoursView, type RingHoursView, type RingSchedule } from "../ringhours";
import { apiError, json, methodNotAllowed, readJsonObject } from "./http";
import { callLine, type LineView } from "./lineview";

type Log = (event: string, data?: Record<string, unknown>) => void;

/** One line as GET /api/lines lists it. */
export interface LineSummary extends ApiLine {
  isDefault: boolean;
  position: number;
  /** The chip colors the Hub draws the name in when there is no icon. */
  chip: { bg: string; fg: string };
  /** What is set on the server for this line (never the values themselves). */
  configured: {
    /** The line has its own number; the default line otherwise uses BUSINESS_NUMBER. */
    number: boolean;
    /** Calls on the line can reach the receptionist (its own assistant, or ASSISTANT_ID on the default line). */
    assistant: boolean;
    /** Holds go to a calendar of the line's own; otherwise to the shared booking calendar. */
    bookingCalendar: boolean;
    /** Call emails go to an address of the line's own; otherwise to the owner's address. */
    summaryEmail: boolean;
  };
  /** Texting on this line. Always false: texting per line is not built yet. */
  texting: boolean;
}

function summaryOf(line: Line, view: LineView, envAssistantId: string | null): LineSummary {
  return {
    ...apiLine(line, view.origin, view.fallbackNumber),
    isDefault: line.isDefault,
    position: line.position,
    chip: { bg: line.chipBg, fg: line.chipFg },
    configured: {
      number: line.number !== null || (line.isDefault && last4(view.fallbackNumber) !== null),
      assistant: line.assistantId !== null || (line.isDefault && envAssistantId !== null && envAssistantId.trim() !== ""),
      bookingCalendar: line.bookingCalendarId !== null,
      summaryEmail: line.summaryEmail !== null,
    },
    texting: false,
  };
}

/** The meeting settings a line may set, in the API's shape. */
export interface MeetingView {
  minutes: number;
  bufferMinutes: number;
  callWindow: [number, number];
  inPersonWindow: [number, number];
  /** 1 = Monday ... 7 = Sunday. */
  days: number[];
}

function meetingView(rules: MeetingRules): MeetingView {
  return {
    minutes: rules.slotMinutes,
    bufferMinutes: rules.bufferMinutes,
    callWindow: [rules.callStart, rules.callEnd],
    inPersonWindow: [rules.inPersonStart, rules.inPersonEnd],
    days: [...rules.days],
  };
}

export interface LineSettingsView {
  line: LineSummary;
  ringing: {
    /** The line's own value, or null for "Same as all lines". */
    takeAll: boolean | null;
    /** The line's own schedules, or null for "Same as all lines". */
    schedules: RingSchedule[] | null;
    /** What applies to this line now: the shared settings with the line's own on top. */
    effective: RingHoursView;
  };
  meetings: {
    /** The settings the line sets itself (each missing one is shared), or null when it sets none. */
    own: MeetingOverrides | null;
    /** The shared meeting settings. */
    shared: MeetingView;
    /** What applies to this line. */
    effective: MeetingView;
  };
  updatedAt: string | null;
}

async function settingsView(env: Env, view: LineView, line: Line, own: LineSettings, log: Log): Promise<LineSettingsView> {
  const config = readRingConfig(env, log);
  const shared = await readRingHours(env.DB).catch((error: unknown) => {
    log("ring_hours_read_failed", { message: String(error) });
    return null;
  });
  const hours = effectiveHours(shared, own, defaultHours(config));
  const sharedRules = readMeetingRules(env);
  const effectiveRules = rulesForLine(sharedRules, own.meetings, line.bookingCalendarId, view.lines.map((l) => l.bookingCalendarId));
  return {
    line: summaryOf(line, view, env.ASSISTANT_ID ?? null),
    ringing: {
      takeAll: own.takeAll,
      schedules: own.schedules,
      effective: ringHoursView(config, hours ? { hours, updatedAt: own.updatedAt ?? shared?.updatedAt ?? "" } : null, new Date()),
    },
    meetings: { own: own.meetings, shared: meetingView(sharedRules), effective: meetingView(effectiveRules) },
    updatedAt: own.updatedAt,
  };
}

/** `{takeAll, schedules}` for one line: each a value, or null for "Same as all lines". */
function parseLineRinging(body: Record<string, unknown> | null): { ok: true; takeAll: boolean | null; schedules: RingSchedule[] | null } | { ok: false; message: string } {
  if (!body) return { ok: false, message: "Send the settings as a small JSON object." };
  const extra = Object.keys(body).filter((k) => k !== "takeAll" && k !== "schedules");
  if (extra.length > 0) return { ok: false, message: `Unknown field ${extra[0]}.` };
  if (!("takeAll" in body) || !("schedules" in body)) return { ok: false, message: "Send both takeAll and schedules; null means same as all lines." };
  const takeAll = body.takeAll;
  if (takeAll !== null && typeof takeAll !== "boolean") return { ok: false, message: "takeAll must be true, false or null." };
  if (body.schedules === null) return { ok: true, takeAll, schedules: null };
  const parsed = parseRingHours({ takeAll: false, schedules: body.schedules });
  return parsed.ok ? { ok: true, takeAll, schedules: parsed.hours.schedules } : parsed;
}

/** /api/lines and /api/lines/:id/settings[/ringing|/meetings]. */
export async function handleLines(request: Request, env: Env, view: LineView, log: Log, parts: string[]): Promise<Response> {
  if (parts.length === 0) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return json(200, { lines: view.lines.map((l) => summaryOf(l, view, env.ASSISTANT_ID ?? null)) });
  }
  const id = decodeURIComponent(parts[0] ?? "");
  const line = view.lines.find((l) => l.id === id);
  if (!line || parts[1] !== "settings" || parts.length > 3) return apiError(404, "not_found", "There is nothing here.");
  if (parts.length === 2) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return json(200, await settingsView(env, view, line, await readLineSettings(env.DB, line.id), log));
  }
  if (request.method !== "PUT") return methodNotAllowed("PUT");
  const body = await readJsonObject(request);
  if (parts[2] === "ringing") {
    const parsed = parseLineRinging(body);
    if (!parsed.ok) return apiError(400, "bad_settings", `${parsed.message} Nothing was changed.`);
    await writeLineRinging(env.DB, line.id, parsed.takeAll, parsed.schedules);
  } else if (parts[2] === "meetings") {
    if (!body || !("meetings" in body) || Object.keys(body).length !== 1) {
      return apiError(400, "bad_settings", "Send {\"meetings\": {...}}, or {\"meetings\": null} for same as all lines. Nothing was changed.");
    }
    if (body.meetings === null) {
      await writeLineMeetings(env.DB, line.id, null);
    } else {
      const parsed = parseMeetingOverrides(body.meetings);
      if (!parsed.ok) return apiError(400, "bad_settings", `${parsed.message} Nothing was changed.`);
      await writeLineMeetings(env.DB, line.id, parsed.value);
    }
  } else {
    return apiError(404, "not_found", "There is nothing here.");
  }
  return json(200, await settingsView(env, view, line, await readLineSettings(env.DB, line.id), log));
}

// -- Which line is ringing -------------------------------------------------------------------------------

/** How long a call stays in the ringing list without being answered or ended: the longest ring plus slack. */
export const RINGING_WINDOW_MS = 3 * 60_000;

export interface RingingCall {
  /** The call's session id, as /api/calls/:id. */
  id: string;
  /** The caller's number (E.164), or null when withheld. */
  from: string | null;
  callerIdName: string | null;
  receivedAt: string;
  line: ApiLine;
}

/**
 * Incoming calls that are ringing the owner right now: started in the last few minutes, not answered, not ended,
 * and sent to the owner's phones first (human-first ringing). The app reads this when a call push arrives (the
 * Telnyx push names only the caller), and matches by the caller's number. Newest first.
 */
export async function ringingCalls(db: D1Database, view: LineView, now: Date = new Date()): Promise<RingingCall[]> {
  const since = new Date(now.getTime() - RINGING_WINDOW_MS).toISOString();
  const { results } = await db
    .prepare(
      `SELECT call_session_id, from_number, to_number, caller_name, received_at, line_id, direction FROM calls
       WHERE received_at >= ?1 AND status = 'initiated' AND route IS NULL AND (direction IS NULL OR direction = 'incoming')
       ORDER BY received_at DESC LIMIT 10`,
    )
    .bind(since)
    .all<{ call_session_id: string; from_number: string | null; to_number: string | null; caller_name: string | null; received_at: string; line_id: string | null; direction: string | null }>();
  return results.map((r) => ({
    id: r.call_session_id,
    from: r.from_number,
    callerIdName: r.caller_name,
    receivedAt: r.received_at,
    line: callLine(view, r),
  }));
}
