import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorker } from "../src/index";
import { buildGoogleLink, signLink, verifyGoogleLink } from "../src/links";
import { createGoogleClient, GoogleError } from "../src/google/client";
import { createTelnyxClient } from "../src/telnyx";
import { FakeGoogle } from "./googlefake";
import { FakeTelnyx, makeEnv, makeKeys, resetDb, tamperSignature, TEST_LINK_SECRET } from "./helpers";
import { createHmac } from "node:crypto";

const ORIGIN = "https://hub.example.test";
let google: FakeGoogle;
let testEnv: Env;
let worker: ReturnType<typeof createWorker>;

beforeEach(async () => {
  await resetDb();
  google = new FakeGoogle();
  worker = createWorker({
    makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: new FakeTelnyx().fetch }),
    makeGoogle: () => google.client(),
    oauthFetch: google.fetch,
  });
  testEnv = makeEnv(await makeKeys(), [], {}, { GOOGLE_CLIENT_ID: "client-id.example.test", GOOGLE_CLIENT_SECRET: "client-secret" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Google links", () => {
  it("match the script that makes the connect link, and are bound to their action", async () => {
    const exp = 1_900_000_000;
    const sig = createHmac("sha256", TEST_LINK_SECRET).update(`google:connect\nowner\n${exp}`).digest("base64url");
    expect(sig).toBe("vua72uctsmSrr1-Q010JvVKYxR5tAmj_JCpTzw4rGt8");
    expect(await verifyGoogleLink(TEST_LINK_SECRET, "connect", "owner", exp, sig, exp - 10)).toBe("ok");
    expect(await verifyGoogleLink(TEST_LINK_SECRET, "confirm", "owner", exp, sig, exp - 10)).toBe("invalid");
    expect(await verifyGoogleLink(TEST_LINK_SECRET, "connect", "owner", exp, sig, exp + 10)).toBe("expired");
    // A block link signature is never valid as a Google link.
    const block = (await signLink(TEST_LINK_SECRET, "block", "+15555550100", exp))!;
    expect(await verifyGoogleLink(TEST_LINK_SECRET, "connect", "owner", exp, block, exp - 10)).toBe("invalid");
    expect(await buildGoogleLink(ORIGIN, "short", "connect", "owner", 60)).toBeNull();
    expect(await buildGoogleLink(ORIGIN, TEST_LINK_SECRET, "confirm", "bad id!", 60)).toBeNull();
  });
});

describe("the Google client", () => {
  const options = () => ({ clientId: "id", clientSecret: "secret", refreshToken: "rt", fetch: google.fetch, cache: { current: null } });

  it("fetches an access token when needed, keeps it in memory, and fetches a new one when it expires", async () => {
    let now = 1_000_000;
    const client = createGoogleClient({ ...options(), now: () => now });
    await client.json("GET", "https://people.googleapis.com/v1/contactGroups");
    await client.json("GET", "https://people.googleapis.com/v1/contactGroups");
    expect(google.tokenRequests).toBe(1);
    now += 3_600_000;
    await client.json("GET", "https://people.googleapis.com/v1/contactGroups");
    expect(google.tokenRequests).toBe(2);
  });

  it("reports a revoked refresh token as one that needs a new consent, without leaking secrets", async () => {
    google.refreshFails = 400;
    const error = await createGoogleClient(options()).json("GET", "https://people.googleapis.com/v1/contactGroups").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleError);
    expect((error as GoogleError).needsReconnect).toBe(true);
    expect(String((error as GoogleError).message)).not.toMatch(/secret|rt\b/);
  });

  it("gives up after its timeout instead of hanging", async () => {
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError"))));
    const error = await createGoogleClient({ ...options(), fetch: hang, timeoutMs: 50 }).json("GET", "https://people.googleapis.com/v1/contactGroups").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleError);
    expect((error as GoogleError).status).toBeNull();
  });

  it("turns a network failure and an API error into GoogleError", async () => {
    const down: typeof fetch = () => Promise.reject(new TypeError("offline"));
    await expect(createGoogleClient({ ...options(), fetch: down }).json("GET", "https://people.googleapis.com/v1/x")).rejects.toBeInstanceOf(GoogleError);
    google.freeBusyFails = true;
    await expect(createGoogleClient(options()).json("POST", "https://www.googleapis.com/calendar/v3/freeBusy", {})).rejects.toMatchObject({ status: 500 });
  });
});

async function connectLink(ttl = 3600): Promise<URL> {
  return new URL((await buildGoogleLink(ORIGIN, TEST_LINK_SECRET, "connect", "owner", ttl))!);
}

async function startFlow(): Promise<{ state: string; cookie: string; location: URL }> {
  const res = await worker.fetch(new Request(await connectLink()), testEnv);
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location")!);
  const cookie = res.headers.get("set-cookie")!;
  return { state: location.searchParams.get("state")!, cookie: cookie.split(";")[0]!, location };
}

const callback = (state: string, cookie: string | null, code = "good-code"): Promise<Response> =>
  worker.fetch(new Request(`${ORIGIN}/google/callback?code=${code}&state=${state}`, { headers: cookie ? { cookie } : {} }), testEnv);

describe("the one-time consent flow", () => {
  it("redirects to Google with offline access, the narrow scopes, PKCE and a state bound to the browser", async () => {
    const { location, cookie, state } = await startFlow();
    expect(location.origin + location.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const q = location.searchParams;
    expect(q.get("client_id")).toBe("client-id.example.test");
    expect(q.get("redirect_uri")).toBe(`${ORIGIN}/google/callback`);
    expect(q.get("response_type")).toBe("code");
    expect(q.get("access_type")).toBe("offline");
    expect(q.get("prompt")).toBe("consent");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("scope")!.split(" ")).toEqual([
      "https://www.googleapis.com/auth/contacts",
      "https://www.googleapis.com/auth/calendar.freebusy",
      "https://www.googleapis.com/auth/calendar.events.owned",
    ]);
    expect(cookie).toBe(`g_state=${state}`);
    expect(state.length).toBeGreaterThanOrEqual(30);
  });

  it("refuses a connect link that is invalid, expired or made for another action", async () => {
    const good = await connectLink();
    expect((await worker.fetch(new Request(tamperSignature(good.href)), testEnv)).status).toBe(400);
    const old = new URL((await buildGoogleLink(ORIGIN, TEST_LINK_SECRET, "connect", "owner", 10, Math.floor(Date.now() / 1000) - 100))!);
    expect((await worker.fetch(new Request(old), testEnv)).status).toBe(400);
    const other = new URL((await buildGoogleLink(ORIGIN, TEST_LINK_SECRET, "confirm", "owner", 3600))!.replace("/confirm/", "/connect/"));
    expect((await worker.fetch(new Request(other), testEnv)).status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_states").first("n")).toBe(0);
  });

  it("says plainly when the Google client is not set on the Worker", async () => {
    testEnv = makeEnv(await makeKeys(), [], {}, { GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined });
    expect((await worker.fetch(new Request(await connectLink()), testEnv)).status).toBe(503);
  });

  it("shows the refresh token once on a no-store page with a copy button, and never logs it", async () => {
    const logs = vi.spyOn(console, "log");
    const { state, cookie } = await startFlow();
    const res = await callback(state, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toMatch(/script-src 'nonce-[^']+'/);
    expect(csp).toContain("default-src 'none'");
    const html = await res.text();
    expect(html).toContain("rt-fake-refresh-token");
    expect(html).toContain('id="copy"');
    expect(html).toContain("pass-env set comms-hub/GOOGLE_REFRESH_TOKEN");
    expect(html).not.toContain("not everything was allowed");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    // The code was exchanged with the PKCE verifier and the same redirect URI.
    expect(google.lastCodeBody?.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(google.lastCodeBody?.get("redirect_uri")).toBe(`${ORIGIN}/google/callback`);
    for (const call of logs.mock.calls) expect(JSON.stringify(call)).not.toContain("rt-fake-refresh-token");
    // The Worker stores nothing: the state row is gone and a second visit is refused.
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth_states").first("n")).toBe(0);
    const again = await callback(state, cookie);
    expect(again.status).toBe(400);
    expect(await again.text()).not.toContain("rt-fake-refresh-token");
  });

  it("refuses a callback from another browser, with an unknown state, or with a declined consent", async () => {
    const { state, cookie } = await startFlow();
    expect((await callback(state, null)).status).toBe(400);
    expect((await callback(state, "g_state=something-else")).status).toBe(400);
    expect((await callback("unknown-state", "g_state=unknown-state")).status).toBe(400);
    const denied = await worker.fetch(new Request(`${ORIGIN}/google/callback?error=access_denied&state=${state}`, { headers: { cookie } }), testEnv);
    expect(denied.status).toBe(400);
    expect(await denied.text()).toContain("declined");
    expect(google.lastCodeBody).toBeNull();
  });

  it("refuses an expired state", async () => {
    const { state, cookie } = await startFlow();
    await env.DB.prepare("UPDATE oauth_states SET expires_at = '2020-01-01T00:00:00.000Z'").run();
    expect((await callback(state, cookie)).status).toBe(400);
  });

  it("warns when a scope was not granted, and when Google sends no refresh token", async () => {
    let flow = await startFlow();
    google.codeResponse = { ...google.codeResponse, scope: "https://www.googleapis.com/auth/contacts" };
    const partial = await (await callback(flow.state, flow.cookie)).text();
    expect(partial).toContain("Missing: calendar.freebusy, calendar.events.owned");
    flow = await startFlow();
    google.codeResponse = { access_token: "x", expires_in: 3600, scope: "" };
    const none = await callback(flow.state, flow.cookie);
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("did not return a refresh token");
  });

  it("does not show the token when the code is wrong", async () => {
    const { state, cookie } = await startFlow();
    const res = await callback(state, cookie, "bad-code");
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("rt-fake");
  });
});
