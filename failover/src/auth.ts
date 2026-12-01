// COPIED from worker/src/auth.ts on purpose: this Worker must not import the main Worker's code, so a
// bad change there cannot break the safety net. Keep the two verification functions identical.
//
// Authentication for inbound Telnyx requests.
//
// Telnyx signs Voice API (Call Control) and AI insight webhooks with Ed25519 (headers
// `telnyx-signature-ed25519` and `telnyx-timestamp`). The signed message is
// `${timestamp}|${raw body}`; the signature and the account public key (Mission Control Portal)
// are base64; the timestamp must be within 5 minutes. Every route requires a valid signature.

export type AuthResult = { ok: true } | { ok: false; reason: string };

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

/** Verifies the signature headers of a webhook request against the raw body. */
export async function authenticateTelnyx(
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
  return result.ok ? { ok: true } : { ok: false, reason: result.reason };
}
