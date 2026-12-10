// POST /api/calling/token: a short-lived Telnyx WebRTC login token for the browser (or the Android app).
//
// Telnyx (Voice API docs, "JWT authentication"): `POST /v2/telephony_credentials/{id}/token` with the API
// key as a bearer token; "The response body is the token as plain text", and an API-minted token "is
// valid for 24 hours". The client passes it to the SDK as `login_token`. The credential's SIP password
// never leaves Telnyx and the Worker, so a browser never holds it.
//
// The credential id is the optional secret WEBRTC_CREDENTIAL_ID. Without it the route answers 503 with
// the code `calling_not_configured`, and the app shows calling as "not set up yet".
//
// This is the only Telnyx call of the owner API. It lives here, not in telnyx.ts, so this lane does not
// touch the call-flow client that other work is changing; it uses the same timeout and error rules.

import { latestOutgoing } from "../outbound";
import { apiError, json } from "./http";

const API_BASE = "https://api.telnyx.com/v2";
const TIMEOUT_MS = 5000;
/** Telnyx documents 24 hours for an API-minted token; used when the token's own `exp` cannot be read. */
export const TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;
const CREDENTIAL_ID = /^[A-Za-z0-9-]{1,64}$/;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export interface CallingEnv {
  TELNYX_API_KEY?: string;
  WEBRTC_CREDENTIAL_ID?: string;
}

/** The token's own expiry, read without trusting it (it is only shown to the client as a refresh hint). */
export function tokenExpiry(token: string, now: Date): string {
  try {
    const part = token.split(".")[1] ?? "";
    const payload = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
    if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) return new Date(payload.exp * 1000).toISOString();
  } catch {
    // Not readable: fall back to the documented lifetime.
  }
  return new Date(now.getTime() + TOKEN_LIFETIME_MS).toISOString();
}

const E164 = /^\+[1-9]\d{6,14}$/;
/** How far back the app may ask: a call is looked up seconds after it ended. */
const OUTGOING_LOOKBACK_MS = 6 * 60 * 60 * 1000;

/**
 * GET /api/calling/outgoing?to=<E.164>&since=<ISO time>: how the newest outgoing call to that number,
 * stored at or after `since`, ended (outbound.ts, `Outcome`). The app asks right after a call that did not
 * connect, to say why in plain words. `{ call: null }` when the Worker has no such call (yet).
 */
export async function handleOutgoingResult(url: URL, db: D1Database, now: Date = new Date()): Promise<Response> {
  const to = url.searchParams.get("to") ?? "";
  const since = url.searchParams.get("since") ?? "";
  const sinceMs = Date.parse(since);
  if (!E164.test(to)) return apiError(400, "bad_number", "The number must be in E.164 form, like +12025550123.");
  if (Number.isNaN(sinceMs) || !/^\d{4}-\d{2}-\d{2}T/.test(since)) return apiError(400, "bad_since", "The since time must be an ISO 8601 time.");
  const floor = new Date(Math.max(sinceMs, now.getTime() - OUTGOING_LOOKBACK_MS)).toISOString();
  return json(200, { call: await latestOutgoing(db, to, floor) });
}

export async function handleCallingToken(
  env: CallingEnv,
  deps: { fetch: typeof fetch; log: (event: string, data?: Record<string, unknown>) => void },
  now: Date = new Date(),
): Promise<Response> {
  const credentialId = (env.WEBRTC_CREDENTIAL_ID ?? "").trim();
  const apiKey = (env.TELNYX_API_KEY ?? "").trim();
  if (credentialId === "" || apiKey === "") {
    return apiError(503, "calling_not_configured", "Calling from the browser is not set up yet.");
  }
  if (!CREDENTIAL_ID.test(credentialId)) {
    deps.log("calling_token_bad_credential_id");
    return apiError(503, "calling_not_configured", "Calling from the browser is not set up correctly.");
  }
  let response: Response;
  try {
    response = await deps.fetch(`${API_BASE}/telephony_credentials/${encodeURIComponent(credentialId)}/token`, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, accept: "text/plain" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    deps.log("calling_token_error", { message: String(error) });
    return apiError(502, "calling_unavailable", "Telnyx could not be reached. Try again in a minute.");
  }
  if (!response.ok) {
    deps.log("calling_token_error", { status: response.status });
    await response.body?.cancel();
    return apiError(502, "calling_unavailable", "Telnyx did not issue a calling token. Try again in a minute.");
  }
  const token = (await response.text()).trim();
  if (token.length > 8192 || !JWT.test(token)) {
    deps.log("calling_token_error", { message: "unexpected token shape" });
    return apiError(502, "calling_unavailable", "Telnyx sent an unexpected answer.");
  }
  return json(200, { token, expiresAt: tokenExpiry(token, now) });
}
