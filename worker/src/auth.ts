// Authentication for inbound Telnyx requests.
//
// Telnyx signs webhooks with Ed25519 (headers `telnyx-signature-ed25519` and `telnyx-timestamp`).
// The signed message is `${timestamp}|${raw body}`, the signature and the account public key
// (Mission Control Portal) are base64, and the timestamp must be within 5 minutes.
// Telnyx documents those headers on its TeXML callbacks but does not say whether the voice URL
// instruction fetch is signed, so a request is accepted when EITHER check passes:
//   1. a valid Ed25519 signature, or
//   2. the shared secret `k` query parameter (compared in constant time).
// A request that carries signature headers which fail verification is always rejected.

export type AuthMethod = "signature" | "token";
export type AuthResult = { ok: true; method: AuthMethod } | { ok: false; reason: string };

export const MAX_SKEW_SECONDS = 300;

const encoder = new TextEncoder();

function decodeBase64(value: string): Uint8Array | null {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  try {
    const bin = atob(value);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function verifySignature(
  publicKeyBase64: string,
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!signatureHeader || !timestampHeader) return { ok: false, reason: "missing signature headers" };
  if (!/^\d{1,15}$/.test(timestampHeader)) return { ok: false, reason: "bad timestamp" };
  if (Math.abs(nowSeconds - Number(timestampHeader)) > MAX_SKEW_SECONDS) {
    return { ok: false, reason: "stale timestamp" };
  }
  const signature = decodeBase64(signatureHeader);
  if (!signature || signature.length !== 64) return { ok: false, reason: "bad signature encoding" };
  const keyBytes = decodeBase64(publicKeyBase64);
  if (!keyBytes || keyBytes.length !== 32) return { ok: false, reason: "bad public key configuration" };
  try {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      "Ed25519",
      key,
      signature,
      encoder.encode(`${timestampHeader}|${rawBody}`),
    );
    return valid ? { ok: true } : { ok: false, reason: "signature mismatch" };
  } catch {
    return { ok: false, reason: "verification error" };
  }
}

/** Constant-time string comparison that does not leak the length of the secret. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

export async function authenticateTelnyx(
  request: Request,
  rawBody: string,
  env: Pick<Env, "TELNYX_PUBLIC_KEY" | "WEBHOOK_TOKEN">,
  nowSeconds?: number,
): Promise<AuthResult> {
  const signature = request.headers.get("telnyx-signature-ed25519");
  const timestamp = request.headers.get("telnyx-timestamp");
  if (signature !== null || timestamp !== null) {
    const result = await verifySignature(env.TELNYX_PUBLIC_KEY, rawBody, signature, timestamp, nowSeconds);
    return result.ok ? { ok: true, method: "signature" } : { ok: false, reason: result.reason };
  }
  const token = new URL(request.url).searchParams.get("k");
  if (token && env.WEBHOOK_TOKEN && (await safeEqual(token, env.WEBHOOK_TOKEN))) {
    return { ok: true, method: "token" };
  }
  return { ok: false, reason: "no valid credentials" };
}

/** The insight webhook is a documented signed webhook: the signature is mandatory. */
export async function authenticateSignedOnly(
  request: Request,
  rawBody: string,
  env: Pick<Env, "TELNYX_PUBLIC_KEY">,
  nowSeconds?: number,
): Promise<AuthResult> {
  const result = await verifySignature(
    env.TELNYX_PUBLIC_KEY,
    rawBody,
    request.headers.get("telnyx-signature-ed25519"),
    request.headers.get("telnyx-timestamp"),
    nowSeconds,
  );
  return result.ok ? { ok: true, method: "signature" } : { ok: false, reason: result.reason };
}
