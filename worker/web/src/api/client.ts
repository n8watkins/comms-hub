// How the app talks to the owner API. The real client calls /api on the same origin; the preview build
// swaps in an in-memory copy of a recorded dataset (fake.ts) with the same interface.

import {
  ApiError,
  type AppBuild,
  type BlockedNumber,
  type Booking,
  type CallDetail,
  type ContactInfo,
  type CallFilter,
  type CallPage,
  type CallingToken,
  type Device,
  type LineSettings,
  type LineStatus,
  type LineSummary,
  type MeetingView,
  type Retention,
  type RetentionPeriod,
  type RetentionPreview,
  type Session,
  type StorageUse,
} from "./types";

export interface Api {
  session(): Promise<Session>;
  status(): Promise<LineStatus>;
  /** `line` narrows the list to one line's calls (a line id); null or missing is every line. */
  calls(filter: CallFilter, cursor?: string | null, line?: string | null): Promise<CallPage>;
  /** The account's lines, default first; null on a Worker without lines. */
  lines(): Promise<LineSummary[] | null>;
  /** One line's own settings and what applies to it. */
  lineSettings(id: string): Promise<LineSettings>;
  /** The line's own "receptionist takes every call" (null: same as all lines); its schedules are kept as they are. */
  saveLineTakeAll(id: string, takeAll: boolean | null, schedules: LineSettings["ringing"]["schedules"]): Promise<LineSettings>;
  /** The line's own meeting settings, or null for "Same as all lines". */
  saveLineMeetings(id: string, meetings: Partial<MeetingView> | null): Promise<LineSettings>;
  call(id: string): Promise<CallDetail>;
  /** The URL an <audio> element plays for a call. */
  audioUrl(id: string): string;
  blocked(): Promise<BlockedNumber[]>;
  block(number: string, note?: string): Promise<BlockedNumber | null>;
  unblock(number: string): Promise<void>;
  devices(): Promise<Device[]>;
  createDevice(name: string): Promise<{ device: Device; token: string }>;
  revokeDevice(id: string): Promise<void>;
  callingToken(): Promise<CallingToken>;
  /** The newest Android app build, or null when none is published (or this server has no such route). */
  latestBuild(): Promise<AppBuild | null>;
  /** The address that downloads a build's APK; the browser's own sign-in covers it. */
  appDownloadUrl(versionCode: number): string;
  // -- Planned endpoints. Until the Worker has them, reads answer `null` ("not available on this
  //    server") and the app hides what depends on them; writes fail with a plain sentence.
  /** Meetings: holds still waiting for the owner's decision and confirmed meetings still to come, soonest first. */
  bookings(): Promise<Booking[] | null>;
  decideBooking(id: string, decision: "confirm" | "decline"): Promise<Booking>;
  /** Saves the caller of a call to Google Contacts from that call's suggestion. */
  saveContact(callId: string): Promise<ContactInfo>;
  /** Marks a call as seen, so it stops counting as new. */
  markSeen(callId: string): Promise<void>;
  /**
   * The voicemail list: numbers that skip the assistant and go straight to voicemail (voicemail_numbers,
   * migration 0008). Adding a number takes it off the block list, as the Worker's own links do.
   */
  voicemailList(): Promise<BlockedNumber[] | null>;
  addToVoicemailList(number: string, note?: string): Promise<void>;
  removeFromVoicemailList(number: string): Promise<void>;
  /** How long recordings and transcripts are kept; null on a server without retention. */
  retention(): Promise<Retention | null>;
  saveRetention(recordings: RetentionPeriod, transcripts: RetentionPeriod): Promise<Retention>;
  /** What a choice would delete; nothing is changed. */
  retentionPreview(recordings: RetentionPeriod, transcripts: RetentionPeriod): Promise<RetentionPreview>;
  /** What the server holds; null on a server without the storage view. */
  storage(): Promise<StorageUse | null>;
}

const NOT_YET = "This server does not support that yet. Nothing was changed.";

/**
 * True when the Worker does not have the route at all: its generic 404 or 405. A route that exists
 * answers a missing thing with its own code (such as "no_booking"), which is shown as the Worker words it.
 */
function routeMissing(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 404 || error.status === 405) && ["not_found", "method_not_allowed", "http_error"].includes(error.code);
}

/** A read of a planned endpoint: a missing route means the Worker does not have it yet. */
async function planned<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (routeMissing(error)) return null;
    throw error;
  }
}

/** A write to a planned endpoint: a missing route becomes a sentence the owner can act on. */
async function plannedWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (routeMissing(error)) throw new ApiError(error.status, "not_supported", NOT_YET);
    throw error;
  }
}

const TIMEOUT_MS = 15_000;

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      // Cloudflare Access answers an expired session with a redirect to its sign-in page. Following it
      // from a script fails, so it is caught here and shown as "signed out" instead.
      redirect: "manual",
      credentials: "same-origin",
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
      signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") throw new ApiError(0, "timeout", "The server took too long to answer.");
    throw new ApiError(0, "network", "The server could not be reached.");
  }
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new ApiError(401, "signed_out", "Your sign-in has ended.");
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    // Not JSON: an Access page or a proxy error. Handled below by status.
  }
  if (!response.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(response.status, err?.code ?? "http_error", err?.message ?? `The server answered ${response.status}.`);
  }
  if (body === null) throw new ApiError(response.status, "bad_response", "The server sent an unexpected answer.");
  return body as T;
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });

/**
 * The screens read `from` as the other person on the call (title, Call back, Block, search). On a call the
 * owner placed, the Worker sends the business number as `from` and the number called as `to`, so the two are
 * swapped here, in one place, before any screen sees the call.
 */
export function otherPartyAsFrom<T extends { kind: string; from: string | null; to?: string | null }>(call: T): T {
  return call.kind === "outgoing" ? { ...call, from: call.to ?? null, to: call.from } : call;
}

export const httpApi: Api = {
  session: () => request<Session>("/api/session"),
  status: async () => (await request<{ status: LineStatus }>("/api/status")).status,
  calls: async (filter, cursor, line) => {
    const q = new URLSearchParams({ filter });
    if (cursor) q.set("cursor", cursor);
    if (line) q.set("line", line);
    const page = await request<CallPage>(`/api/calls?${q.toString()}`);
    return Array.isArray(page.calls) ? { ...page, calls: page.calls.map(otherPartyAsFrom) } : page;
  },
  call: async (id) => otherPartyAsFrom((await request<{ call: CallDetail }>(`/api/calls/${encodeURIComponent(id)}`)).call),
  audioUrl: (id) => `/api/calls/${encodeURIComponent(id)}/audio`,
  blocked: async () => (await request<{ blocked: BlockedNumber[] }>("/api/blocked")).blocked,
  block: async (number, note) => (await request<{ blocked: BlockedNumber | null }>("/api/blocked", { method: "POST", ...json({ number, note }) })).blocked,
  unblock: async (number) => {
    try {
      await request<void>(`/api/blocked/${encodeURIComponent(number)}`, { method: "DELETE" });
    } catch (error) {
      // Already unblocked elsewhere (another device): the result is the same.
      if (error instanceof ApiError && error.status === 404) return;
      throw error;
    }
  },
  devices: async () => (await request<{ devices: Device[] }>("/api/devices")).devices,
  createDevice: (name) => request<{ device: Device; token: string }>("/api/devices", { method: "POST", ...json({ name }) }),
  revokeDevice: async (id) => {
    await request<void>(`/api/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
  },
  callingToken: () => request<CallingToken>("/api/calling/token", { method: "POST" }),
  latestBuild: () => planned(() => request<AppBuild>("/api/app/latest")),
  appDownloadUrl: (versionCode) => `/api/app/download/${versionCode}`,
  bookings: () => planned(async () => (await request<{ bookings: Booking[] }>("/api/bookings?upcoming=1")).bookings),
  decideBooking: (id, decision) =>
    plannedWrite(async () => (await request<{ booking: Booking }>(`/api/bookings/${encodeURIComponent(id)}/${decision}`, { method: "POST" })).booking),
  saveContact: (callId) =>
    plannedWrite(async () => (await request<{ contact: ContactInfo }>(`/api/calls/${encodeURIComponent(callId)}/contact`, { method: "POST" })).contact),
  markSeen: async (callId) => {
    // An older Worker has no unread state; there is nothing to mark.
    await planned(() => request<void>(`/api/calls/${encodeURIComponent(callId)}/seen`, { method: "POST" }));
  },
  voicemailList: () => planned(async () => (await request<{ numbers: BlockedNumber[] }>("/api/voicemail-list")).numbers),
  addToVoicemailList: (number, note) =>
    plannedWrite(async () => {
      await request<unknown>("/api/voicemail-list", { method: "POST", ...json({ number, note }) });
    }),
  removeFromVoicemailList: (number) => plannedWrite(() => request<void>(`/api/voicemail-list/${encodeURIComponent(number)}`, { method: "DELETE" })),
  retention: () => planned(async () => (await request<{ retention: Retention }>("/api/settings/retention")).retention),
  saveRetention: (recordings, transcripts) =>
    plannedWrite(async () => (await request<{ retention: Retention }>("/api/settings/retention", { method: "PUT", ...json({ recordings, transcripts }) })).retention),
  retentionPreview: (recordings, transcripts) =>
    plannedWrite(async () => {
      const q = new URLSearchParams({ recordings, transcripts });
      return (await request<{ preview: RetentionPreview }>(`/api/settings/retention/preview?${q.toString()}`)).preview;
    }),
  storage: () => planned(async () => (await request<{ storage: StorageUse }>("/api/storage")).storage),
  lines: () => planned(async () => (await request<{ lines: LineSummary[] }>("/api/lines")).lines),
  lineSettings: (id) => request<LineSettings>(`/api/lines/${encodeURIComponent(id)}/settings`),
  saveLineTakeAll: (id, takeAll, schedules) =>
    plannedWrite(() => request<LineSettings>(`/api/lines/${encodeURIComponent(id)}/settings/ringing`, { method: "PUT", ...json({ takeAll, schedules }) })),
  saveLineMeetings: (id, meetings) =>
    plannedWrite(() => request<LineSettings>(`/api/lines/${encodeURIComponent(id)}/settings/meetings`, { method: "PUT", ...json({ meetings }) })),
};
