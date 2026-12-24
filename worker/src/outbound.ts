// Outgoing calls from the owner's phone app (and the Hub's keypad): the Worker is in the path of every one.
//
// The credential connection "<prefix> App" parks every call its SIP users place ("Park Outbound Calls",
// `outbound.call_parking_enabled`) and sends its events to /telnyx/outbound. Nothing reaches the phone
// network until this Worker says so, which is how Telnyx's own "outbound dialer" guide joins a WebRTC client
// to a backend (developers.telnyx.com/docs/voice/webrtc/use-cases/outbound-dialer):
//
//   app leg   call.initiated (direction outgoing, state parked)
//               -> the number is checked (classifyDestination): emergency, international, premium and
//                  service numbers are turned away with `reject`, so the app ends the call at once.
//               -> otherwise Dial the number from BUSINESS_NUMBER (the app cannot choose the caller id),
//                  with this Worker's state in client_state and its events sent here.
//   far leg   call.answered -> bridge it to the app leg. call.hangup before an answer -> `reject` the app
//                  leg with the closest SIP cause, so the app can say busy, no answer or not in service.
//                  call.hangup after the answer -> hang up the app leg.
//   app leg   call.hangup -> hang up the far leg (cancels its ringing when the owner gives up).
//
// The call is one row in `calls`, keyed by the app leg's call session id: direction `outgoing`, from the
// business number, to the number called, route NULL (routes describe incoming calls). `end_reason` holds the
// outcome (OUTCOMES below), which the app reads back (GET /api/calling/outgoing) to explain a failed call
// in plain words. `human_leg_control_id` holds the far leg, so it can be found when client_state is missing.
// Outgoing calls are never recorded and send no email, like the calls the owner answers himself.
//
// State in client_state, as in ring.ts:
//   far leg: {s: "o_far", a: app leg call control id, k: app leg call session id}
//   app leg: {s: "o_app", l: far leg call control id, k} (set with client_state_update after the Dial)

import { getCall, hasSeenEvent, markEventSeen, upsertCall, type CallPatch } from "./calls";
import type { CallEvent } from "./events";
import { defaultLine, lineOfCall, lineWithNumber, loadLines, storedLineId, type Line } from "./lines";
import { payloadKeys } from "./screening";
import { TelnyxCommandError, type TelnyxClient } from "./telnyx";

/** Seconds the far phone may ring before the call counts as not answered. */
export const OUTBOUND_RING_SECS = 60;
/** The longest an outgoing call may last, as a guard against a call left open: four hours. */
export const OUTBOUND_TIME_LIMIT_SECS = 4 * 60 * 60;
export const OUTBOUND_PATH = "/telnyx/outbound";

// -- Which numbers may be called -------------------------------------------------------------------

/**
 * Why a number is turned away. The app has the same rules and the same words (call/DialPolicy.kt).
 * `unknown_line`: the call asked to go out from a line (X-Hub-Line) that is not one of the account's lines.
 */
export type RefusedReason = "emergency" | "invalid" | "international" | "premium" | "service_code" | "outside_us_ca" | "unknown_line";

export type Destination = { kind: "ok"; e164: string; tollFree: boolean } | { kind: "refused"; reason: RefusedReason };

/** Emergency and crisis numbers. They are never placed through Telnyx: the app hands them to the phone. */
export const EMERGENCY_NUMBERS = new Set(["911", "112", "999", "000", "933", "988"]);

/**
 * NANP area codes that are not the US mainland or Canada: the Caribbean countries and the US territories.
 * They dial like +1 numbers but are billed as international calls, and several are known for "one ring"
 * callback fraud, so they are refused by default (NANPA's list of NANP countries, nationalnanpa.com).
 */
export const NON_US_CA_AREA_CODES = new Set([
  "242", "246", "264", "268", "284", "340", "345", "441", "473", "649", "658", "664", "670", "671", "684",
  "721", "758", "767", "784", "787", "809", "829", "849", "868", "869", "876", "939",
]);

/** Toll-free area codes (free to call from Telnyx in the US). */
export const TOLL_FREE_AREA_CODES = new Set(["800", "833", "844", "855", "866", "877", "888"]);

/**
 * Special-rate codes: 900 (premium), the 500-series personal numbers, 700, Canada's non-geographic 600 and
 * 622, and the 976 exchange (premium in many areas). Refused: the caller pays whatever the owner sets.
 */
const SPECIAL_AREA_CODES = new Set(["900", "500", "521", "522", "523", "524", "525", "526", "527", "528", "529", "533", "544", "566", "577", "588", "600", "622", "700"]);
const PREMIUM_EXCHANGES = new Set(["976"]);

/**
 * Decides whether a dialed number may be called through the business line. The number may come as E.164,
 * as digits, or as a SIP address (`sip:+15555550123@sip.telnyx.com`), as Telnyx sends `to` on a parked call.
 * Only the US and Canada are allowed; everything else has a reason the app explains in plain words.
 */
export function classifyDestination(raw: string | null | undefined): Destination {
  if (typeof raw !== "string") return { kind: "refused", reason: "invalid" };
  let value = raw.trim();
  const sip = /^sips?:([^@;]+)/i.exec(value);
  if (sip) value = sip[1] ?? "";
  value = value.replace(/[\s().\-/]/g, "");
  const plus = value.startsWith("+");
  const digits = plus ? value.slice(1) : value;
  if (digits === "" || !/^\d+$/.test(digits)) return { kind: "refused", reason: "invalid" };
  if (!plus && EMERGENCY_NUMBERS.has(digits)) return { kind: "refused", reason: "emergency" };
  if (!plus && /^[2-9]11$/.test(digits)) return { kind: "refused", reason: "service_code" };

  let national: string;
  if (plus) {
    if (!digits.startsWith("1")) return { kind: "refused", reason: "international" };
    national = digits.slice(1);
  } else if (digits.startsWith("011")) {
    return { kind: "refused", reason: "international" };
  } else if (digits.length === 11 && digits.startsWith("1")) {
    national = digits.slice(1);
  } else {
    national = digits;
  }
  if (national.length !== 10) return { kind: "refused", reason: "invalid" };
  const area = national.slice(0, 3);
  const exchange = national.slice(3, 6);
  if (!/^[2-9]\d\d$/.test(area) || !/^[2-9]\d\d$/.test(exchange)) return { kind: "refused", reason: "invalid" };
  if (/^[2-9]11$/.test(area)) return { kind: "refused", reason: "invalid" };
  if (NON_US_CA_AREA_CODES.has(area)) return { kind: "refused", reason: "outside_us_ca" };
  if (SPECIAL_AREA_CODES.has(area) || PREMIUM_EXCHANGES.has(exchange)) return { kind: "refused", reason: "premium" };
  // 822 and the other unassigned 8YY codes (reserved for toll-free) and 880 to 889 (paid toll-free).
  const unassignedTollFree = area[0] === "8" && area[1] === area[2] && !TOLL_FREE_AREA_CODES.has(area);
  if (unassignedTollFree || /^88[0-79]$/.test(area)) return { kind: "refused", reason: "premium" };
  return { kind: "ok", e164: `+1${national}`, tollFree: TOLL_FREE_AREA_CODES.has(area) };
}

// -- Outcomes ---------------------------------------------------------------------------------------

/**
 * How an outgoing call ended, stored in `calls.end_reason` and sent to the app. `refused:<reason>` is a
 * number this Worker turned away (RefusedReason).
 */
export type Outcome =
  | "connected"
  | "no_answer"
  | "busy"
  | "declined"
  | "invalid_number"
  | "not_allowed"
  | "no_funds"
  | "failed"
  | "cancelled"
  | `refused:${RefusedReason}`;

const SIP_OUTCOMES: Record<string, Outcome> = {
  "402": "no_funds",
  "403": "not_allowed",
  "404": "invalid_number",
  "408": "no_answer",
  "410": "invalid_number",
  "480": "no_answer",
  "484": "invalid_number",
  "486": "busy",
  "600": "busy",
  "603": "declined",
  "604": "invalid_number",
};

/** The outcome for a far leg that ended before it was answered, from Telnyx's hangup cause and SIP code. */
export function outcomeForHangup(cause: string | null, sipCause: string | null): Outcome {
  const sip = sipCause?.trim() ?? "";
  const fromSip = SIP_OUTCOMES[sip];
  if (fromSip) return fromSip;
  switch ((cause ?? "").trim().toLowerCase()) {
    case "user_busy":
      return "busy";
    case "timeout":
    case "no_answer":
      return "no_answer";
    case "call_rejected":
      return "declined";
    case "not_found":
    case "unallocated_number":
    case "invalid_number_format":
      return "invalid_number";
    default:
      return "failed";
  }
}

/** The outcome for a Dial that Telnyx refused outright. */
export function outcomeForDialError(error: unknown): Outcome {
  if (!(error instanceof TelnyxCommandError)) return "failed";
  if (error.status === 402 || /insufficient|balance|funds|credit/i.test(error.message)) return "no_funds";
  if (error.status === 403 || /whitelist|destination|spend|limit/i.test(error.message)) return "not_allowed";
  if (error.status === 422 && /number|format|invalid/i.test(error.message)) return "invalid_number";
  return "failed";
}

type RejectCause = "CALL_REJECTED" | "NOT_FOUND" | "TEMPORARILY_UNAVAILABLE" | "USER_BUSY";

/**
 * The SIP answer the app leg gets for an outcome (reject: USER_BUSY 486, NOT_FOUND 404, CALL_REJECTED 603,
 * TEMPORARILY_UNAVAILABLE 480). It is the app's first hint; the exact outcome comes from the API.
 */
export function rejectCauseFor(outcome: Outcome): RejectCause {
  if (outcome === "busy") return "USER_BUSY";
  if (outcome === "invalid_number" || outcome === "refused:invalid") return "NOT_FOUND";
  if (outcome === "declined" || outcome === "not_allowed" || outcome.startsWith("refused:")) return "CALL_REJECTED";
  return "TEMPORARILY_UNAVAILABLE";
}

// -- State ------------------------------------------------------------------------------------------

export interface FarState {
  s: "o_far";
  a: string;
  k: string;
}

export interface AppState {
  s: "o_app";
  l: string;
  k: string;
}

const encode = (value: FarState | AppState): string => btoa(JSON.stringify(value));

function parse(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(atob(value));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export function decodeFarState(value: unknown): FarState | null {
  const o = parse(value);
  if (!o || o.s !== "o_far") return null;
  const a = str(o.a);
  const k = str(o.k);
  return a && k ? { s: "o_far", a, k } : null;
}

export function decodeAppState(value: unknown): AppState | null {
  const o = parse(value);
  if (!o || o.s !== "o_app") return null;
  const l = str(o.l);
  const k = str(o.k);
  return l && k ? { s: "o_app", l, k } : null;
}

// -- Events -----------------------------------------------------------------------------------------

export interface OutboundDeps {
  db: D1Database;
  client: TelnyxClient;
  /** BUSINESS_NUMBER, E.164, or null when it is not set: then nothing is placed. */
  businessNumber: string | null;
  /** This Worker's origin, for the far leg's webhook_url. */
  origin: string;
  log: (event: string, data?: Record<string, unknown>) => void;
}

function secondsBetween(startIso: string | null, endIso: string | null): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round((end - start) / 1000);
}

/** A D1 failure must never stop a call: log it and carry on. */
async function bestEffort(deps: OutboundDeps, op: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    deps.log("db_error", { op, message: String(error) });
  }
}

/** Hangs up a leg; one that is already gone (4xx) is fine. Never throws. */
async function hangUpLeg(deps: OutboundDeps, callControlId: string, commandId: string, why: string): Promise<void> {
  try {
    await deps.client.command(callControlId, "hangup", {}, commandId);
    deps.log("outbound_hangup", { why });
  } catch (error) {
    const gone = error instanceof TelnyxCommandError && !error.retryable;
    deps.log(gone ? "outbound_leg_already_gone" : "outbound_hangup_failed", { why, message: String(error) });
  }
}

/**
 * Ends the waiting app leg with a SIP cause that matches the outcome. If Telnyx does not take `reject` for
 * this leg, it is hung up instead. Never throws.
 */
async function turnAway(deps: OutboundDeps, appLeg: string, key: string, outcome: Outcome): Promise<void> {
  try {
    await deps.client.command(appLeg, "reject", { cause: rejectCauseFor(outcome) }, `out-reject-${key}`);
    deps.log("outbound_rejected", { outcome });
  } catch (error) {
    deps.log("outbound_reject_failed", { outcome, message: String(error) });
    await hangUpLeg(deps, appLeg, `out-hangup-app-${key}`, "reject_failed");
  }
}

async function onAppInitiated(deps: OutboundDeps, event: CallEvent): Promise<void> {
  const p = event.payload;
  const appLeg = str(p.call_control_id);
  const key = str(p.call_session_id) ?? appLeg;
  if (!appLeg || !key) {
    deps.log("outbound_without_ids");
    return;
  }
  const classified = classifyDestination(str(p.to));
  // The line the call goes out from (the caller id the far phone sees): the one the app asked for, else the line
  // this number last called, else the default line. A line that is not the account's turns the call away.
  const lines = await loadLines(deps.db, deps.log);
  const choice = chooseLine(lines, lineHeader(p.custom_headers), await lastCalledLine(deps, lines, classified));
  const destination: Destination = classified.kind === "ok" && choice.kind === "unknown" ? { kind: "refused", reason: "unknown_line" } : classified;
  const line = choice.kind === "ok" ? choice.line : defaultLine(lines);
  const callerId = line.number ?? (line.isDefault ? deps.businessNumber : null);
  const patch: CallPatch = {
    callControlId: appLeg,
    callLegId: str(p.call_leg_id),
    from: callerId,
    to: destination.kind === "ok" ? destination.e164 : cleanDialed(str(p.to)),
    direction: "outgoing",
    startedAt: str(p.start_time) ?? event.occurredAt,
    status: "initiated",
    lineId: storedLineId(line),
  };
  deps.log("outbound_initiated", {
    sessionId: key,
    allowed: destination.kind === "ok",
    reason: destination.kind === "refused" ? destination.reason : null,
    ...(lines.length > 1 ? { line: line.id, lineBy: choice.kind === "ok" ? choice.by : "asked" } : {}),
  });

  if (destination.kind === "refused") {
    const outcome: Outcome = `refused:${destination.reason}`;
    await bestEffort(deps, "outbound_refused", () => upsertCall(deps.db, key, { ...patch, endReason: outcome }));
    await turnAway(deps, appLeg, key, outcome);
    return;
  }
  if (!callerId) {
    deps.log("config_missing", { missing: line.isDefault ? "BUSINESS_NUMBER" : "line_number", ...(line.isDefault ? {} : { line: line.id }) });
    await bestEffort(deps, "outbound_unconfigured", () => upsertCall(deps.db, key, { ...patch, endReason: "failed" }));
    await turnAway(deps, appLeg, key, "failed");
    return;
  }
  const connectionId = str(p.connection_id);
  if (!connectionId) {
    deps.log("outbound_without_connection_id", { sessionId: key });
    await bestEffort(deps, "outbound_failed", () => upsertCall(deps.db, key, { ...patch, endReason: "failed" }));
    await turnAway(deps, appLeg, key, "failed");
    return;
  }
  await bestEffort(deps, "outbound_initiated", () => upsertCall(deps.db, key, patch));

  let farLeg: string;
  try {
    const leg = await deps.client.dial(
      {
        connection_id: connectionId,
        to: destination.e164,
        // The caller id is the line's number from the Worker's own settings, never a number the app sent.
        from: callerId,
        timeout_secs: OUTBOUND_RING_SECS,
        time_limit_secs: OUTBOUND_TIME_LIMIT_SECS,
        webhook_url: `${deps.origin}${OUTBOUND_PATH}`,
        client_state: encode({ s: "o_far", a: appLeg, k: key }),
      },
      `out-dial-${key}`,
    );
    farLeg = leg.callControlId;
  } catch (error) {
    const outcome = outcomeForDialError(error);
    deps.log("outbound_dial_failed", { sessionId: key, outcome, message: String(error) });
    await bestEffort(deps, "outbound_dial_failed", () => upsertCall(deps.db, key, { endReason: outcome }));
    await turnAway(deps, appLeg, key, outcome);
    return;
  }
  deps.log("outbound_dialed", { sessionId: key, tollFree: destination.tollFree });
  await bestEffort(deps, "outbound_far_leg", () => upsertCall(deps.db, key, { humanLegControlId: farLeg }));
  try {
    await deps.client.updateClientState(appLeg, encode({ s: "o_app", l: farLeg, k: key }));
  } catch (error) {
    deps.log("outbound_state_update_failed", { message: String(error) });
  }
  // The owner may have hung up while the Dial was on its way: then nobody would cancel the far phone.
  try {
    if (!(await deps.client.isAlive(appLeg))) {
      await hangUpLeg(deps, farLeg, `out-hangup-far-${key}`, "app_gone_during_dial");
      await bestEffort(deps, "outbound_cancelled", () => upsertCall(deps.db, key, { endReason: "cancelled" }));
    }
  } catch (error) {
    deps.log("outbound_status_unknown", { message: String(error) });
  }
}

// -- Which line a call goes out from ------------------------------------------------------------------

/** The SIP header the app sets on its INVITE to choose the line: a line id ("second") or a line's number. */
export const OUTBOUND_LINE_HEADER = "X-Hub-Line";

/** The value of X-Hub-Line among the call's custom headers (Telnyx sends them as [{name, value}]), or null. */
export function lineHeader(headers: unknown): string | null {
  if (!Array.isArray(headers)) return null;
  for (const h of headers as unknown[]) {
    if (h === null || typeof h !== "object") continue;
    const { name, value } = h as { name?: unknown; value?: unknown };
    if (typeof name === "string" && name.toLowerCase() === OUTBOUND_LINE_HEADER.toLowerCase() && typeof value === "string") {
      const v = value.trim();
      return v === "" ? null : v.slice(0, 40);
    }
  }
  return null;
}

export type LineChoice = { kind: "ok"; line: Line; by: "asked" | "callback" | "default" } | { kind: "unknown" };

/**
 * The line an outgoing call uses. `asked` is X-Hub-Line (a line id or a line's number); one that matches no line is
 * `unknown`, and the call is refused rather than placed from a number the owner did not choose. Without one, a
 * call back goes out on the line the number last called (`lastCalled`), and anything else on the default line.
 */
export function chooseLine(lines: readonly Line[], asked: string | null, lastCalled: string | null): LineChoice {
  if (asked !== null) {
    const line = lines.find((l) => l.id === asked) ?? lineWithNumber(lines, asked);
    return line ? { kind: "ok", line, by: "asked" } : { kind: "unknown" };
  }
  const back = lastCalled ? lines.find((l) => l.id === lastCalled) : undefined;
  if (back) return { kind: "ok", line: back, by: "callback" };
  return { kind: "ok", line: defaultLine(lines), by: "default" };
}

/** The id of the line this number last called (lineOfCall), or null when it has not called. Never throws. */
async function lastCalledLine(deps: OutboundDeps, lines: readonly Line[], destination: Destination): Promise<string | null> {
  if (destination.kind !== "ok") return null;
  try {
    const row = await deps.db
      .prepare(
        `SELECT line_id, to_number FROM calls WHERE from_number = ?1 AND (direction IS NULL OR direction = 'incoming')
         ORDER BY received_at DESC LIMIT 1`,
      )
      .bind(destination.e164)
      .first<{ line_id: string | null; to_number: string | null }>();
    return row ? lineOfCall(lines, row).id : null;
  } catch (error) {
    deps.log("db_error", { op: "outbound_last_line", message: String(error) });
    return null;
  }
}

/** What the app dialed, kept for the history when it was refused: digits and a leading +, nothing else. */
function cleanDialed(raw: string | null): string | null {
  if (!raw) return null;
  const sip = /^sips?:([^@;]+)/i.exec(raw.trim());
  const value = (sip ? (sip[1] ?? "") : raw).replace(/[^\d+]/g, "").slice(0, 20);
  return value === "" ? null : value;
}

async function onFarEvent(deps: OutboundDeps, event: CallEvent, state: FarState): Promise<void> {
  const p = event.payload;
  const farLeg = str(p.call_control_id);
  if (!farLeg) return;
  switch (event.type) {
    case "call.answered": {
      await bestEffort(deps, "outbound_answered", () =>
        upsertCall(deps.db, state.k, { status: "answered", answeredAt: event.occurredAt, endReason: "connected" }),
      );
      try {
        await deps.client.command(farLeg, "bridge", { call_control_id: state.a }, `out-bridge-${state.k}`);
        deps.log("outbound_bridged", { sessionId: state.k });
      } catch (error) {
        // Most likely the owner hung up a moment ago: end the far side too.
        deps.log("outbound_bridge_failed", { message: String(error) });
        await hangUpLeg(deps, farLeg, `out-hangup-far-${state.k}`, "bridge_failed");
        await hangUpLeg(deps, state.a, `out-hangup-app-${state.k}`, "bridge_failed");
      }
      break;
    }
    case "call.hangup": {
      const row = await getCall(deps.db, state.k).catch(() => null);
      if (row?.answered_at) {
        // The person called hung up: end the app's side as well.
        await hangUpLeg(deps, state.a, `out-hangup-app-${state.k}`, "far_hung_up");
        return;
      }
      const outcome = outcomeForHangup(str(p.hangup_cause), str(p.sip_hangup_cause));
      // An app leg that is already gone means the owner gave up first: keep "cancelled", send nothing.
      const current = row ? await currentOutcome(deps, state.k) : null;
      if (current === "cancelled") return;
      await bestEffort(deps, "outbound_not_answered", () =>
        upsertCall(deps.db, state.k, { endReason: outcome, hangupCause: str(p.hangup_cause) }),
      );
      await turnAway(deps, state.a, state.k, outcome);
      break;
    }
    default:
      break;
  }
}

async function currentOutcome(deps: OutboundDeps, key: string): Promise<string | null> {
  try {
    const row = await deps.db.prepare("SELECT end_reason FROM calls WHERE call_session_id = ?1").bind(key).first<{ end_reason: string | null }>();
    return row?.end_reason ?? null;
  } catch (error) {
    deps.log("db_error", { op: "outbound_outcome", message: String(error) });
    return null;
  }
}

async function onAppHangup(deps: OutboundDeps, event: CallEvent, appState: AppState | null): Promise<void> {
  const p = event.payload;
  const key = appState?.k ?? str(p.call_session_id);
  if (!key) return;
  let row = null;
  try {
    row = await getCall(deps.db, key);
  } catch (error) {
    deps.log("db_error", { op: "outbound_hangup_lookup", message: String(error) });
  }
  // Without our state, only a call this Worker stored counts: anything else is not an app leg of ours.
  if (!appState && !row) return;
  const outcome = row ? await currentOutcome(deps, key) : null;
  await bestEffort(deps, "outbound_hangup", () =>
    upsertCall(deps.db, key, {
      status: "completed",
      endedAt: event.occurredAt,
      durationSecs: row?.answered_at ? secondsBetween(row.answered_at, event.occurredAt) : 0,
      hangupSource: str(p.hangup_source),
      // The owner ended the call before anyone answered and nothing else was decided.
      ...(outcome === null && !row?.answered_at ? { endReason: "cancelled" } : {}),
    }),
  );
  const farLeg = appState?.l ?? row?.human_leg_control_id ?? null;
  if (farLeg) await hangUpLeg(deps, farLeg, `out-hangup-far-${key}`, "app_hung_up");
}

/** True for the first event of a call the app placed: a parked outgoing leg with no state of ours. */
function isAppInitiated(event: CallEvent): boolean {
  const p = event.payload;
  return event.type === "call.initiated" && p.direction === "outgoing" && !decodeFarState(p.client_state);
}

/**
 * Handles one verified event on /telnyx/outbound (or a far-leg event that reached /telnyx/events). Events
 * that are not about an outgoing call are ignored. Throws only for a failure worth Telnyx retrying.
 */
export async function handleOutboundEvent(deps: OutboundDeps, event: CallEvent): Promise<"handled" | "duplicate" | "ignored"> {
  let seen = false;
  try {
    seen = await hasSeenEvent(deps.db, event.id);
  } catch (error) {
    deps.log("db_error", { op: "seen_check", message: String(error) });
  }
  if (seen) return "duplicate";

  const p = event.payload;
  const far = decodeFarState(p.client_state);
  let outcome: "handled" | "ignored" = "handled";
  if (far) {
    await onFarEvent(deps, event, far);
  } else if (isAppInitiated(event)) {
    await onAppInitiated(deps, event);
  } else if (event.type === "call.hangup") {
    await onAppHangup(deps, event, decodeAppState(p.client_state));
  } else {
    outcome = "ignored";
  }

  await bestEffort(deps, "mark_seen", () =>
    markEventSeen(deps.db, {
      id: event.id,
      type: event.type,
      callSessionId: far?.k ?? str(p.call_session_id),
      occurredAt: event.occurredAt,
      payloadKeys: payloadKeys(p),
    }),
  );
  return outcome;
}

// -- The app's question: how did my call end? -----------------------------------------------------------

export interface OutgoingResult {
  id: string;
  outcome: Outcome | null;
  status: string | null;
}

/**
 * The newest outgoing call to `to` stored at or after `since`: the app asks this right after a call that
 * did not connect, so it can say why. Null when the Worker has no such call (yet).
 */
export async function latestOutgoing(db: D1Database, to: string, since: string): Promise<OutgoingResult | null> {
  const row = await db
    .prepare(
      `SELECT call_session_id, end_reason, status FROM calls
       WHERE direction = 'outgoing' AND to_number = ?1 AND received_at >= ?2
       ORDER BY received_at DESC LIMIT 1`,
    )
    .bind(to, since)
    .first<{ call_session_id: string; end_reason: string | null; status: string | null }>();
  if (!row) return null;
  return { id: row.call_session_id, outcome: isOutcome(row.end_reason) ? row.end_reason : null, status: row.status };
}

const PLAIN_OUTCOMES = new Set(["connected", "no_answer", "busy", "declined", "invalid_number", "not_allowed", "no_funds", "failed", "cancelled"]);
const REFUSED = new Set<string>(["emergency", "invalid", "international", "premium", "service_code", "outside_us_ca", "unknown_line"]);

export function isOutcome(value: string | null): value is Outcome {
  if (value === null) return false;
  if (PLAIN_OUTCOMES.has(value)) return true;
  return value.startsWith("refused:") && REFUSED.has(value.slice("refused:".length));
}
