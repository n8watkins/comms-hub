// The only place the Worker talks to Google: OAuth token exchange and refresh, and one small
// authenticated JSON request helper with a timeout. Tests inject a fake fetch.
//
// Access tokens are fetched from the refresh token when needed and kept in memory only (never in D1,
// KV or logs). Secrets and tokens never appear in error messages.

export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const DEFAULT_TIMEOUT_MS = 8000;
/** A token with less than this left is refreshed. */
const EXPIRY_MARGIN_MS = 60_000;

export class GoogleError extends Error {
  constructor(
    message: string,
    /** HTTP status, or null when no answer came (network, timeout). */
    readonly status: number | null,
    /** Google's error reason, e.g. "invalid_grant", when it gave one. */
    readonly reason: string | null = null,
  ) {
    super(message);
    this.name = "GoogleError";
  }

  /** The refresh token was revoked or expired: the owner must connect Google again. */
  get needsReconnect(): boolean {
    return this.reason === "invalid_grant";
  }
}

export interface GoogleClient {
  /** JSON request to a Google API URL with a bearer token. Throws GoogleError on any non-2xx. */
  json<T>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<T | null>;
}

export interface TokenCache {
  token: string;
  expiresAt: number;
}

export interface GoogleClientOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  /** Memory cache shared by clients built from the same secrets. */
  cache?: { current: TokenCache | null };
}

// Per isolate and in memory only. Keyed by the refresh token so a changed secret never reuses a token.
const sharedCaches = new Map<string, { current: TokenCache | null }>();

function sharedCache(refreshToken: string): { current: TokenCache | null } {
  let cache = sharedCaches.get(refreshToken);
  if (!cache) {
    cache = { current: null };
    sharedCaches.set(refreshToken, cache);
  }
  return cache;
}

async function readError(response: Response): Promise<{ message: string; reason: string | null }> {
  let reason: string | null = null;
  let message = `HTTP ${response.status}`;
  try {
    const data = await response.json<{ error?: unknown; error_description?: unknown }>();
    const err = data.error;
    if (typeof err === "string") reason = err;
    else if (err && typeof err === "object") {
      const e = err as { message?: unknown; status?: unknown; errors?: Array<{ reason?: unknown }> };
      if (typeof e.status === "string") reason = e.status;
      const first = e.errors?.[0]?.reason;
      if (typeof first === "string") reason = first;
      if (typeof e.message === "string") message = `${message}: ${e.message.slice(0, 200)}`;
    }
    if (typeof data.error_description === "string") message = `${message}: ${data.error_description.slice(0, 200)}`;
  } catch {
    // The body was not JSON; the status is enough.
  }
  return { message, reason };
}

export function createGoogleClient(options: GoogleClientOptions): GoogleClient {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const cache = options.cache ?? sharedCache(options.refreshToken);

  async function send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new GoogleError(timedOut ? "Google did not answer in time" : "could not reach Google", null);
    }
  }

  async function accessToken(): Promise<string> {
    const cached = cache.current;
    if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > now()) return cached.token;
    const response = await send(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        refresh_token: options.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!response.ok) {
      const { message, reason } = await readError(response);
      throw new GoogleError(`token refresh failed (${message})`, response.status, reason);
    }
    const data = await response.json<{ access_token?: unknown; expires_in?: unknown }>();
    if (typeof data.access_token !== "string" || data.access_token === "") throw new GoogleError("token refresh returned no access token", response.status);
    const seconds = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
    cache.current = { token: data.access_token, expiresAt: now() + seconds * 1000 };
    return data.access_token;
  }

  return {
    async json<T>(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<T | null> {
      const token = await accessToken();
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
      if (body !== undefined) headers["content-type"] = "application/json";
      const response = await send(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      if (response.status === 401) cache.current = null; // the token was refused; fetch a new one next time
      if (!response.ok) {
        const { message, reason } = await readError(response);
        throw new GoogleError(`${method} ${new URL(url).pathname} failed (${message})`, response.status, reason);
      }
      if (response.status === 204) return null;
      const text = await response.text();
      return text === "" ? null : (JSON.parse(text) as T);
    },
  };
}

export interface CodeExchangeResult {
  refreshToken: string | null;
  scope: string;
}

/** Exchanges an authorization code for tokens (the one-time consent flow). */
export async function exchangeCode(
  options: { clientId: string; clientSecret: string; code: string; redirectUri: string; verifier: string; fetch?: typeof fetch; timeoutMs?: number },
): Promise<CodeExchangeResult> {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let response: Response;
  try {
    response = await doFetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: options.clientId,
        client_secret: options.clientSecret,
        code: options.code,
        redirect_uri: options.redirectUri,
        grant_type: "authorization_code",
        code_verifier: options.verifier,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch {
    throw new GoogleError("could not reach Google", null);
  }
  if (!response.ok) {
    const { message, reason } = await readError(response);
    throw new GoogleError(`code exchange failed (${message})`, response.status, reason);
  }
  const data = await response.json<{ refresh_token?: unknown; scope?: unknown }>();
  return {
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token !== "" ? data.refresh_token : null,
    scope: typeof data.scope === "string" ? data.scope : "",
  };
}
