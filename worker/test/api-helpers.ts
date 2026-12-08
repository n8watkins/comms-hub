// Helpers for the owner API tests: an Access key pair and tokens, a worker wired to them, and seeding.

import { env } from "cloudflare:workers";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { createWorker } from "../src/index";
import { createTelnyxClient } from "../src/telnyx";
import type { FakeGoogle } from "./googlefake";
import { FakeTelnyx, makeEnv, makeKeys, resetDb } from "./helpers";

export const TEAM = "https://example-team.cloudflareaccess.com";
export const AUD = "test-aud-0000";
export const OWNER = "owner@example.test";
export const ORIGIN = "https://hub.example.test";

export interface AccessKeys {
  keys: JWTVerifyGetKey;
  sign: (claims?: Record<string, unknown>, opts?: { expiresIn?: string | number; issuer?: string; audience?: string; kid?: string }) => Promise<string>;
}

export async function makeAccessKeys(): Promise<AccessKeys> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-kid", alg: "RS256", use: "sig" };
  return {
    keys: createLocalJWKSet({ keys: [jwk] }),
    sign: (claims = {}, opts = {}) =>
      new SignJWT({ email: OWNER, type: "app", ...claims })
        .setProtectedHeader({ alg: "RS256", kid: opts.kid ?? "test-kid" })
        .setIssuer(opts.issuer ?? TEAM)
        .setAudience(opts.audience ?? AUD)
        .setIssuedAt()
        .setExpirationTime(opts.expiresIn ?? "1h")
        .sign(privateKey),
  };
}

/** The Google OAuth client ids the app sign-in tests configure (obviously fake). */
export const GOOGLE_SERVER_CLIENT = "test-server-client.apps.googleusercontent.com";
export const GOOGLE_ANDROID_CLIENT = "test-android-client.apps.googleusercontent.com";

export interface GoogleKeys {
  keys: JWTVerifyGetKey;
  /** A Google-shaped ID token for the owner from the Android client; claims and options override. */
  sign: (claims?: Record<string, unknown>, opts?: { expiresIn?: string | number; issuedAt?: number; issuer?: string; audience?: string }) => Promise<string>;
}

export async function makeGoogleKeys(): Promise<GoogleKeys> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: "google-test-kid", alg: "RS256", use: "sig" };
  return {
    keys: createLocalJWKSet({ keys: [jwk] }),
    sign: (claims = {}, opts = {}) =>
      new SignJWT({ azp: GOOGLE_ANDROID_CLIENT, email: OWNER, email_verified: true, sub: "1234567890", ...claims })
        .setProtectedHeader({ alg: "RS256", kid: "google-test-kid" })
        .setIssuer(opts.issuer ?? "https://accounts.google.com")
        .setAudience(opts.audience ?? GOOGLE_SERVER_CLIENT)
        .setIssuedAt(opts.issuedAt)
        .setExpirationTime(opts.expiresIn ?? "1h")
        .sign(privateKey),
  };
}

export interface ApiHarness {
  access: AccessKeys;
  google: GoogleKeys;
  telnyx: FakeTelnyx;
  fetchCalls: Array<{ url: string; method: string; authorization: string | null }>;
  tokenResponse: () => Response;
  testEnv: Env;
  worker: ReturnType<typeof createWorker>;
  /** A request as the signed-in owner's browser sends it. */
  owner: (path: string, init?: RequestInit) => Promise<Response>;
  /** A request with a device token. */
  device: (token: string, path: string, init?: RequestInit) => Promise<Response>;
  raw: (path: string, init?: RequestInit) => Promise<Response>;
}

/** `google`: a fake Google the Worker talks to as if it were connected; without it, Google is not connected. */
export async function makeHarness(vars: Record<string, string> = {}, opts: { google?: FakeGoogle } = {}): Promise<ApiHarness> {
  await resetDb();
  await env.DB.prepare("DELETE FROM device_tokens").run();
  await env.DB.prepare("DELETE FROM insight_flags").run();
  const access = await makeAccessKeys();
  const google = await makeGoogleKeys();
  const telnyx = new FakeTelnyx();
  const fetchCalls: ApiHarness["fetchCalls"] = [];
  const harness = {} as ApiHarness;
  harness.tokenResponse = () => new Response("aaa.eyJleHAiOjE5MDAwMDAwMDB9.ccc", { status: 201, headers: { "content-type": "text/plain" } });
  const fakeFetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push({ url, method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("authorization") });
    return Promise.resolve(harness.tokenResponse());
  };
  const testEnv = makeEnv(await makeKeys(), [], {}, {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    OWNER_EMAIL: OWNER,
    ...vars,
  } as Partial<Env>);
  const worker = createWorker({
    makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: telnyx.fetch }),
    fetch: fakeFetch,
    accessKeys: access.keys,
    googleKeys: google.keys,
    makeGoogle: () => opts.google?.client() ?? null,
  });
  const raw = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), testEnv);
  Object.assign(harness, {
    access,
    google,
    telnyx,
    fetchCalls,
    testEnv,
    worker,
    raw,
    owner: async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("cf-access-jwt-assertion", await access.sign());
      if (init.method && init.method !== "GET" && !headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
      return raw(path, { ...init, headers });
    },
    device: (token: string, path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${token}`);
      return raw(path, { ...init, headers });
    },
  });
  return harness;
}

export interface SeedCall {
  id: string;
  from?: string;
  route?: string | null;
  receivedAt: string;
  duration?: number | null;
  callerName?: string | null;
  fallback?: string | null;
  answered?: boolean;
  summary?: Record<string, unknown>;
  flags?: string[];
  recording?: "stored" | "pending";
  transcript?: Array<[string, string]>;
  controlId?: string;
}

export async function seedCall(c: SeedCall): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, from_number, to_number, direction, started_at, received_at, route, status, answered_at,
                        duration_secs, fallback_reason, caller_name, updated_at, screening, call_control_id)
     VALUES (?1, ?2, '+15555550199', 'incoming', ?3, ?3, ?4, 'completed', ?5, ?6, ?7, ?8, ?3, 'clear', ?9)`,
  )
    .bind(c.id, c.from ?? "+15555550100", c.receivedAt, c.route ?? null, c.answered === false ? null : c.receivedAt, c.duration ?? 60, c.fallback ?? null, c.callerName ?? null, c.controlId ?? null)
    .run();
  if (c.summary) {
    await env.DB.prepare(
      "INSERT INTO insights (conversation_id, call_session_id, matched_by, summary_json, received_at) VALUES (?1, ?2, 'id', ?3, ?4)",
    )
      .bind(`conv-${c.id}`, c.id, JSON.stringify({ ...c.summary, flags: c.flags ?? [] }), c.receivedAt)
      .run();
    for (const flag of c.flags ?? []) {
      await env.DB.prepare("INSERT INTO insight_flags (conversation_id, flag) VALUES (?1, ?2)").bind(`conv-${c.id}`, flag).run();
    }
  }
  if (c.recording) {
    const key = `recordings/${c.id}.mp3`;
    if (c.recording === "stored") await env.RECORDINGS.put(key, new Uint8Array(1000).fill(7), { httpMetadata: { contentType: "audio/mpeg" } });
    await env.DB.prepare(
      "INSERT INTO call_recordings (call_session_id, recording_id, r2_key, size_bytes, content_type, stored_at, attempts, created_at) VALUES (?1, ?2, ?3, 1000, 'audio/mpeg', ?4, 1, ?5)",
    )
      .bind(c.id, `rec-${c.id}`, c.recording === "stored" ? key : null, c.recording === "stored" ? c.receivedAt : null, c.receivedAt)
      .run();
  }
  for (const [i, [role, content]] of (c.transcript ?? []).entries()) {
    await env.DB.prepare("INSERT INTO transcript_messages (call_session_id, seq, role, content, sent_at) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(c.id, i, role, content, c.receivedAt)
      .run();
  }
}
