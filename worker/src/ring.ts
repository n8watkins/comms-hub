// Human-first routing: ring the owner's phone app, then his cell, before the AI receptionist answers.
//
// The caller's (inbound) leg is never answered while a human is being rung, so the caller keeps hearing
// ringback, is not billed as an assistant call and can never land in anyone's voicemail. For each step
// the Worker places a new outbound leg with Dial (POST /calls) and bridges it to the waiting caller only
// when a human accepts:
//   app step:  Dial APP_SIP_URI for RING_APP_SECS, with the caller's name for the ring screen when one is
//              known (ringname.ts). On call.answered: bridge.
//   cell step: Dial OWNER_CELL for RING_CELL_SECS. On call.answered: "Press 1 to accept" (gather_using_speak,
//              one digit, two tries). Only a 1 bridges; anything else hangs the cell leg up.
// A leg that ends without having been bridged (no answer, declined, unregistered, failed, rejected at the
// prompt) moves the call on to the next step, and after the last step to the assistant, exactly as a call
// without this feature. That decision is taken in one place only, the leg's call.hangup, so duplicate or
// overlapping events cannot start two next steps.
//
// State travels in client_state, as in events.ts:
//   on each owner leg:   {s: "h_ring" | "h_gate" | "h_live", w, c, k, p, f, t, x} (see LegState)
//   on the caller's leg: {s: "h_wait", c, l, w}, set with client_state_update, so the caller's call.hangup
//                        names the leg to cancel.
// D1 keeps the same leg id (calls.human_leg_control_id) and is the fallback when client_state is missing.
// Human steps only run while D1 works (the caller checks that first): without it a leg could not be found
// again to cancel, so the call goes straight to the assistant.

import { getCall, upsertCall, type Attestation, type CallPatch, type HumanDevice } from "./calls";
import { TIME_ZONE } from "./limits";
import { ringDisplayName } from "./ringname";
import { decideWithHours, type RingHours } from "./ringhours";
import { TelnyxCommandError, type TelnyxClient } from "./telnyx";

export type RingMode = "off" | "app" | "app_then_cell" | "cell";

/** What the owner hears on his cell before the call is put through. */
/** What the owner hears on the cell before the call is put through; OWNER_NAME is optional. */
export function cellPrompt(ownerName: string | undefined): string {
  const name = (ownerName ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  return name ? `Call for ${name}. Press 1 to accept.` : "Incoming call. Press 1 to accept.";
}
export const DEFAULT_RING_APP_SECS = 15;
export const DEFAULT_RING_CELL_SECS = 20;
/** Bounds for each ring time. Telnyx accepts 5 to 600 seconds; the upper bound keeps the caller's wait short. */
export const MIN_RING_SECS = 5;
export const MAX_RING_SECS = 45;
export const DEFAULT_QUIET_START = "21:00";
export const DEFAULT_QUIET_END = "08:00";
/** The prompt plays at most twice, each followed by this wait for a key. */
export const GATE_TRIES = 2;
export const GATE_TIMEOUT_MS = 5000;

export interface RingConfig {
  mode: RingMode;
  appSipUri: string | null;
  ownerCell: string | null;
  appSecs: number;
  cellSecs: number;
  /** Minutes after midnight, Los Angeles time. Equal values mean no quiet hours. */
  quietStart: number;
  quietEnd: number;
  dnd: boolean;
  /** `caller`: show the caller's number on the cell. `line`: show the professional number. */
  cellCallerId: "caller" | "line";
  promptVoice: string;
  /** OWNER_NAME: the name spoken on the cell before the call is put through (may be empty). */
  ownerName: string;
}

/** The plain vars and the two optional secrets (declared in optional-secrets.d.ts, so they may be absent). */
export type RingEnv = Partial<
  Pick<Env, "RING_MODE" | "RING_APP_SECS" | "RING_CELL_SECS" | "QUIET_START" | "QUIET_END" | "DND" | "CELL_CALLER_ID" | "RING_PROMPT_VOICE" | "APP_SIP_URI" | "OWNER_CELL" | "OWNER_NAME">
>;

type Log = (event: string, data?: Record<string, unknown>) => void;

const E164 = /^\+[1-9]\d{6,14}$/;
const SIP_URI = /^sips?:[^@\s]+@[^@\s]+$/i;

function seconds(value: string | undefined, fallback: number, name: string, log: Log): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n)) {
    log("config_error", { invalid: name });
    return fallback;
  }
  return Math.min(MAX_RING_SECS, Math.max(MIN_RING_SECS, n));
}

/** A 24-hour "HH:MM" setting as minutes after midnight; an unusable one is logged and gives the fallback. */
export function clock(value: string | undefined, fallback: string, name: string, log: Log): number {
  const raw = value === undefined || value.trim() === "" ? fallback : value.trim();
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (match) return Number(match[1]) * 60 + Number(match[2]);
  log("config_error", { invalid: name });
  return clock(fallback, fallback, name, log);
}

/** Reads the ring settings. Anything unusable falls back to a safe value and is logged. */
export function readRingConfig(env: RingEnv, log: Log): RingConfig {
  const rawMode = (env.RING_MODE ?? "").trim() || "off";
  let mode: RingMode = "off";
  if (rawMode === "app" || rawMode === "app_then_cell" || rawMode === "cell" || rawMode === "off") mode = rawMode;
  else log("config_error", { invalid: "RING_MODE" });

  const appSipUri = env.APP_SIP_URI?.trim() ?? "";
  const ownerCell = env.OWNER_CELL?.trim() ?? "";
  const rawCallerId = (env.CELL_CALLER_ID ?? "").trim() || "caller";
  if (rawCallerId !== "caller" && rawCallerId !== "line") log("config_error", { invalid: "CELL_CALLER_ID" });
  return {
    mode,
    appSipUri: SIP_URI.test(appSipUri) ? appSipUri : null,
    ownerCell: E164.test(ownerCell) ? ownerCell : null,
    appSecs: seconds(env.RING_APP_SECS, DEFAULT_RING_APP_SECS, "RING_APP_SECS", log),
    cellSecs: seconds(env.RING_CELL_SECS, DEFAULT_RING_CELL_SECS, "RING_CELL_SECS", log),
    quietStart: clock(env.QUIET_START, DEFAULT_QUIET_START, "QUIET_START", log),
    quietEnd: clock(env.QUIET_END, DEFAULT_QUIET_END, "QUIET_END", log),
    dnd: (env.DND ?? "").trim().toLowerCase() === "on",
    cellCallerId: rawCallerId === "line" ? "line" : "caller",
    promptVoice: (env.RING_PROMPT_VOICE ?? "").trim(),
    ownerName: (env.OWNER_NAME ?? "").trim(),
  };
}

/**
 * True when the ring settings are all usable and every phone the mode names has its secret. For the deep
 * health check: a typo would otherwise only mean that the owner's phone silently never rings.
 */
export function ringConfigValid(env: RingEnv): boolean {
  let problems = 0;
  const config = readRingConfig(env, () => {
    problems += 1;
  });
  if (problems > 0) return false;
  if (config.mode === "off") return true;
  const needsApp = config.mode !== "cell";
  const needsCell = config.mode !== "app";
  return (!needsApp || config.appSipUri !== null) && (!needsCell || config.ownerCell !== null);
}

const minuteFormatter =new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });

/** True inside the quiet window, Los Angeles time. The window may wrap past midnight. */
export function inQuietHours(now: Date, start: number, end: number): boolean {
  if (start === end) return false;
  const parts = Object.fromEntries(minuteFormatter.formatToParts(now).map((p) => [p.type, p.value]));
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/**
 * The phones to ring for a new call, in order. Empty means: straight to the assistant.
 * `hours` are the owner's saved ringing hours (ringhours.ts); when present they replace the quiet-hours
 * variables, and `mode` off and `dnd` still win over them. Without them the variables decide, as before.
 */
export function ringPlan(config: RingConfig, now: Date, log: Log, hours: RingHours | null = null): HumanDevice[] {
  if (config.mode === "off") return [];
  if (config.dnd) {
    log("ring_skipped", { reason: "dnd" });
    return [];
  }
  if (hours) {
    const decision = decideWithHours(hours, now);
    if (!decision.rings) {
      log("ring_skipped", { reason: decision.reason });
      return [];
    }
  } else if (inQuietHours(now, config.quietStart, config.quietEnd)) {
    log("ring_skipped", { reason: "quiet_hours" });
    return [];
  }
  const wanted: HumanDevice[] = config.mode === "app" ? ["app"] : config.mode === "cell" ? ["cell"] : ["app", "cell"];
  return wanted.filter((device) => {
    const ok = device === "app" ? config.appSipUri !== null : config.ownerCell !== null;
    if (!ok) log("config_missing", { step: device, missing: device === "app" ? "APP_SIP_URI" : "OWNER_CELL" });
    return ok;
  });
}

// -- State ------------------------------------------------------------------------------------

type LegStep = "h_ring" | "h_gate" | "h_live";

/** client_state on one of the owner's legs. */
export interface LegState {
  /** h_ring: ringing or just answered. h_gate: the cell prompt is playing. h_live: bridged to the caller. */
  s: LegStep;
  /** Which phone this leg rings. */
  w: HumanDevice;
  /** The caller's call control id. */
  c: string;
  /** The caller's call session id: the D1 key and the base of every command_id. */
  k: string;
  /** The phones still to try after this one. */
  p: HumanDevice[];
  /** The caller's number (E.164) or null when it cannot be shown. */
  f: string | null;
  /** The professional number the caller dialed. */
  t: string | null;
  /** The Call Control application id that places the legs. */
  x: string;
  /** The line the call came in on (lines.ts); missing on legs placed before lines existed (the default line). */
  n?: string | null;
}

/** client_state on the caller's leg while one of the owner's legs rings. */
export interface WaitState {
  s: "h_wait";
  c: string;
  /** The ringing leg's call control id. */
  l: string;
  w: HumanDevice;
}

const encode = (value: LegState | WaitState): string => btoa(JSON.stringify(value));
const isDevice = (v: unknown): v is HumanDevice => v === "app" || v === "cell";
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

function parse(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(atob(value));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function decodeLegState(value: unknown): LegState | null {
  const o = parse(value);
  if (!o || (o.s !== "h_ring" && o.s !== "h_gate" && o.s !== "h_live")) return null;
  const c = strOrNull(o.c);
  const k = strOrNull(o.k);
  const x = strOrNull(o.x);
  if (!c || !k || !x || !isDevice(o.w) || !Array.isArray(o.p) || !o.p.every(isDevice)) return null;
  const n = strOrNull(o.n);
  return { s: o.s, w: o.w, c, k, p: o.p, f: strOrNull(o.f), t: strOrNull(o.t), x, ...(n ? { n } : {}) };
}

export function decodeWaitState(value: unknown): WaitState | null {
  const o = parse(value);
  if (!o || o.s !== "h_wait") return null;
  const c = strOrNull(o.c);
  const l = strOrNull(o.l);
  return c && l && isDevice(o.w) ? { s: "h_wait", c, l, w: o.w } : null;
}

// -- Ringing ------------------------------------------------------------------------------------

export interface RingDeps {
  db: D1Database;
  client: TelnyxClient;
  config: RingConfig;
  /** The voice for the cell prompt when RING_PROMPT_VOICE is empty. */
  defaultVoice: string;
  log: Log;
  /**
   * Answers the caller with the assistant attached, exactly as a call without human-first routing. `lineId` is the
   * line the call came in on (null: the default line), whose assistant answers.
   */
  toAssistant: (callerControlId: string, sessionId: string, lineId: string | null) => Promise<void>;
}

/** The SIP headers that tell the phone app which line is ringing (see worker/README.md, "Which line is ringing"). */
export const LINE_HEADER = "X-Hub-Line";
export const CALL_HEADER = "X-Hub-Call";

/** What the Worker knows about the caller when the first phone is rung. */
export interface RingStart {
  callerControlId: string;
  sessionId: string;
  from: string | null;
  to: string | null;
  connectionId: string;
  /** For the name the app shows (ringname.ts): the carrier's caller name and its verdict on the number. */
  carrierName?: string | null;
  attestation?: Attestation | null;
  attestationValidated?: boolean | null;
  /** The line the call came in on; null or missing for the default line (kept out of client_state then). */
  lineId?: string | null;
  /**
   * The line id to tell the app (LINE_HEADER and CALL_HEADER on its SIP INVITE), or null. Set only while the
   * account has more than one line, so a single line rings exactly as before lines existed.
   */
  announceLine?: string | null;
}

async function bestEffort(deps: RingDeps, op: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    deps.log("db_error", { op, message: String(error) });
  }
}

function secondsBetween(startIso: string | null, endIso: string | null): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round((end - start) / 1000);
}

/** Hangs up one leg. A leg that is already gone (4xx) is fine; other failures are logged, never raised. */
async function hangUpLeg(deps: RingDeps, callControlId: string, commandId: string, why: string): Promise<void> {
  try {
    await deps.client.command(callControlId, "hangup", {}, commandId);
    deps.log("ring_leg_hangup", { why });
  } catch (error) {
    const gone = error instanceof TelnyxCommandError && !error.retryable;
    deps.log(gone ? "ring_leg_already_gone" : "ring_leg_hangup_failed", { why, message: String(error) });
  }
}

/**
 * Rings the first phone of `steps` that can be dialed. Returns false when none could be (each failure is
 * logged), so the caller goes on to the assistant. Never throws.
 */
async function ringNext(
  deps: RingDeps,
  base: Omit<LegState, "s" | "w" | "p">,
  steps: HumanDevice[],
  appName: string | null = null,
  appHeaders: Array<{ name: string; value: string }> | null = null,
): Promise<boolean> {
  const { config } = deps;
  for (let i = 0; i < steps.length; i += 1) {
    const w = steps[i];
    if (!w) continue;
    const to = w === "app" ? config.appSipUri : config.ownerCell;
    if (!to) continue;
    const state: LegState = { ...base, s: "h_ring", w, p: steps.slice(i + 1) };
    // The caller's own number when it can be shown, otherwise the professional number. `diversion` names
    // the active inbound call, which is how Telnyx lets the caller's number be the caller id (see README).
    const showCaller = base.f !== null && base.t !== null && (w === "app" || config.cellCallerId === "caller");
    const from = showCaller ? base.f : base.t;
    if (!from) {
      deps.log("ring_dial_skipped", { step: w, reason: "no_caller_id" });
      continue;
    }
    try {
      const body = {
        connection_id: base.x,
        to,
        from,
        ...(showCaller ? { diversion: base.t } : {}),
        timeout_secs: w === "app" ? config.appSecs : config.cellSecs,
        client_state: encode(state),
      };
      // Only the app gets the caller's name (ringname.ts), and only with the caller's own number as caller id.
      const name = w === "app" && showCaller ? appName : null;
      // Only the app is told which line rings; the cell cannot read SIP headers.
      const headers = w === "app" ? appHeaders : null;
      const leg = await dialWithName(deps, body, name, `ring-${w}-${base.k}`, headers);
      deps.log("ring_dialed", { step: w, sessionId: base.k });
      // Remember the ringing leg on the caller's leg and in D1, so a caller who hangs up can have it cancelled.
      try {
        await deps.client.updateClientState(base.c, encode({ s: "h_wait", c: base.c, l: leg.callControlId, w }));
      } catch (error) {
        deps.log("ring_state_update_failed", { step: w, message: String(error) });
      }
      await bestEffort(deps, "ring_leg", () => upsertCall(deps.db, base.k, { humanLegControlId: leg.callControlId }));
      return true;
    } catch (error) {
      deps.log("ring_dial_failed", { step: w, message: String(error) });
    }
  }
  return false;
}

/**
 * Dials, with `from_display_name` when there is a name and `custom_headers` when there are headers. Should Telnyx
 * refuse the request itself (400 or 422, for example a name it will not take), the phone is dialed again without
 * either: a name or a line header is never worth a ring that does not happen.
 */
async function dialWithName(
  deps: RingDeps,
  body: Record<string, unknown>,
  name: string | null,
  commandId: string,
  headers: Array<{ name: string; value: string }> | null = null,
) {
  if (!name && !headers?.length) return deps.client.dial(body, commandId);
  try {
    return await deps.client.dial({ ...body, ...(name ? { from_display_name: name } : {}), ...(headers?.length ? { custom_headers: headers } : {}) }, commandId);
  } catch (error) {
    if (!(error instanceof TelnyxCommandError) || (error.status !== 400 && error.status !== 422)) throw error;
    deps.log("ring_name_refused", { status: error.status });
    // A command id of its own: Telnyx would treat the same id as the refused request.
    return deps.client.dial(body, `${commandId}-noname`);
  }
}

/** Starts ringing the owner's phones for a new call. Falls through to the assistant if none can be rung. */
export async function startRinging(deps: RingDeps, start: RingStart, steps: HumanDevice[]): Promise<void> {
  const base = {
    c: start.callerControlId,
    k: start.sessionId,
    f: start.from !== null && E164.test(start.from) ? start.from : null,
    t: start.to !== null && E164.test(start.to) ? start.to : null,
    x: start.connectionId,
    ...(start.lineId ? { n: start.lineId } : {}),
  };
  const headers = start.announceLine ? [{ name: LINE_HEADER, value: start.announceLine }, { name: CALL_HEADER, value: start.sessionId }] : null;
  // The name is looked up only when the app is rung, within its small time budget; it never fails the ring.
  const appName =
    steps.includes("app") && deps.config.appSipUri
      ? await ringDisplayName(
          { db: deps.db, log: deps.log },
          { from: base.f, carrierName: start.carrierName ?? null, attestation: start.attestation ?? null, attestationValidated: start.attestationValidated ?? null },
        )
      : null;
  if (!(await ringNext(deps, base, steps, appName, headers))) await deps.toAssistant(start.callerControlId, start.sessionId, start.lineId ?? null);
}

/**
 * Cancels the ringing leg when the caller hangs up. The leg comes from the caller's client_state, or
 * from D1 when that is missing. Never throws.
 */
export async function cancelRinging(deps: RingDeps, callerState: unknown, sessionId: string | null): Promise<void> {
  const wait = decodeWaitState(callerState);
  let leg = wait?.l ?? null;
  if (!leg && sessionId) {
    try {
      const row = await getCall(deps.db, sessionId);
      leg = row?.human_leg_control_id ?? null;
    } catch (error) {
      deps.log("db_error", { op: "ring_cancel_lookup", message: String(error) });
    }
  }
  if (leg) await hangUpLeg(deps, leg, `ring-cancel-${sessionId ?? leg}`, "caller_hung_up");
}

/**
 * Why no further phone may ring, or null when the caller is still waiting. Checks D1 first (another leg
 * is the current one; the owner already took the call; the call is completed or already routed), then
 * asks Telnyx whether the caller's leg is still up. When neither can tell, it assumes the caller is
 * waiting: ringing once more is better than leaving a caller ringing with nobody to answer.
 */
async function whyStop(deps: RingDeps, state: LegState, legControlId: string): Promise<"human" | "over" | null> {
  try {
    const row = await getCall(deps.db, state.k);
    // A late event from an earlier leg changes nothing.
    if (row?.human_leg_control_id && row.human_leg_control_id !== legControlId) return "over";
    if (row?.route === "human") return "human";
    if (row?.status === "completed" || (row?.route !== null && row?.route !== undefined)) return "over";
  } catch (error) {
    deps.log("db_error", { op: "ring_next_check", message: String(error) });
  }
  try {
    return (await deps.client.isAlive(state.c)) ? null : "over";
  } catch (error) {
    deps.log("ring_status_unknown", { message: String(error) });
    return null;
  }
}

async function bridge(deps: RingDeps, legControlId: string, state: LegState): Promise<void> {
  const live: LegState = { ...state, s: "h_live" };
  try {
    await deps.client.command(legControlId, "bridge", { call_control_id: state.c, client_state: encode(live) }, `bridge-${state.k}`);
  } catch (error) {
    // Most likely the caller hung up a moment ago. The leg's call.hangup then decides what comes next.
    deps.log("ring_bridge_failed", { step: state.w, message: String(error) });
    await hangUpLeg(deps, legControlId, `ring-hangup-${state.k}`, "bridge_failed");
    return;
  }
  deps.log("ring_bridged", { step: state.w, sessionId: state.k });
  const patch: CallPatch = { route: "human", answeredBy: state.w };
  await bestEffort(deps, "ring_human", () => upsertCall(deps.db, state.k, patch));
}

async function onLegAnswered(deps: RingDeps, legControlId: string, state: LegState, p: Record<string, unknown>, occurredAt: string | null): Promise<void> {
  const ringSecs = secondsBetween(strOrNull(p.start_time), occurredAt);
  await bestEffort(deps, "ring_secs", () =>
    upsertCall(deps.db, state.k, state.w === "app" ? { appRingSecs: ringSecs } : { cellRingSecs: ringSecs }),
  );
  if (state.s !== "h_ring") return;
  if (state.w === "app") {
    await bridge(deps, legControlId, state);
    return;
  }
  // The cell: only a person pressing 1 gets the call, so a carrier voicemail never can.
  const gate: LegState = { ...state, s: "h_gate" };
  try {
    await deps.client.command(
      legControlId,
      "gather_using_speak",
      {
        payload: cellPrompt(deps.config.ownerName),
        payload_type: "text",
        voice: deps.config.promptVoice || deps.defaultVoice,
        minimum_digits: 1,
        maximum_digits: 1,
        maximum_tries: GATE_TRIES,
        timeout_millis: GATE_TIMEOUT_MS,
        valid_digits: "0123456789*#",
        terminating_digit: "",
        client_state: encode(gate),
      },
      `ring-gate-${state.k}`,
    );
  } catch (error) {
    deps.log("ring_gate_failed", { message: String(error) });
    await hangUpLeg(deps, legControlId, `ring-hangup-${state.k}`, "gate_failed");
  }
}

async function onLegGather(deps: RingDeps, legControlId: string, state: LegState, p: Record<string, unknown>): Promise<void> {
  if (state.s !== "h_gate") return;
  // The leg is already gone; its call.hangup moves the call on.
  if (p.status === "call_hangup") return;
  if (p.status === "valid" && p.digits === "1") {
    await bridge(deps, legControlId, state);
    return;
  }
  deps.log("ring_gate_declined", { status: strOrNull(p.status) });
  await hangUpLeg(deps, legControlId, `ring-hangup-${state.k}`, "not_accepted");
}

async function onLegHangup(deps: RingDeps, legControlId: string, state: LegState, p: Record<string, unknown>, occurredAt: string | null): Promise<void> {
  if (state.s === "h_live") {
    // The owner's side of a bridged call ended. Nothing else happens to the call: make sure the caller's
    // leg is not left connected to nobody.
    await hangUpLeg(deps, state.c, `hangup-${state.k}`, "owner_hung_up");
    return;
  }
  if (state.s === "h_ring") {
    // Never answered: the ring time is the whole leg.
    const ringSecs = secondsBetween(strOrNull(p.start_time), occurredAt);
    await bestEffort(deps, "ring_secs", () =>
      upsertCall(deps.db, state.k, state.w === "app" ? { appRingSecs: ringSecs } : { cellRingSecs: ringSecs }),
    );
  }
  deps.log("ring_not_accepted", { step: state.w, cause: strOrNull(p.hangup_cause), sip: strOrNull(p.sip_hangup_cause) });
  const stop = await whyStop(deps, state, legControlId);
  if (stop === "human") {
    // This leg was bridged even though its client_state did not say so: treat it as the owner hanging up.
    await hangUpLeg(deps, state.c, `hangup-${state.k}`, "owner_hung_up");
    return;
  }
  if (stop === "over") {
    deps.log("ring_stopped", { reason: "caller_gone_or_handled" });
    return;
  }
  const { c, k, f, t, x, n } = state;
  if (await ringNext(deps, { c, k, f, t, x, ...(n ? { n } : {}) }, state.p)) return;
  await deps.toAssistant(c, k, n ?? null);
}

/** Handles any event on one of the owner's legs. Only toAssistant may throw (for a retryable failure). */
export async function handleLegEvent(
  deps: RingDeps,
  event: { type: string; occurredAt: string | null; payload: Record<string, unknown> },
  state: LegState,
): Promise<void> {
  const p = event.payload;
  const legControlId = strOrNull(p.call_control_id);
  if (!legControlId) {
    deps.log("ring_event_without_call_control_id", { type: event.type });
    return;
  }
  switch (event.type) {
    case "call.answered":
      await onLegAnswered(deps, legControlId, state, p, event.occurredAt);
      break;
    case "call.gather.ended":
      await onLegGather(deps, legControlId, state, p);
      break;
    case "call.bridged":
      if (state.s === "h_live") {
        await bestEffort(deps, "ring_human", () => upsertCall(deps.db, state.k, { route: "human", answeredBy: state.w }));
      }
      break;
    case "call.hangup":
      await onLegHangup(deps, legControlId, state, p, event.occurredAt);
      break;
    default:
      // call.initiated (outgoing), call.dtmf.received, speak events: nothing to do.
      break;
  }
}
