// Google sign-in for the Android app: proof that a native request comes from the owner.
//
// The app signs in with Credential Manager's "Sign in with Google" and sends the Google ID token it gets
// to POST /api/auth/google once. The Worker checks it here and, when it is the owner, creates an app
// session (a device token, api/devices.ts). Google's docs ("Verify the Google ID token on your server
// side") list the checks, and this does all of them:
//
//   - the signature, RS256, against Google's keys at https://www.googleapis.com/oauth2/v3/certs (fetched
//     once and cached; a token signed with an unknown key id refreshes the cache, so key rotation works);
//   - the issuer, `accounts.google.com` or `https://accounts.google.com`;
//   - the audience, which must be GOOGLE_SERVER_CLIENT_ID: the app asks Google for a token for this
//     client id (Credential Manager's `serverClientId`, a client of type "Web application" made for the
//     app alone), so a token Google issued to any other site or app is refused;
//   - the authorized party (`azp`), which must be GOOGLE_ANDROID_CLIENT_ID: the Android client that
//     Google ties to the app's package name and signing certificate;
//   - the expiry and issued-at times, with one minute of clock tolerance;
//   - `email_verified`, which must be true, and the email, which must be the owner's (access.ts,
//     readOwnerEmail and isOwnerEmail: the same rule as the browser's Access check).
//
// This is a separate way in from the browser's: a different issuer and audience, and no cookie is read
// or set. Nothing here has a bypass: without all three settings the check fails. Tests pass their own
// key set.

import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import { isOwnerEmail, readOwnerEmail } from "./access";

export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";

export interface GoogleSettings {
  /** The "Web application" OAuth client id the app names as its server client id (the token's `aud`). */
  GOOGLE_SERVER_CLIENT_ID?: string;
  /** The "Android" OAuth client id for the app's package and signing certificate (the token's `azp`). */
  GOOGLE_ANDROID_CLIENT_ID?: string;
  OWNER_EMAIL?: string;
}

export interface GoogleConfig {
  audience: string;
  androidClientId: string;
  email: string;
  keys: JWTVerifyGetKey;
}

export type GoogleResult =
  | { ok: true; email: string }
  | { ok: false; reason: "not_configured" | "invalid" | "expired" | "wrong_client" | "wrong_user" | "unverified_email" | "keys_unavailable" };

let remoteKeySet: JWTVerifyGetKey | null = null;

function googleKeys(): JWTVerifyGetKey {
  remoteKeySet ??= createRemoteJWKSet(new URL(GOOGLE_KEYS_URL), {
    timeoutDuration: 5000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });
  return remoteKeySet;
}

const CLIENT_ID = /^[A-Za-z0-9._-]{1,200}$/;

/** The checked configuration, or null when any of the three settings is missing or unusable. */
export function readGoogleConfig(env: GoogleSettings, keys?: JWTVerifyGetKey): GoogleConfig | null {
  const audience = (env.GOOGLE_SERVER_CLIENT_ID ?? "").trim();
  const androidClientId = (env.GOOGLE_ANDROID_CLIENT_ID ?? "").trim();
  const email = readOwnerEmail(env);
  if (!CLIENT_ID.test(audience) || !CLIENT_ID.test(androidClientId) || !email) return null;
  // The two must be different clients: the Android client can never be a token's audience here.
  if (audience === androidClientId) return null;
  return { audience, androidClientId, email, keys: keys ?? googleKeys() };
}

const MAX_TOKEN_LENGTH = 4096;

/** Verifies a Google ID token from the app. Never throws. */
export async function verifyGoogleIdToken(token: string, config: GoogleConfig | null): Promise<GoogleResult> {
  if (!config) return { ok: false, reason: "not_configured" };
  if (token === "" || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "invalid" };
  try {
    const { payload } = await jwtVerify(token, config.keys, {
      issuer: GOOGLE_ISSUERS,
      audience: config.audience,
      algorithms: ["RS256"],
      clockTolerance: 60,
      requiredClaims: ["exp", "iat", "sub"],
    });
    if (payload.azp !== config.androidClientId) return { ok: false, reason: "wrong_client" };
    if (!isOwnerEmail(config.email, payload.email)) return { ok: false, reason: "wrong_user" };
    // Google sends a boolean; older tokens were documented with the string "true".
    if (payload.email_verified !== true && payload.email_verified !== "true") return { ok: false, reason: "unverified_email" };
    return { ok: true, email: config.email };
  } catch (error) {
    if (error instanceof errors.JWTExpired) return { ok: false, reason: "expired" };
    if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || !(error instanceof errors.JOSEError)) {
      // Google's keys could not be fetched (or something unexpected failed): not the token's fault.
      return { ok: false, reason: "keys_unavailable" };
    }
    return { ok: false, reason: "invalid" };
  }
}
