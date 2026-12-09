// A local stand-in for Cloudflare Access in the end-to-end tests: an RSA key pair, its public key set,
// and signed tokens shaped like Access application tokens. Kept in web/.e2e (ignored by git).

import { createPrivateKey, createPublicKey, createSign, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const E2E_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", ".e2e");
// Two runs at once (parallel worktrees) each set their own ports with these variables.
export const JWKS_PORT = Number(process.env.HUB_E2E_JWKS_PORT ?? 8871);
export const WORKER_PORT = Number(process.env.HUB_E2E_WORKER_PORT ?? 8862);
export const TEAM = `http://127.0.0.1:${JWKS_PORT}`;
export const AUD = "e2e-audience-0000";
export const OWNER = "owner@example.test";
export const KID = "e2e-key";

const keyFile = join(E2E_DIR, "key.pem");

export function privateKeyPem() {
  if (!existsSync(keyFile)) {
    mkdirSync(E2E_DIR, { recursive: true });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  }
  return readFileSync(keyFile, "utf8");
}

export function jwks() {
  const jwk = createPublicKey(createPrivateKey(privateKeyPem())).export({ format: "jwk" });
  return { keys: [{ ...jwk, kid: KID, alg: "RS256", use: "sig" }] };
}

const b64 = (/** @type {Buffer | string} */ v) => Buffer.from(v).toString("base64url");

/** An Access-shaped token for the owner, valid for `hours`. */
export function accessToken(hours = 12, email = OWNER) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "RS256", kid: KID, typ: "JWT" }));
  const payload = b64(JSON.stringify({ aud: [AUD], email, exp: now + hours * 3600, iat: now, nbf: now, iss: TEAM, type: "app", sub: "e2e" }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${b64(signer.sign(createPrivateKey(privateKeyPem())))}`;
}
