// Signed links for the block list.
//
// A link carries an action ("block" or "unblock"), an E.164 number and an expiry (unix seconds), and
// an HMAC-SHA256 signature over all three, made with the Worker secret LINK_SECRET:
//   signature = base64url( HMAC_SHA256(LINK_SECRET, `${action}\n${number}\n${expiry}`) )
// scripts/comms-block.mjs makes links the same way; test/links.test.ts pins both to one test vector.
// The signature is checked with crypto.subtle.verify, which compares in constant time.

export type LinkAction = "block" | "unblock";

export const LINK_PATH = "/blocklist";
/** The link in a summary email works for 30 days. */
export const EMAIL_LINK_TTL_SECONDS = 30 * 24 * 60 * 60;
/** The "undo" link on a result page works for a day. */
export const PAGE_LINK_TTL_SECONDS = 24 * 60 * 60;
/** A secret shorter than this is treated as not configured. */
const MIN_SECRET_LENGTH = 16;

const E164 = /^\+[1-9]\d{6,14}$/;
const encoder = new TextEncoder();

export function isE164(value: string): boolean {
  return E164.test(value);
}

export function isAction(value: string | null): value is LinkAction {
  return value === "block" || value === "unblock";
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey | null> {
  if (secret.length < MIN_SECRET_LENGTH) return null;
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const message = (action: LinkAction, number: string, expiry: number): Uint8Array =>
  encoder.encode(`${action}\n${number}\n${expiry}`);

export async function signLink(secret: string, action: LinkAction, number: string, expiry: number): Promise<string | null> {
  const key = await hmacKey(secret);
  if (!key) return null;
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, message(action, number, expiry))));
}

export type LinkCheck = "ok" | "expired" | "invalid";

export async function verifyLink(
  secret: string,
  action: LinkAction,
  number: string,
  expiry: number,
  signature: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<LinkCheck> {
  const key = await hmacKey(secret);
  const sig = fromBase64Url(signature);
  if (!key || !sig || !isE164(number)) return "invalid";
  const valid = await crypto.subtle.verify("HMAC", key, sig, message(action, number, expiry));
  if (!valid) return "invalid";
  return nowSeconds > expiry ? "expired" : "ok";
}

/** A full link for `action` on `number`, or null when LINK_SECRET is not usable. */
export async function buildLink(
  origin: string,
  secret: string,
  action: LinkAction,
  number: string,
  ttlSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  if (!isE164(number)) return null;
  const expiry = nowSeconds + ttlSeconds;
  const signature = await signLink(secret, action, number, expiry);
  if (!signature) return null;
  const query = new URLSearchParams({ action, number, exp: String(expiry), sig: signature });
  return `${origin}${LINK_PATH}?${query.toString()}`;
}

// -- Call page links ----------------------------------------------------------------------------
//
// The same HMAC scheme, with the action "view" (the call page) or "audio" (the recording) and the
// call session id in place of the number:
//   signature = base64url( HMAC_SHA256(LINK_SECRET, `${action}\n${sessionId}\n${expiry}`) )
// The link is a path: /calls/<session id>/<expiry>/<signature> and /audio/<session id>/<expiry>/<signature>.

export type CallLinkAction = "view" | "audio";

export const CALL_PAGE_PATH = "/calls";
export const AUDIO_PATH = "/audio";
/** The audio link on a call page works for six hours, long enough to keep listening. */
export const AUDIO_LINK_TTL_SECONDS = 6 * 60 * 60;

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

const callMessage = (action: CallLinkAction, sessionId: string, expiry: number): Uint8Array =>
  encoder.encode(`${action}\n${sessionId}\n${expiry}`);

export async function verifyCallLink(
  secret: string,
  action: CallLinkAction,
  sessionId: string,
  expiry: number,
  signature: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<LinkCheck> {
  const key = await hmacKey(secret);
  const sig = fromBase64Url(signature);
  if (!key || !sig || !isSessionId(sessionId) || !Number.isSafeInteger(expiry)) return "invalid";
  const valid = await crypto.subtle.verify("HMAC", key, sig, callMessage(action, sessionId, expiry));
  if (!valid) return "invalid";
  return nowSeconds > expiry ? "expired" : "ok";
}

/** A full link to the call page or its audio, or null when LINK_SECRET is not usable. */
export async function buildCallLink(
  origin: string,
  secret: string,
  action: CallLinkAction,
  sessionId: string,
  ttlSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  if (!isSessionId(sessionId)) return null;
  const key = await hmacKey(secret);
  if (!key) return null;
  const expiry = nowSeconds + ttlSeconds;
  const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, callMessage(action, sessionId, expiry))));
  const path = action === "view" ? CALL_PAGE_PATH : AUDIO_PATH;
  return `${origin}${path}/${sessionId}/${expiry}/${signature}`;
}

// -- Google links ---------------------------------------------------------------------------------
//
// The same HMAC scheme again, for the Google integration: /google/<action>/<id>/<expiry>/<signature>,
//   signature = base64url( HMAC_SHA256(LINK_SECRET, `google:${action}\n${id}\n${expiry}`) )
// The "google:" prefix keeps these signatures from ever being valid for the block or call links.
// "connect" starts the one-time consent flow (id "owner"); the others act on a booking or a contact
// suggestion by its random id. GET only shows a page, POST acts.

export type GoogleLinkAction = "connect" | "confirm" | "decline" | "save-contact" | "add-email";

export const GOOGLE_PATH = "/google";
const GOOGLE_ACTIONS: readonly string[] = ["connect", "confirm", "decline", "save-contact", "add-email"];
const GOOGLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isGoogleAction(value: string): value is GoogleLinkAction {
  return GOOGLE_ACTIONS.includes(value);
}

const googleMessage = (action: GoogleLinkAction, id: string, expiry: number): Uint8Array =>
  encoder.encode(`google:${action}\n${id}\n${expiry}`);

export async function verifyGoogleLink(
  secret: string,
  action: GoogleLinkAction,
  id: string,
  expiry: number,
  signature: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<LinkCheck> {
  const key = await hmacKey(secret);
  const sig = fromBase64Url(signature);
  if (!key || !sig || !GOOGLE_ID.test(id) || !Number.isSafeInteger(expiry)) return "invalid";
  const valid = await crypto.subtle.verify("HMAC", key, sig, googleMessage(action, id, expiry));
  if (!valid) return "invalid";
  return nowSeconds > expiry ? "expired" : "ok";
}

/** A full /google link, or null when LINK_SECRET is not usable or the id is not a plain token. */
export async function buildGoogleLink(
  origin: string,
  secret: string,
  action: GoogleLinkAction,
  id: string,
  ttlSeconds: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  if (!GOOGLE_ID.test(id)) return null;
  const key = await hmacKey(secret);
  if (!key) return null;
  const expiry = nowSeconds + ttlSeconds;
  const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, googleMessage(action, id, expiry))));
  return `${origin}${GOOGLE_PATH}/${action}/${id}/${expiry}/${signature}`;
}
