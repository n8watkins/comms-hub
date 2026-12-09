// POST /api/auth/google: the Android app's sign-in. The one owner API route that runs before
// authentication, because it is how the app gets its session.
//
// The app sends `{idToken, deviceName}`: a Google ID token from Credential Manager, and the phone's model
// name. When google-signin.ts accepts the token, the Worker creates an app session, which is a device token
// (devices.ts): 32 random bytes, stored only as a hash, revocable from the Hub's Devices list or by the app
// itself on sign-out (DELETE /api/devices/<its id>). The app keeps the token in its Keystore-encrypted
// storage and sends it as `Authorization: Bearer ...`; with it, it asks POST /api/calling/token for a
// short-lived Telnyx login token whenever it needs to register, so the phone never holds a SIP password.
//
// The route is native only (GET hands out a one-time nonce, POST exchanges the Google token; see google-signin.ts):
//   - it never reads or sets a cookie, and refuses a request that carries one, an Origin header (every
//     browser sends Origin on a cross-site or same-site POST) or an Access token, so a browser session can
//     neither use it nor be confused with it;
//   - it is rate limited per client address with the AUTH_LIMITER binding (wrangler.jsonc), because it is
//     the only route a stranger can reach with a body; Google's signature check would refuse them anyway,
//     the limit keeps them from spending the Worker's time and the device-token slots.

import { assistantName } from "../assistant";
import { ACCESS_HEADER } from "../access";
import { consumeNonce, issueNonce, readGoogleConfig, verifyGoogleIdToken, type GoogleSettings } from "../google-signin";
import { cleanDeviceName, createDevice } from "./devices";
import { apiError, json, methodNotAllowed, readJsonObject } from "./http";
import { callingConfigured, type StatusEnv } from "./status";
import type { JWTVerifyGetKey } from "jose";

export const NATIVE_SIGN_IN_PATH = "/api/auth/google";
const DEFAULT_DEVICE_NAME = "Android phone";
const E164 = /^\+[1-9]\d{6,14}$/;

export interface NativeEnv extends GoogleSettings {
  DB: D1Database;
  AUTH_LIMITER?: RateLimit;
  ASSISTANT_NAME?: string;
  /** The professional number in E.164, shown on the app's outgoing calls. Optional secret. */
  BUSINESS_NUMBER?: string;
}

/** The business number from configuration, or null when it is unset or not E.164. */
export function businessNumber(env: Pick<NativeEnv, "BUSINESS_NUMBER">): string | null {
  const value = (env.BUSINESS_NUMBER ?? "").trim();
  return E164.test(value) ? value : null;
}

/**
 * GET /api/auth/google: a one-time nonce for the next sign-in. The app passes it to Google (Credential
 * Manager's setNonce); the token that comes back carries it, and POST accepts the token once. Same native-only
 * and rate limit rules as the POST. It lives on the same path so the router needs no change.
 */
async function handleNonce(env: NativeEnv, deps: { log: (event: string, data?: Record<string, unknown>) => void }): Promise<Response> {
  const issued = await issueNonce(env.DB);
  if (!issued.ok) {
    deps.log("native_nonce_busy");
    return apiError(503, "unavailable", "Too many sign-ins are waiting. Try again in a minute.", { "retry-after": "60" });
  }
  return json(200, { nonce: issued.nonce, expiresAt: issued.expiresAt });
}

export async function handleNativeSignIn(
  request: Request,
  env: NativeEnv & Pick<StatusEnv, "WEBRTC_CREDENTIAL_ID" | "TELNYX_API_KEY">,
  deps: { googleKeys?: JWTVerifyGetKey; log: (event: string, data?: Record<string, unknown>) => void },
): Promise<Response> {
  if (request.method !== "POST" && request.method !== "GET") return methodNotAllowed("GET, POST");
  if (request.headers.has("origin") || request.headers.has("cookie") || request.headers.has(ACCESS_HEADER)) {
    return apiError(403, "native_only", "Sign in from the Comms Hub app. The Hub in a browser signs in through Cloudflare Access.");
  }

  // Before anything else is read, so a flood costs one counter lookup per request.
  if (!env.AUTH_LIMITER) {
    deps.log("native_sign_in_no_limiter");
    return apiError(503, "sign_in_not_configured", "Sign-in from the app is not set up on the server yet.");
  }
  const client = request.headers.get("cf-connecting-ip") ?? "unknown";
  const { success } = await env.AUTH_LIMITER.limit({ key: `google-sign-in:${client}` });
  if (!success) {
    deps.log("native_sign_in_rate_limited");
    return apiError(429, "rate_limited", "Too many sign-in attempts. Wait a minute and try again.", { "retry-after": "60" });
  }

  const config = readGoogleConfig(env, deps.googleKeys);
  if (!config) {
    deps.log("native_sign_in_not_configured");
    return apiError(503, "sign_in_not_configured", "Sign-in from the app is not set up on the server yet.");
  }
  if (request.method === "GET") return handleNonce(env, deps);
  const body = await readJsonObject(request);
  const idToken = typeof body?.idToken === "string" ? body.idToken.trim() : "";
  if (!body || idToken === "") return apiError(400, "bad_body", "Send a JSON object with the Google ID token.");

  const result = await verifyGoogleIdToken(idToken, config);
  if (!result.ok) {
    deps.log("native_sign_in_denied", { reason: result.reason });
    switch (result.reason) {
      case "keys_unavailable":
        return apiError(503, "unavailable", "The server could not check the sign-in with Google. Try again in a minute.");
      case "expired":
        return apiError(401, "google_token_expired", "The Google sign-in expired before it reached the server. Sign in again.");
      case "wrong_user":
      case "unverified_email":
        return apiError(403, "not_allowed", "This Google account may not use Comms Hub.");
      case "nonce_missing":
        return apiError(401, "google_nonce_invalid", "The sign-in did not carry the one-time code. Update the app and try again.");
      default:
        return apiError(401, "google_token_invalid", "The server could not confirm this Google sign-in.");
    }
  }

  // Last, after every other check, so a token that fails for any other reason does not use a nonce up.
  const nonce = await consumeNonce(env.DB, result.nonce);
  if (nonce !== "ok") {
    deps.log("native_sign_in_denied", { reason: `nonce_${nonce}` });
    return nonce === "expired"
      ? apiError(401, "google_nonce_expired", "The sign-in took too long. Try again.")
      : apiError(401, "google_nonce_invalid", "This sign-in was already used or is not valid. Try again.");
  }

  const created = await createDevice(env.DB, cleanDeviceName(body.deviceName) || DEFAULT_DEVICE_NAME);
  if (!created.ok) return apiError(409, "too_many_devices", "There are already 20 signed-in devices. Remove one in the Hub, then try again.");
  deps.log("native_sign_in", { device: created.device.id });
  return json(201, {
    session: { token: created.token, device: { id: created.device.id, name: created.device.name } },
    account: { email: result.email },
    businessNumber: businessNumber(env),
    assistantName: assistantName(env.ASSISTANT_NAME),
    calling: { configured: callingConfigured(env) },
  });
}
