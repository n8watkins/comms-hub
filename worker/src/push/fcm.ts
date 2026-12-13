// Firebase Cloud Messaging, HTTP v1, for the owner's phone notifications (push/notify.ts).
//
// Authentication is a Google service account (the Worker secret FCM_SERVICE_ACCOUNT, the JSON key file
// Firebase hands out). The Worker signs a JWT with the account's private key (RS256, WebCrypto) and trades
// it at Google's token endpoint for an OAuth access token with the messaging scope, as described in
// "Using OAuth 2.0 for Server to Server Applications" (developers.google.com/identity/protocols/oauth2/
// service-account, checked 2026-12-12): header alg RS256 and typ JWT; claims iss (the account's email),
// scope, aud https://oauth2.googleapis.com/token, iat and exp (at most one hour after iat); POST to that
// URL with grant_type urn:ietf:params:oauth:grant-type:jwt-bearer and the JWT as `assertion`.
//
// The access token is kept in memory (per isolate) until five minutes before it expires, so a burst of
// sends mints one token. Neither the key nor the token is ever logged.
//
// Sending: POST https://fcm.googleapis.com/v1/projects/<project_id>/messages:send with
// `Authorization: Bearer <access token>` and `{ "message": { "token", "data", "android" } }`
// (firebase.google.com/docs/reference/fcm/rest/v1/projects.messages, checked 2026-12-12). `token` also
// accepts a Firebase Installation ID during Firebase's move to FIDs, so it serves both kinds of id the app
// may hold. An answer of 404 UNREGISTERED means the app instance is gone and its id must be deleted
// (ErrorCode reference: "App instance was unregistered from FCM"); 403 SENDER_ID_MISMATCH means the id
// belongs to another Firebase project and will never work here either.

export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FCM_SEND_BASE = "https://fcm.googleapis.com/v1/projects";

/** The longest lifetime Google allows for the signed assertion. */
const ASSERTION_LIFETIME_SECS = 3600;
/** A cached access token is replaced this long before it expires. */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface ServiceAccount {
  clientEmail: string;
  privateKeyPem: string;
  projectId: string;
}

/** The three fields the Worker needs from the service account JSON, or null when it is missing or unusable. */
export function parseServiceAccount(raw: string | undefined): ServiceAccount | null {
  const text = raw?.trim();
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  const clientEmail = typeof o.client_email === "string" ? o.client_email.trim() : "";
  const privateKeyPem = typeof o.private_key === "string" ? o.private_key : "";
  const projectId = typeof o.project_id === "string" ? o.project_id.trim() : "";
  if (!clientEmail.includes("@") || !privateKeyPem.includes("PRIVATE KEY") || !/^[a-z0-9-]{4,64}$/.test(projectId)) return null;
  return { clientEmail, privateKeyPem, projectId };
}

function base64UrlBytes(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const base64UrlJson = (value: unknown): string => base64UrlBytes(new TextEncoder().encode(JSON.stringify(value)));

async function importPrivateKey(pem: string): Promise<CryptoKey> {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\\n/g, "")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
}

/** The signed assertion Google trades for an access token. */
export async function signAssertion(account: ServiceAccount, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const claims = base64UrlJson({ iss: account.clientEmail, scope: FCM_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + ASSERTION_LIFETIME_SECS });
  const input = `${header}.${claims}`;
  const key = await importPrivateKey(account.privateKeyPem);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input)));
  return `${input}.${base64UrlBytes(signature)}`;
}

interface CachedToken {
  account: string;
  token: string;
  expiresAt: number;
}

/** One access token per isolate, for one service account at a time. */
// Only the token string is shared between requests, never a pending promise: a Worker may not wait on
// I/O started by another request. Callers that send to several phones get the token first (notify.ts).
let cached: CachedToken | null = null;

/** Tests start each case without a cached token. */
export function forgetAccessToken(): void {
  cached = null;
}

export class FcmAuthError extends Error {
  constructor(readonly status: number) {
    super(`Google refused the service account (HTTP ${status})`);
  }
}

/** An access token for FCM, from the cache while it has more than TOKEN_REFRESH_MARGIN_MS left. */
export async function accessToken(account: ServiceAccount, fetchImpl: typeof fetch, nowMs: number): Promise<string> {
  if (cached && cached.account === account.clientEmail && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > nowMs) return cached.token;
  const assertion = await signAssertion(account, nowMs);
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  });
  if (!response.ok) throw new FcmAuthError(response.status);
  const body: { access_token?: unknown; expires_in?: unknown } = await response.json();
  const token = typeof body.access_token === "string" ? body.access_token : "";
  if (token === "") throw new FcmAuthError(response.status);
  const lifetime = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : ASSERTION_LIFETIME_SECS;
  cached = { account: account.clientEmail, token, expiresAt: nowMs + lifetime * 1000 };
  return token;
}

/**
 * What one send did: delivered to FCM; the device id is dead and must be deleted; or a failure that may
 * pass (network, quota, server error, a refused access token).
 */
export type SendOutcome = "sent" | "unregistered" | "failed";

export interface FcmMessage {
  /** The device's registration token or Firebase Installation ID. */
  token: string;
  /** String values only: FCM rejects anything else. */
  data: Record<string, string>;
  /** How long FCM keeps the message for a phone that is off, in seconds. */
  ttlSecs: number;
}

/** The request body for one data message, high priority so Android shows it at once. */
export function fcmBody(message: FcmMessage): unknown {
  return { message: { token: message.token, data: message.data, android: { priority: "HIGH", ttl: `${message.ttlSecs}s` } } };
}

/** The FCM error code of a refused send (`details[].errorCode` of the google.firebase.fcm.v1.FcmError entry), or "". */
function errorCode(body: unknown): string {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details;
  if (!Array.isArray(details)) return "";
  for (const d of details) {
    const code = (d as { errorCode?: unknown } | null)?.errorCode;
    if (typeof code === "string") return code;
  }
  return "";
}

export async function sendFcm(account: ServiceAccount, message: FcmMessage, fetchImpl: typeof fetch, nowMs: number): Promise<SendOutcome> {
  const token = await accessToken(account, fetchImpl, nowMs);
  const response = await fetchImpl(`${FCM_SEND_BASE}/${account.projectId}/messages:send`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(fcmBody(message)),
  });
  if (response.ok) return "sent";
  const body: unknown = await response.json().catch(() => null);
  const code = errorCode(body);
  if (response.status === 404 || code === "UNREGISTERED" || code === "SENDER_ID_MISMATCH") return "unregistered";
  // A refused access token (revoked key): drop the cache so the next send mints a new one.
  if (response.status === 401) forgetAccessToken();
  return "failed";
}
