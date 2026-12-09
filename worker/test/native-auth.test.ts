// The Android app's sign-in (POST /api/auth/google) and what its session may do afterwards.

import { env } from "cloudflare:workers";
import { errors } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import { readGoogleConfig, verifyGoogleIdToken } from "../src/google-signin";
import { GOOGLE_ANDROID_CLIENT, GOOGLE_SERVER_CLIENT, OWNER, makeGoogleKeys, makeHarness, type ApiHarness } from "./api-helpers";

const NATIVE_VARS = {
  GOOGLE_SERVER_CLIENT_ID: GOOGLE_SERVER_CLIENT,
  GOOGLE_ANDROID_CLIENT_ID: GOOGLE_ANDROID_CLIENT,
  BUSINESS_NUMBER: "+15555550142",
  WEBRTC_CREDENTIAL_ID: "cred-test-0001",
};

interface SignInBody {
  session: { token: string; device: { id: string; name: string } };
  account: { email: string };
  businessNumber: string | null;
  assistantName: string;
  calling: { configured: boolean };
}

let h: ApiHarness;

beforeEach(async () => {
  h = await makeHarness(NATIVE_VARS);
});

/** A request as the app sends it: JSON, no cookie, no Origin. */
function signIn(idToken: unknown, extra: { deviceName?: unknown; headers?: Record<string, string>; harness?: ApiHarness } = {}): Promise<Response> {
  return (extra.harness ?? h).raw("/api/auth/google", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...extra.headers },
    body: JSON.stringify({ idToken, deviceName: extra.deviceName ?? "Pixel 9" }),
  });
}

/** Asks for a nonce as the app does, then signs a Google token that carries it (or the given one). */
async function signed(
  harness: ApiHarness,
  claims: Record<string, unknown> = {},
  opts: Parameters<ApiHarness["google"]["sign"]>[1] = {},
): Promise<string> {
  if ("nonce" in claims) return harness.google.sign(claims, opts);
  const res = await harness.raw("/api/auth/google", { headers: { "cf-connecting-ip": "203.0.113.7" } });
  expect(res.status).toBe(200);
  const { nonce } = await res.json<{ nonce: string }>();
  return harness.google.sign({ ...claims, nonce }, opts);
}

async function nonceCount(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM google_nonces").first<{ n: number }>())?.n ?? 0;
}

async function deviceCount(): Promise<number> {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM device_tokens").first<{ n: number }>())?.n ?? 0;
}

async function errorCode(res: Response): Promise<string> {
  return (await res.json<{ error: { code: string } }>()).error.code;
}

/** Signs in as the owner and returns the answer. */
async function signedIn(harness: ApiHarness = h): Promise<SignInBody> {
  const res = await signIn(await signed(harness, ), { harness });
  expect(res.status).toBe(201);
  return res.json<SignInBody>();
}

describe("app sign-in with Google", () => {
  it("accepts the owner's token from the app and returns a session, the business number and nothing else", async () => {
    const res = await signIn(await signed(h, ));
    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json<SignInBody>();
    expect(body.session.token).toMatch(/^chd_[A-Za-z0-9_-]{43}$/);
    expect(body.session.device.name).toBe("Pixel 9");
    expect(body.account.email).toBe(OWNER);
    expect(body.businessNumber).toBe("+15555550142");
    expect(body.calling.configured).toBe(true);
    // Only the hash is stored.
    const row = await env.DB.prepare("SELECT token_hash FROM device_tokens WHERE id = ?1").bind(body.session.device.id).first<{ token_hash: string }>();
    expect(row?.token_hash).not.toContain(body.session.token);

    // The session reads the API like any device token, and gets a Telnyx login token for registering.
    const session = await h.device(body.session.token, "/api/session");
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({ signedInAs: { kind: "device", id: body.session.device.id }, businessNumber: "+15555550142" });
    const calling = await h.device(body.session.token, "/api/calling/token", { method: "POST" });
    expect(calling.status).toBe(200);
    expect(await calling.json()).toMatchObject({ token: "aaa.eyJleHAiOjE5MDAwMDAwMDB9.ccc", expiresAt: "2030-03-17T17:46:40.000Z" });
    // The Telnyx API key went to Telnyx only, never to the app.
    expect(h.fetchCalls).toHaveLength(1);
    expect(h.fetchCalls[0]?.url).toBe("https://api.telnyx.com/v2/telephony_credentials/cred-test-0001/token");
  });

  it("accepts the issuer without https and a string email_verified, and cleans the device name", async () => {
    const res = await signIn(await signed(h, { email: "  Owner@Example.TEST ", email_verified: "true" }, { issuer: "accounts.google.com" }), { deviceName: "  Pixel\n9  Pro " });
    expect(res.status).toBe(201);
    expect((await res.json<SignInBody>()).session.device.name).toBe("Pixel 9 Pro");
    const unnamed = await signIn(await signed(h, ), { deviceName: 42 });
    expect((await unnamed.json<SignInBody>()).session.device.name).toBe("Android phone");
  });

  it("refuses a token for another audience, such as one Google issued to another site or the Access token", async () => {
    for (const token of [
      await signed(h, {}, { audience: "someone-else.apps.googleusercontent.com" }),
      await signed(h, {}, { audience: GOOGLE_ANDROID_CLIENT }),
      await h.access.sign(),
    ]) {
      const res = await signIn(token);
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe("google_token_invalid");
    }
    expect(await deviceCount()).toBe(0);
  });

  it("refuses a token from another Android client, another issuer or another signing key", async () => {
    const stranger = await makeGoogleKeys();
    for (const token of [
      await signed(h, { azp: "other-android.apps.googleusercontent.com" }),
      await signed(h, { azp: undefined }),
      await signed(h, {}, { issuer: "https://evil.example.test" }),
      await stranger.sign(),
      "not-a-jwt",
    ]) {
      const res = await signIn(token);
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe("google_token_invalid");
    }
    expect(await deviceCount()).toBe(0);
  });

  it("refuses another Google account, and the owner's address when Google has not verified it", async () => {
    for (const claims of [{ email: "someone@example.test" }, { email: undefined }, { email_verified: false }, { email_verified: undefined }]) {
      const res = await signIn(await signed(h, claims));
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("not_allowed");
    }
    expect(await deviceCount()).toBe(0);
  });

  it("refuses an expired token", async () => {
    const now = Math.floor(Date.now() / 1000);
    const res = await signIn(await signed(h, {}, { issuedAt: now - 7200, expiresIn: now - 3600 }));
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe("google_token_expired");
    expect(await deviceCount()).toBe(0);
  });

  it("is native only: refuses browsers, cookies and Access tokens, and every method but POST", async () => {
    const token = await signed(h, );
    const browserish: Array<Record<string, string>> = [{ origin: "https://hub.example.test" }, { cookie: "CF_Authorization=x" }, { "cf-access-jwt-assertion": await h.access.sign() }];
    for (const headers of browserish) {
      const res = await signIn(token, { headers });
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("native_only");
    }
    expect((await h.raw("/api/auth/google", { method: "DELETE" })).status).toBe(405);
    expect((await h.raw("/api/auth/google", { headers: { origin: "https://hub.example.test" } })).status).toBe(403);
    expect(await deviceCount()).toBe(0);
  });

  it("answers 400 for a body without a token", async () => {
    for (const body of ["{}", "[]", "nope", JSON.stringify({ idToken: 7 })]) {
      const res = await h.raw("/api/auth/google", { method: "POST", headers: { "content-type": "application/json" }, body });
      expect(res.status).toBe(400);
    }
  });

  it("is refused until both client ids and the owner are configured, and they must differ", async () => {
    for (const vars of [
      { ...NATIVE_VARS, GOOGLE_ANDROID_CLIENT_ID: "" },
      { ...NATIVE_VARS, GOOGLE_SERVER_CLIENT_ID: "" },
      { ...NATIVE_VARS, OWNER_EMAIL: "" },
      { ...NATIVE_VARS, GOOGLE_ANDROID_CLIENT_ID: GOOGLE_SERVER_CLIENT },
    ]) {
      const harness = await makeHarness(vars);
      const res = await signIn(await harness.google.sign({ nonce: "A".repeat(43) }, { audience: GOOGLE_SERVER_CLIENT }), { harness });
      expect(res.status).toBe(503);
      expect(await errorCode(res)).toBe("sign_in_not_configured");
    }
  });

  it("is rate limited per client address before the token is looked at", async () => {
    const seen: string[] = [];
    const harness = await makeHarness({ ...NATIVE_VARS });
    harness.testEnv.AUTH_LIMITER = {
      limit: ({ key }) => {
        seen.push(key);
        return Promise.resolve({ success: seen.filter((k) => k === key).length <= 2 });
      },
    };
    expect((await signIn("garbage", { harness })).status).toBe(401);
    expect((await signIn("garbage", { harness })).status).toBe(401);
    const limited = await signIn(await harness.google.sign({ nonce: "A".repeat(43) }), { harness });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(await errorCode(limited)).toBe("rate_limited");
    // Another address has its own budget.
    const nonce = (await (await harness.raw("/api/auth/google", { headers: { "cf-connecting-ip": "198.51.100.9" } })).json<{ nonce: string }>()).nonce;
    expect((await signIn(await harness.google.sign({ nonce }), { harness, headers: { "cf-connecting-ip": "198.51.100.9" } })).status).toBe(201);
    expect(seen).toEqual(["google-sign-in:203.0.113.7", "google-sign-in:203.0.113.7", "google-sign-in:203.0.113.7", "google-sign-in:198.51.100.9", "google-sign-in:198.51.100.9"]);
  });

  it("stops at twenty signed-in devices", async () => {
    for (let i = 0; i < 20; i++) expect((await signIn(await signed(h, ))).status).toBe(201);
    const res = await signIn(await signed(h, ));
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("too_many_devices");
  });
});

describe("the one-time nonce", () => {
  const nonceRequest = (harness: ApiHarness = h): Promise<Response> =>
    harness.raw("/api/auth/google", { headers: { "cf-connecting-ip": "203.0.113.7" } });

  it("hands out a random nonce that is stored only as a hash and expires in five minutes", async () => {
    const res = await nonceRequest();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    const body = await res.json<{ nonce: string; expiresAt: string }>();
    expect(body.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const ttl = Date.parse(body.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(4 * 60_000);
    expect(ttl).toBeLessThanOrEqual(5 * 60_000);
    const rows = await env.DB.prepare("SELECT nonce_hash FROM google_nonces").all<{ nonce_hash: string }>();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0]?.nonce_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows.results)).not.toContain(body.nonce);
    expect((await (await nonceRequest()).json<{ nonce: string }>()).nonce).not.toBe(body.nonce);
  });

  it("signs in once with the nonce, and the same token cannot be sent again", async () => {
    const token = await signed(h);
    expect(await nonceCount()).toBe(1);
    expect((await signIn(token)).status).toBe(201);
    expect(await nonceCount()).toBe(0);
    const replay = await signIn(token);
    expect(replay.status).toBe(401);
    expect(await errorCode(replay)).toBe("google_nonce_invalid");
    expect(await deviceCount()).toBe(1);
  });

  it("refuses a token with no nonce claim", async () => {
    const res = await signIn(await h.google.sign());
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe("google_nonce_invalid");
    expect(await deviceCount()).toBe(0);
  });

  it("refuses a nonce the server never issued, and a malformed or non-string one", async () => {
    await nonceRequest();
    for (const nonce of ["A".repeat(43), "short", 42, ""]) {
      const res = await signIn(await h.google.sign({ nonce }));
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe("google_nonce_invalid");
    }
    expect(await deviceCount()).toBe(0);
    expect(await nonceCount()).toBe(1);
  });

  it("refuses an expired nonce and removes it", async () => {
    const token = await signed(h);
    await env.DB.prepare("UPDATE google_nonces SET expires_at = ?1").bind(new Date(Date.now() - 1000).toISOString()).run();
    const res = await signIn(token);
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe("google_nonce_expired");
    expect(await nonceCount()).toBe(0);
    expect(await deviceCount()).toBe(0);
  });

  it("lets only one of two simultaneous requests with the same token in", async () => {
    const token = await signed(h);
    const [a, b] = await Promise.all([signIn(token), signIn(token)]);
    expect([a.status, b.status].sort()).toEqual([201, 401]);
    expect(await deviceCount()).toBe(1);
  });

  it("does not use a nonce up for a token that fails another check", async () => {
    const wrongUser = await signed(h, { email: "someone@example.test" });
    expect((await signIn(wrongUser)).status).toBe(403);
    expect(await nonceCount()).toBe(1);
  });

  it("sweeps expired nonces when it issues a new one, and stops at the cap", async () => {
    await env.DB.prepare("INSERT INTO google_nonces (nonce_hash, expires_at) VALUES ('old', '2000-01-01T00:00:00.000Z')").run();
    await nonceRequest();
    expect(await nonceCount()).toBe(1);
    const insert = env.DB.prepare("INSERT INTO google_nonces (nonce_hash, expires_at) VALUES (?1, '2999-01-01T00:00:00.000Z')");
    await env.DB.batch(Array.from({ length: 199 }, (_, i) => insert.bind(`live-${i}`)));
    const busy = await nonceRequest();
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("60");
  });

  it("is refused until configured, and rate limited like the sign-in", async () => {
    const unset = await makeHarness({ ...NATIVE_VARS, GOOGLE_SERVER_CLIENT_ID: "" });
    expect((await nonceRequest(unset)).status).toBe(503);
    const seen: string[] = [];
    const harness = await makeHarness({ ...NATIVE_VARS });
    harness.testEnv.AUTH_LIMITER = {
      limit: ({ key }) => {
        seen.push(key);
        return Promise.resolve({ success: seen.length <= 1 });
      },
    };
    expect((await nonceRequest(harness)).status).toBe(200);
    const limited = await nonceRequest(harness);
    expect(limited.status).toBe(429);
    expect(seen).toEqual(["google-sign-in:203.0.113.7", "google-sign-in:203.0.113.7"]);
  });
});

describe("the app session afterwards", () => {
  it("signs out by revoking itself: the session and its calling tokens stop at once", async () => {
    const body = await signedIn();
    const del = await h.device(body.session.token, `/api/devices/${body.session.device.id}`, { method: "DELETE" });
    expect(del.status).toBe(204);
    expect(await deviceCount()).toBe(0);
    for (const [path, method] of [["/api/session", "GET"], ["/api/calling/token", "POST"]] as const) {
      const res = await h.device(body.session.token, path, { method });
      expect(res.status, path).toBe(401);
    }
    expect(h.fetchCalls).toHaveLength(0);
  });

  it("is revoked from the Hub in a browser the same way", async () => {
    const body = await signedIn();
    expect((await h.owner(`/api/devices/${body.session.device.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await h.device(body.session.token, "/api/calling/token", { method: "POST" })).status).toBe(401);
  });

  it("cannot create other sessions or revoke other devices", async () => {
    const first = await signedIn();
    const second = await signedIn();
    expect((await h.device(first.session.token, "/api/devices", { method: "POST", body: JSON.stringify({ name: "x" }) })).status).toBe(403);
    expect((await h.device(first.session.token, `/api/devices/${second.session.device.id}`, { method: "DELETE" })).status).toBe(403);
  });

  it("gets a clear answer when Telnyx will not mint a calling token, and when calling is not set up", async () => {
    const body = await signedIn();
    h.tokenResponse = () => new Response("nope", { status: 500 });
    const failed = await h.device(body.session.token, "/api/calling/token", { method: "POST" });
    expect(failed.status).toBe(502);
    expect(await errorCode(failed)).toBe("calling_unavailable");

    const unset = await makeHarness({ ...NATIVE_VARS, WEBRTC_CREDENTIAL_ID: "", BUSINESS_NUMBER: "555-0142" });
    const other = await signedIn(unset);
    expect(other.calling.configured).toBe(false);
    expect(other.businessNumber).toBeNull();
    const notConfigured = await unset.device(other.session.token, "/api/calling/token", { method: "POST" });
    expect(notConfigured.status).toBe(503);
    expect(await errorCode(notConfigured)).toBe("calling_not_configured");
  });
});

describe("verifyGoogleIdToken", () => {
  it("says the keys were unavailable, not that the token was bad, when Google cannot be reached", async () => {
    const config = readGoogleConfig({ GOOGLE_SERVER_CLIENT_ID: GOOGLE_SERVER_CLIENT, GOOGLE_ANDROID_CLIENT_ID: GOOGLE_ANDROID_CLIENT, OWNER_EMAIL: OWNER }, () => {
      throw new errors.JWKSTimeout();
    });
    const keys = await makeGoogleKeys();
    expect(await verifyGoogleIdToken(await keys.sign(), config)).toEqual({ ok: false, reason: "keys_unavailable" });
    const offline = readGoogleConfig({ GOOGLE_SERVER_CLIENT_ID: GOOGLE_SERVER_CLIENT, GOOGLE_ANDROID_CLIENT_ID: GOOGLE_ANDROID_CLIENT, OWNER_EMAIL: OWNER }, () => {
      throw new TypeError("fetch failed");
    });
    expect(await verifyGoogleIdToken(await keys.sign(), offline)).toEqual({ ok: false, reason: "keys_unavailable" });
  });

  it("refuses a token that is too long without parsing it", async () => {
    const config = readGoogleConfig({ GOOGLE_SERVER_CLIENT_ID: GOOGLE_SERVER_CLIENT, GOOGLE_ANDROID_CLIENT_ID: GOOGLE_ANDROID_CLIENT, OWNER_EMAIL: OWNER }, () => {
      throw new Error("must not be called");
    });
    expect(await verifyGoogleIdToken("a".repeat(5000), config)).toEqual({ ok: false, reason: "invalid" });
  });
});
