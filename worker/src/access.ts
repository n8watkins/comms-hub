// Cloudflare Access: proof that a browser request comes from the owner.
//
// Access sits in front of the Hub's hostname. After the owner signs in, every request that reaches the
// Worker carries the application token in the `Cf-Access-Jwt-Assertion` header (Cloudflare's docs,
// "Validate JWTs"). The Worker checks it on every API request, so the API stays private even when it is
// reached through a hostname without Access, such as the workers.dev address:
//
//   - the signature, RS256, against the team's public keys at `<team domain>/cdn-cgi/access/certs`
//     (fetched once and cached; a token signed with an unknown key id refreshes the cache, so key
//     rotation works);
//   - the issuer, which must be the configured team domain exactly;
//   - the audience, which must include the application's AUD tag;
//   - the expiry and not-before times, with one minute of clock tolerance;
//   - the email claim, which must be the owner's address (case-insensitive).
//
// The keys are never taken from a URL in the token. Nothing here has a bypass: without all three
// settings the check fails. Tests pass their own key set through `AccessConfig.keys`.

import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";

export const ACCESS_HEADER = "cf-access-jwt-assertion";

export interface AccessSettings {
  /** `https://<team>.cloudflareaccess.com` (a bare host name is accepted and given https). */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Access application's Application Audience (AUD) tag. */
  ACCESS_AUD?: string;
  /** The one email address that may use the Hub. */
  OWNER_EMAIL?: string;
}

export interface AccessConfig {
  issuer: string;
  audience: string;
  email: string;
  keys: JWTVerifyGetKey;
}

export type AccessResult = { ok: true; email: string } | { ok: false; reason: "not_configured" | "missing" | "invalid" | "expired" | "wrong_user" };

/**
 * The team domain as an origin. Only https is accepted, except a loopback address, which the local
 * end-to-end tests use for their own key server (it is never reachable from a deployed Worker).
 */
export function normalizeTeamDomain(value: string | undefined): string | null {
  const raw = (value ?? "").trim();
  if (raw === "") return null;
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") return null;
  return url.origin;
}

// One key set per team domain, kept for the life of the isolate. This is a cache of public keys, not
// request state: jose refetches it when a token names an unknown key, and at most every 10 minutes.
const remoteKeySets = new Map<string, JWTVerifyGetKey>();

function remoteKeys(issuer: string): JWTVerifyGetKey {
  let keys = remoteKeySets.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`), {
      timeoutDuration: 5000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
    remoteKeySets.set(issuer, keys);
  }
  return keys;
}

/**
 * The one account that may use the Hub, lower-cased, or null when OWNER_EMAIL is unset or unusable.
 * Both ways in use this: the browser's Access token (below) and the Android app's Google sign-in
 * (google-signin.ts), so there is one identity rule, compared the same way.
 */
export function readOwnerEmail(env: Pick<AccessSettings, "OWNER_EMAIL">): string | null {
  const email = (env.OWNER_EMAIL ?? "").trim().toLowerCase();
  return email.includes("@") ? email : null;
}

/** True when a token's email claim is the owner's address (case-insensitive). */
export function isOwnerEmail(owner: string, claim: unknown): boolean {
  const email = typeof claim === "string" ? claim.trim().toLowerCase() : "";
  return email !== "" && email === owner;
}

/** The checked configuration, or null when any of the three settings is missing or unusable. */
export function readAccessConfig(env: AccessSettings, keys?: JWTVerifyGetKey): AccessConfig | null {
  const issuer = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const audience = (env.ACCESS_AUD ?? "").trim();
  const email = readOwnerEmail(env);
  if (!issuer || audience === "" || !email) return null;
  return { issuer, audience, email, keys: keys ?? remoteKeys(issuer) };
}

const MAX_TOKEN_LENGTH = 8192;

/** Verifies the Access token of a request. Never throws. */
export async function verifyAccess(request: Request, config: AccessConfig | null): Promise<AccessResult> {
  if (!config) return { ok: false, reason: "not_configured" };
  const token = request.headers.get(ACCESS_HEADER)?.trim() ?? "";
  if (token === "") return { ok: false, reason: "missing" };
  if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "invalid" };
  try {
    const { payload } = await jwtVerify(token, config.keys, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ["RS256"],
      clockTolerance: 60,
      requiredClaims: ["exp", "iat"],
    });
    if (!isOwnerEmail(config.email, payload.email)) return { ok: false, reason: "wrong_user" };
    return { ok: true, email: config.email };
  } catch (error) {
    if (error instanceof errors.JWTExpired) return { ok: false, reason: "expired" };
    return { ok: false, reason: "invalid" };
  }
}
