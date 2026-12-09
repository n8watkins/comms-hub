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
//   - the nonce: the app first asks for a one-time nonce (issueNonce) and gives it to Google, which copies it
//     into the token's `nonce` claim. The token is accepted only when that claim is present and the nonce is
//     known, unexpired and unused (consumeNonce deletes it in the same statement), so a captured ID token
//     cannot be replayed. Only the SHA-256 of a nonce is stored;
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
  | { ok: true; email: string; nonce: string }
  | { ok: false; reason: "not_configured" | "nonce_missing" | "invalid" | "expired" | "wrong_client" | "wrong_user" | "unverified_email" | "keys_unavailable" };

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
    // The nonce claim is checked last in the token and consumed by the caller, only once everything else holds.
    if (typeof payload.nonce !== "string" || !NONCE_FORMAT.test(payload.nonce)) return { ok: false, reason: "nonce_missing" };
    return { ok: true, email: config.email, nonce: payload.nonce };
  } catch (error) {
    if (error instanceof errors.JWTExpired) return { ok: false, reason: "expired" };
    if (error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || !(error instanceof errors.JOSEError)) {
      // Google's keys could not be fetched (or something unexpected failed): not the token's fault.
      return { ok: false, reason: "keys_unavailable" };
    }
    return { ok: false, reason: "invalid" };
  }
}

// One-time nonces (table google_nonces, migration 0012).

export const NONCE_TTL_MS = 5 * 60_000;
/** Most unexpired nonces at once; the rate limit makes this a backstop that keeps the table small. */
export const MAX_LIVE_NONCES = 200;
const NONCE_FORMAT = /^[A-Za-z0-9_-]{43}$/;

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type NonceIssue = { ok: true; nonce: string; expiresAt: string } | { ok: false; reason: "busy" };

/** Issues a nonce: 32 random bytes, stored hashed, valid for five minutes, once. Also sweeps expired ones. */
export async function issueNonce(db: D1Database, now: Date = new Date()): Promise<NonceIssue> {
  await db.prepare("DELETE FROM google_nonces WHERE expires_at <= ?1").bind(now.toISOString()).run();
  const live = await db.prepare("SELECT COUNT(*) AS n FROM google_nonces").first<{ n: number }>();
  if ((live?.n ?? 0) >= MAX_LIVE_NONCES) return { ok: false, reason: "busy" };
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const expiresAt = new Date(now.getTime() + NONCE_TTL_MS).toISOString();
  await db.prepare("INSERT INTO google_nonces (nonce_hash, expires_at) VALUES (?1, ?2)").bind(await sha256Hex(nonce), expiresAt).run();
  return { ok: true, nonce, expiresAt };
}

/** Uses a nonce up. One statement deletes it, so two requests with the same nonce cannot both succeed. */
export async function consumeNonce(db: D1Database, nonce: string, now: Date = new Date()): Promise<"ok" | "unknown" | "expired"> {
  const row = await db
    .prepare("DELETE FROM google_nonces WHERE nonce_hash = ?1 RETURNING expires_at")
    .bind(await sha256Hex(nonce))
    .first<{ expires_at: string }>();
  if (!row) return "unknown";
  return row.expires_at > now.toISOString() ? "ok" : "expired";
}
