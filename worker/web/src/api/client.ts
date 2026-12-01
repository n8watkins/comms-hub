// How the app talks to the owner API. The real client calls /api on the same origin; the preview build
// swaps in an in-memory copy of a recorded dataset (fake.ts) with the same interface.

import {
  ApiError,
  type BlockedNumber,
  type CallDetail,
  type CallFilter,
  type CallPage,
  type CallingToken,
  type Device,
  type LineStatus,
  type Session,
} from "./types";

export interface Api {
  session(): Promise<Session>;
  status(): Promise<LineStatus>;
  calls(filter: CallFilter, cursor?: string | null): Promise<CallPage>;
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

export const httpApi: Api = {
  session: () => request<Session>("/api/session"),
  status: async () => (await request<{ status: LineStatus }>("/api/status")).status,
  calls: (filter, cursor) => {
    const q = new URLSearchParams({ filter });
    if (cursor) q.set("cursor", cursor);
    return request<CallPage>(`/api/calls?${q.toString()}`);
  },
  call: async (id) => (await request<{ call: CallDetail }>(`/api/calls/${encodeURIComponent(id)}`)).call,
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
};
