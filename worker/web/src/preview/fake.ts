// The preview build's API: answers from a recording of the real Worker (fixtures.json, made by
// scripts/capture.mjs), with every time moved forward so the newest call is always a few minutes old.
// Blocking, unblocking and device tokens work in memory for the visit; nothing leaves the page.

import type { Api } from "../api/client";
import {
  ApiError,
  type BlockedNumber,
  type CallDetail,
  type CallFilter,
  type CallListItem,
  type ContactInfo,
  type Device,
  type LineStatus,
  type Retention,
  type RetentionPeriod,
  type Session,
} from "../api/types";
import audio from "virtual:preview-audio";
import { CONTACTS, SUGGESTIONS, makeBookings, makeGoogle, makeVoicemailList, prepareCalls, withExtras } from "./extras";
import raw from "./fixtures.json";
import { lineSettingsView, NO_OWN, PREVIEW_LINES, withLine, type OwnSettings } from "./lines";

interface Fixtures {
  capturedAt: string;
  session: Session;
  status: LineStatus;
  calls: Record<CallFilter, CallListItem[]>;
  details: Record<string, CallDetail>;
  blocked: BlockedNumber[];
  devices: Device[];
}

const data = raw as unknown as Fixtures;
const shift = Date.now() - Date.parse(data.capturedAt);

function move<T>(value: T): T {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)) {
    return new Date(Date.parse(value) + shift).toISOString() as T;
  }
  if (Array.isArray(value)) return value.map(move) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, move(v)])) as T;
  return value;
}

/**
 * States the screenshot runner asks for before the page loads (`window.__HUB_START.demo`; the preview's
 * address carries only a view name): `loading` holds the list in its loading state, `empty` shows empty
 * lists, `signedout` an ended session, `error` a failing server, `nocalling` calling not set up,
 * `nogoogle` Google not connected.
 */
const demo = (window as unknown as { __HUB_START?: { demo?: string } }).__HUB_START?.demo ?? null;

const recorded = { calls: move(data.calls), details: move(data.details) };
const bookings = demo === "nogoogle" ? [] : makeBookings(Date.now());
prepareCalls(recorded.calls, recorded.details, makeBookings(Date.now()));

/** A new server's retention: nothing chosen, everything kept. */
const UNCHOSEN: Pick<Retention, "recordings" | "transcripts" | "chosen" | "updatedAt"> = { recordings: "forever", transcripts: "forever", chosen: false, updatedAt: null };

const state = {
  calls: recorded.calls,
  details: recorded.details,
  blocked: move(data.blocked),
  devices: move(data.devices),
  status: { ...move(data.status), google: makeGoogle(Date.now(), demo !== "nogoogle") },
  bookings,
  contacts: demo === "nogoogle" ? {} : { ...CONTACTS },
  seen: new Set<string>(),
  voicemailList: makeVoicemailList(Date.now()),
  retention: UNCHOSEN,
  lineSettings: {} as Record<string, OwnSettings>,
};

// The recording is from before lines: its spending is split between the two preview lines, two thirds and a third.
if (state.status.spend && demo !== "oneline") {
  const part = (v: { calls: number; minutes: number; cents: number }, share: number) => ({
    calls: Math.round(v.calls * share),
    minutes: Math.round(v.minutes * share),
    cents: Math.round(v.cents * share),
  });
  const { today, month } = state.status.spend;
  state.status.spend.byLine = PREVIEW_LINES.map((l, i) => {
    const share = i === 0 ? 2 / 3 : 1 / 3;
    return { line: { id: l.id, name: l.name }, today: part(today, share), month: part(month, share) };
  });
}

function lineSettingsOf(id: string) {
  const view = lineSettingsView(id, state.lineSettings[id] ?? NO_OWN, state.status.ringing.mode === "off");
  return view ? wait(view) : Promise.reject(new ApiError(404, "not_found", "There is nothing here."));
}

const extras = <T extends CallListItem | CallDetail>(call: T): T => withLine(withExtras(call, state));

/** The simulated network delay: about what the real Worker takes from a phone. */
const wait = <T>(value: T, ms = 260): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(structuredClone(value)), ms));

/** The preview's device tokens are made up and say so in the token itself. */
export const FAKE_TOKEN_PREFIX = "chd_PREVIEW_FAKE_";

export const fakeApi: Api = {
  session: () => (demo === "signedout" ? Promise.reject(new ApiError(401, "signed_out", "Your sign-in has ended.")) : wait(data.session, 120)),
  status: () => wait(state.status),
  calls: (filter, _cursor, line) =>
    demo === "loading"
      ? new Promise(() => undefined)
      : demo === "error"
        ? Promise.reject(new ApiError(503, "unavailable", "The server could not be reached."))
        : wait({ calls: demo === "empty" ? [] : state.calls[filter].map(extras).filter((c) => !line || c.line?.id === line), nextCursor: null }),
  lines: () => wait(demo === "oneline" ? PREVIEW_LINES.slice(0, 1) : PREVIEW_LINES),
  lineSettings: (id) => lineSettingsOf(id),
  saveLineTakeAll: (id, takeAll, schedules) => {
    state.lineSettings[id] = { ...(state.lineSettings[id] ?? NO_OWN), takeAll, schedules };
    return lineSettingsOf(id);
  },
  saveLineMeetings: (id, meetings) => {
    state.lineSettings[id] = { ...(state.lineSettings[id] ?? NO_OWN), meetings };
    return lineSettingsOf(id);
  },
  call: (id) => {
    const call = state.details[id];
    if (!call) return Promise.reject(new ApiError(404, "not_found", "There is nothing here."));
    return wait(extras({ ...call, blocked: state.blocked.some((b) => b.number === call.from) }));
  },
  audioUrl: (id) => audio[id] ?? "",
  blocked: () => wait(state.blocked),
  block: (number, note) => {
    // Blocking takes a number off the voicemail list, as the Worker does.
    state.voicemailList = state.voicemailList.filter((v) => v.number !== number);
    const existing = state.blocked.find((b) => b.number === number);
    if (existing) return wait(existing);
    const calls = state.calls.all.filter((c) => c.from === number);
    const entry: BlockedNumber = { number, note: note?.trim() || null, createdAt: new Date().toISOString(), lastCallAt: calls[0]?.startedAt ?? null, calls: calls.length };
    state.blocked = [entry, ...state.blocked];
    return wait(entry);
  },
  unblock: (number) => {
    state.blocked = state.blocked.filter((b) => b.number !== number);
    return wait(undefined);
  },
  devices: () => wait(state.devices),
  createDevice: (name) => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const token = `${FAKE_TOKEN_PREFIX}${btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
    const device: Device = { id: `preview${state.devices.length}`, name, prefix: token.slice(0, 10), createdAt: new Date().toISOString(), lastUsedAt: null, current: false };
    state.devices = [device, ...state.devices];
    return wait({ device, token });
  },
  revokeDevice: (id) => {
    state.devices = state.devices.filter((d) => d.id !== id);
    return wait(undefined);
  },
  // The preview has no real build; this one is made up and its download button says so.
  latestBuild: () =>
    demo === "empty"
      ? wait(null)
      : wait({
          versionCode: 3,
          versionName: "0.1.2",
          sizeBytes: 98_353_896,
          sha256: "0".repeat(64),
          notes: "Rings faster when the app is closed.",
          publishedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        }),
  appDownloadUrl: () => "#hub-settings-app",
  callingToken: () => Promise.reject(new ApiError(503, "calling_not_configured", "The preview does not place real calls.")),
  bookings: () =>
    wait(
      state.bookings
        .filter((b) => b.status === "pending" || (b.status === "confirmed" && Date.parse(b.startsAt ?? "") > Date.now()))
        .sort((a, b) => Date.parse(a.startsAt ?? "") - Date.parse(b.startsAt ?? "")),
    ),
  decideBooking: (id, decision) => {
    const booking = state.bookings.find((b) => b.id === id);
    if (!booking) return Promise.reject(new ApiError(404, "not_found", "This proposal does not exist. Nothing was changed."));
    if (booking.status !== "pending") return wait(booking);
    // As the Worker: a hold with no email address cannot be confirmed, because there is no one to invite.
    if (decision === "confirm" && !booking.hasGuestEmail) {
      return Promise.reject(new ApiError(409, "cannot_confirm", "This hold has no email address, so no invitation can be sent. Nothing was changed."));
    }
    booking.status = decision === "confirm" ? "confirmed" : "declined";
    return wait(booking);
  },
  saveContact: (callId) => {
    const call = state.details[callId];
    const suggestion = SUGGESTIONS[callId];
    if (!call?.from || !suggestion) return Promise.reject(new ApiError(404, "not_found", "There is nothing to save for this call."));
    const contact: ContactInfo = { name: suggestion.name, organization: suggestion.organization, personal: false };
    state.contacts = { ...state.contacts, [call.from]: contact };
    return wait(contact);
  },
  markSeen: (callId) => {
    state.seen.add(callId);
    return wait(undefined, 60);
  },
  voicemailList: () => wait(state.voicemailList),
  addToVoicemailList: (number, note) => {
    // As the Worker does: on the voicemail list means off the block list.
    state.blocked = state.blocked.filter((b) => b.number !== number);
    if (!state.voicemailList.some((v) => v.number === number)) {
      const calls = state.calls.all.filter((c) => c.from === number);
      state.voicemailList = [{ number, note: note?.trim() || null, createdAt: new Date().toISOString(), lastCallAt: calls[0]?.startedAt ?? null, calls: calls.length }, ...state.voicemailList];
    }
    return wait(undefined);
  },
  removeFromVoicemailList: (number) => {
    state.voicemailList = state.voicemailList.filter((v) => v.number !== number);
    return wait(undefined);
  },
  // Retention in memory for the visit: it starts unchosen, as on a new server, and deletes nothing.
  retention: () => wait(retentionView()),
  saveRetention: (recordings, transcripts) => {
    state.retention = { recordings, transcripts, chosen: true, updatedAt: new Date().toISOString() };
    return wait(retentionView());
  },
  retentionPreview: (recordings, transcripts) => {
    const old = (period: RetentionPeriod) => {
      const days = PERIOD_DAYS[period];
      return days === null ? [] : state.calls.all.filter((c) => Date.parse(c.startedAt) < Date.now() - days * 86_400_000);
    };
    const audio = old(recordings).filter((c) => c.audio !== "none");
    return wait({
      recordings: { period: recordings, cutoff: null, count: audio.length, bytes: audio.length * 400_000 },
      transcripts: { period: transcripts, cutoff: null, count: old(transcripts).length },
    });
  },
  storage: () => {
    const all = state.calls.all;
    const audio = all.filter((c) => c.audio !== "none");
    const oldest = all.reduce<string | null>((o, c) => (o === null || c.startedAt < o ? c.startedAt : o), null);
    return wait({
      database: { bytes: 540_000, backupLimitBytes: 20 * 1024 * 1024, percentOfBackupLimit: 2.6, attention: false },
      calls: { count: all.length, oldest },
      recordings: { count: audio.length, bytes: audio.length * 400_000, oldest },
      transcripts: { count: all.length, oldest },
      measuredAt: new Date().toISOString(),
    });
  },
};

/** Roughly how many days each period keeps, for the preview's made-up counts only. */
const PERIOD_DAYS: Record<RetentionPeriod, number | null> = { "30d": 30, "90d": 90, "6m": 182, "1y": 365, "2y": 730, forever: null };

function retentionView(): Retention {
  return {
    ...state.retention,
    recommended: { recordings: "90d", transcripts: "1y" },
    choices: [
      { id: "30d", label: "30 days" },
      { id: "90d", label: "90 days" },
      { id: "6m", label: "6 months" },
      { id: "1y", label: "1 year" },
      { id: "2y", label: "2 years" },
      { id: "forever", label: "Keep forever" },
    ],
    logDays: 30,
  };
}
