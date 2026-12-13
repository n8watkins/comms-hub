// Phone notifications (src/push): the service account's access token, the FCM payload, once-only sending,
// the missing secret, cleanup of unregistered ids, the app's token route and the unread counts.
// The service account key is a throwaway RSA key generated here; nothing reaches Google.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDevice } from "../src/api/devices";
import { accessToken, forgetAccessToken, parseServiceAccount, signAssertion, TOKEN_REFRESH_MARGIN_MS, type ServiceAccount } from "../src/push/fcm";
import { notifyOwner, type PushDeps } from "../src/push/notify";
import { makeHarness, seedCall } from "./api-helpers";
import { callEvent, FakeTelnyx, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, TEST_HEALTH_TOKEN, type TestKeys } from "./helpers";

const PROJECT = "demo-test-project";
const CLIENT_EMAIL = "push-test@demo-test-project.iam.example.test";

function pem(der: ArrayBuffer): string {
  let bin = "";
  for (const b of new Uint8Array(der)) bin += String.fromCharCode(b);
  const lines = btoa(bin).match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

interface TestAccount {
  json: string;
  publicKey: CryptoKey;
}

async function makeAccount(): Promise<TestAccount> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const privateKey = pem((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  const json = JSON.stringify({ type: "service_account", project_id: PROJECT, private_key_id: "test-key-id", private_key: privateKey, client_email: CLIENT_EMAIL });
  return { json, publicKey: pair.publicKey };
}

function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

const decodeJson = (part: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(fromBase64Url(part))) as Record<string, unknown>;

interface FcmSend {
  url: string;
  authorization: string | null;
  body: { message: { token: string; data: Record<string, string>; android: Record<string, unknown> } };
}

/** Google's token endpoint and FCM, faked: checks the assertion's signature and records every send. */
class FakeGoogleFcm {
  tokenRequests = 0;
  readonly sends: FcmSend[] = [];
  /** What FCM answers for a device id. */
  answer: (token: string) => { status: number; body?: unknown } = () => ({ status: 200, body: { name: `projects/${PROJECT}/messages/1` } });
  tokenStatus = 200;

  constructor(private readonly publicKey: CryptoKey) {}

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://oauth2.googleapis.com/token") {
      this.tokenRequests += 1;
      const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      const [header = "", claims = "", signature = ""] = (form.get("assertion") ?? "").split(".");
      const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", this.publicKey, fromBase64Url(signature), new TextEncoder().encode(`${header}.${claims}`));
      if (!valid || this.tokenStatus !== 200) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: valid ? this.tokenStatus : 400 });
      return Response.json({ access_token: `test-access-${this.tokenRequests}`, expires_in: 3600, token_type: "Bearer" });
    }
    if (url === `https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as FcmSend["body"];
      this.sends.push({ url, authorization: new Headers(init?.headers).get("authorization"), body });
      const answer = this.answer(body.message.token);
      return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
    }
    return new Response("unexpected url", { status: 599 });
  };
}

const PHONE_A = "fcm-test-token-phone-a-0000000000";
const PHONE_B = "fcm-test-token-phone-b-0000000000";

async function addPhone(name: string, pushToken: string | null): Promise<string> {
  const created = await createDevice(env.DB, name);
  if (!created.ok) throw new Error("no device");
  if (pushToken) await env.DB.prepare("UPDATE device_tokens SET push_token = ?2 WHERE id = ?1").bind(created.device.id, pushToken).run();
  return created.device.id;
}

let account: TestAccount;
let google: FakeGoogleFcm;
const logs: Array<{ event: string; data?: Record<string, unknown> }> = [];

/** `null`: the secret is not set. */
function deps(serviceAccount: string | null = account.json): PushDeps {
  return { db: env.DB, serviceAccount: serviceAccount ?? undefined, fetch: google.fetch, log: (event, data) => logs.push({ event, data }) };
}

beforeEach(async () => {
  await resetDb();
  forgetAccessToken();
  logs.length = 0;
  account = await makeAccount();
  google = new FakeGoogleFcm(account.publicKey);
});

describe("the service account and its access token", () => {
  it("reads the three fields it needs and refuses anything unusable", () => {
    expect(parseServiceAccount(account.json)).toMatchObject({ clientEmail: CLIENT_EMAIL, projectId: PROJECT });
    // The key is stored as Google downloads it: pretty-printed over several lines.
    expect(parseServiceAccount(JSON.stringify(JSON.parse(account.json), null, 2))).toMatchObject({ clientEmail: CLIENT_EMAIL, projectId: PROJECT });
    expect(parseServiceAccount(undefined)).toBeNull();
    expect(parseServiceAccount("  ")).toBeNull();
    expect(parseServiceAccount("not json")).toBeNull();
    expect(parseServiceAccount(JSON.stringify({ client_email: CLIENT_EMAIL, project_id: PROJECT }))).toBeNull();
    expect(parseServiceAccount(JSON.stringify({ ...(JSON.parse(account.json) as object), project_id: "Bad Project!" }))).toBeNull();
  });

  it("signs an RS256 assertion for the messaging scope that the account's public key verifies", async () => {
    const sa = parseServiceAccount(account.json) as ServiceAccount;
    const now = Date.UTC(2026, 11, 12, 10, 0, 0);
    const jwt = await signAssertion(sa, now);
    const [header = "", claims = "", signature = ""] = jwt.split(".");
    expect(decodeJson(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodeJson(claims)).toEqual({
      iss: CLIENT_EMAIL,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now / 1000,
      exp: now / 1000 + 3600,
    });
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", account.publicKey, fromBase64Url(signature), new TextEncoder().encode(`${header}.${claims}`))).toBe(true);
  });

  it("keeps the access token in memory until shortly before it expires", async () => {
    const sa = parseServiceAccount(account.json) as ServiceAccount;
    const start = Date.UTC(2026, 11, 12, 10, 0, 0);
    expect(await accessToken(sa, google.fetch, start)).toBe("test-access-1");
    expect(await accessToken(sa, google.fetch, start + 30 * 60 * 1000)).toBe("test-access-1");
    expect(google.tokenRequests).toBe(1);
    // Inside the refresh margin: a new one.
    expect(await accessToken(sa, google.fetch, start + 3600 * 1000 - TOKEN_REFRESH_MARGIN_MS + 1)).toBe("test-access-2");
    expect(google.tokenRequests).toBe(2);
  });

  it("does not send when Google refuses the account, and releases the claim", async () => {
    await addPhone("Test phone", PHONE_A);
    google.tokenStatus = 401;
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("failed");
    expect(google.sends).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM push_sends").first<number>("n")).toBe(0);
    for (const entry of logs) expect(JSON.stringify(entry)).not.toContain("PRIVATE KEY");
  });
});

describe("notifyOwner", () => {
  it("sends a data message with a type and ids only, high priority, to every registered phone", async () => {
    await addPhone("Phone A", PHONE_A);
    await addPhone("Phone B", PHONE_B);
    await addPhone("Not registered", null);
    expect(await notifyOwner(deps(), { type: "meeting_hold", bookingId: "b1", callId: "sess-1" })).toBe("sent");
    expect(google.sends.map((s) => s.body.message.token).sort()).toEqual([PHONE_A, PHONE_B]);
    for (const send of google.sends) {
      expect(send.authorization).toBe("Bearer test-access-1");
      expect(send.body).toEqual({
        message: { token: send.body.message.token, data: { hub_event: "meeting_hold", call_id: "sess-1", booking_id: "b1" }, android: { priority: "HIGH", ttl: "86400s" } },
      });
    }
    // One access token for both sends.
    expect(google.tokenRequests).toBe(1);
  });

  it("sends message and voicemail events with the call id alone", async () => {
    await addPhone("Phone A", PHONE_A);
    await notifyOwner(deps(), { type: "message", callId: "sess-1" });
    await notifyOwner(deps(), { type: "voicemail", callId: "sess-2" });
    expect(google.sends.map((s) => s.body.message.data)).toEqual([
      { hub_event: "message", call_id: "sess-1" },
      { hub_event: "voicemail", call_id: "sess-2" },
    ]);
  });

  it("notifies once per event, also when the same event comes again", async () => {
    await addPhone("Phone A", PHONE_A);
    const event = { type: "voicemail", callId: "sess-1" } as const;
    expect(await notifyOwner(deps(), event)).toBe("sent");
    expect(await notifyOwner(deps(), event)).toBe("duplicate");
    expect(await Promise.all([notifyOwner(deps(), { type: "message", callId: "sess-9" }), notifyOwner(deps(), { type: "message", callId: "sess-9" })])).toEqual(
      expect.arrayContaining(["sent", "duplicate"]),
    );
    expect(google.sends).toHaveLength(2);
  });

  it("sends nothing and claims nothing without the service account", async () => {
    await addPhone("Phone A", PHONE_A);
    expect(await notifyOwner(deps(null), { type: "message", callId: "sess-1" })).toBe("no_config");
    expect(await notifyOwner(deps(""), { type: "message", callId: "sess-1" })).toBe("no_config");
    expect(await notifyOwner(deps("{not json"), { type: "message", callId: "sess-1" })).toBe("no_config");
    expect(google.tokenRequests).toBe(0);
    expect(google.sends).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM push_sends").first<number>("n")).toBe(0);
    // Set up later, the same event still goes out.
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("sent");
  });

  it("removes an id FCM says is unregistered, and keeps the others", async () => {
    const a = await addPhone("Phone A", PHONE_A);
    const b = await addPhone("Phone B", PHONE_B);
    google.answer = (token) =>
      token === PHONE_A
        ? { status: 404, body: { error: { code: 404, status: "NOT_FOUND", details: [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode: "UNREGISTERED" }] } } }
        : { status: 200, body: {} };
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("sent");
    const rows = await env.DB.prepare("SELECT id, push_token FROM device_tokens").all<{ id: string; push_token: string | null }>();
    expect(rows.results.find((r) => r.id === a)?.push_token).toBeNull();
    expect(rows.results.find((r) => r.id === b)?.push_token).toBe(PHONE_B);
    expect(logs.some((l) => l.event === "push_token_removed" && l.data?.device === a)).toBe(true);
    // The next event goes to the remaining phone only.
    await notifyOwner(deps(), { type: "message", callId: "sess-2" });
    expect(google.sends.slice(2).map((s) => s.body.message.token)).toEqual([PHONE_B]);
  });

  it("also removes an id from another Firebase project (SENDER_ID_MISMATCH)", async () => {
    const a = await addPhone("Phone A", PHONE_A);
    google.answer = () => ({ status: 403, body: { error: { code: 403, details: [{ errorCode: "SENDER_ID_MISMATCH" }] } } });
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("no_devices");
    expect(await env.DB.prepare("SELECT push_token FROM device_tokens WHERE id = ?1").bind(a).first<string | null>("push_token")).toBeNull();
  });

  it("releases the claim when FCM fails for every phone, so a redelivery tries again", async () => {
    await addPhone("Phone A", PHONE_A);
    google.answer = () => ({ status: 503, body: { error: { code: 503, status: "UNAVAILABLE" } } });
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("failed");
    expect(await env.DB.prepare("SELECT push_token FROM device_tokens").first<string>("push_token")).toBe(PHONE_A);
    google.answer = () => ({ status: 200, body: {} });
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("sent");
    expect(google.sends).toHaveLength(2);
  });

  it("retakes a claim abandoned for more than two minutes", async () => {
    await addPhone("Phone A", PHONE_A);
    await env.DB.prepare("INSERT INTO push_sends (event_key, claimed_at) VALUES ('message:sess-1', ?1)").bind(new Date(Date.now() - 3 * 60 * 1000).toISOString()).run();
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-1" })).toBe("sent");
    await env.DB.prepare("INSERT INTO push_sends (event_key, claimed_at) VALUES ('message:sess-2', ?1)").bind(new Date().toISOString()).run();
    expect(await notifyOwner(deps(), { type: "message", callId: "sess-2" })).toBe("duplicate");
  });
});

describe("where the emails are sent", () => {
  let keys: TestKeys;
  let testEnv: Env;
  let worker: ReturnType<typeof makeWorker>;

  beforeEach(async () => {
    keys = await makeKeys();
    testEnv = makeEnv(keys, [], {}, { FCM_SERVICE_ACCOUNT: account.json });
    worker = makeWorker(new FakeTelnyx(), { pushFetch: google.fetch });
    await addPhone("Phone A", PHONE_A);
  });

  const insight = (conversationId: string) =>
    JSON.stringify({
      record_type: "event",
      event_type: "conversation_insight_result",
      payload: {
        conversation_id: conversationId,
        status: "completed",
        insight_group_id: "g1",
        results: [{ insight_id: "i1", result: JSON.stringify({ caller_name: "Alex Example", caller_type: "recruiter", reason: "A role", is_spam: false }) }],
        metadata: {},
      },
    });

  async function addCall(id: string, conversationId: string, controlId: string, said: boolean): Promise<void> {
    const at = new Date(Date.now() - 60_000).toISOString();
    await env.DB.prepare(
      `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, received_at, screening, route, conversation_id, updated_at)
       VALUES (?1, ?2, '+15555550100', '+15555550199', ?3, 'clear', 'assistant', ?4, ?3)`,
    )
      .bind(id, controlId, at, conversationId)
      .run();
    await env.DB.prepare("INSERT INTO transcript_messages (call_session_id, seq, role, content, sent_at) VALUES (?1, 0, 'assistant', 'Hello', ?2)").bind(id, at).run();
    if (said) await env.DB.prepare("INSERT INTO transcript_messages (call_session_id, seq, role, content, sent_at) VALUES (?1, 1, 'user', 'Hi there', ?2)").bind(id, at).run();
  }

  const postInsight = async (conversationId: string) => worker.fetch(await signedRequest(keys, "/telnyx/insight", insight(conversationId)), testEnv);

  it("a receptionist call where the caller spoke notifies a message and its waiting hold, once", async () => {
    await addCall("sess-1", "conv-1", "cc-1", true);
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    await env.DB.prepare(
      `INSERT INTO bookings (id, status, kind, starts_at, ends_at, caller_number, call_control_id, guest_name, reason, created_at, expires_at)
       VALUES ('b1', 'pending', 'call', ?1, ?1, '+15555550100', 'cc-1', 'Alex Example', 'A role', ?2, ?1)`,
    )
      .bind(soon, new Date().toISOString())
      .run();
    expect((await postInsight("conv-1")).status).toBe(200);
    expect(google.sends.map((s) => s.body.message.data)).toEqual([
      { hub_event: "message", call_id: "sess-1" },
      { hub_event: "meeting_hold", call_id: "sess-1", booking_id: "b1" },
    ]);
    // Telnyx delivers the same insight again: nothing more.
    await postInsight("conv-1");
    expect(google.sends).toHaveLength(2);
  });

  it("a call where nobody spoke notifies nothing", async () => {
    await addCall("sess-2", "conv-2", "cc-2", false);
    expect((await postInsight("conv-2")).status).toBe(200);
    expect(google.sends).toHaveLength(0);
  });

  it("notifies even when the email is sent with the daily list instead", async () => {
    testEnv = { ...testEnv, CALL_EMAILS: "daily" };
    await addCall("sess-3", "conv-3", "cc-3", true);
    expect(await (await postInsight("conv-3")).text()).toBe("deferred");
    expect(google.sends.map((s) => s.body.message.data.hub_event)).toEqual(["message"]);
  });

  it("a saved voicemail of two seconds or more notifies once; a shorter one does not", async () => {
    const state = btoa(JSON.stringify({ c: "v3:cc-1", s: "record" }));
    const saved = (session: string, endedAt: string) =>
      callEvent("call.recording.saved", {
        call_session_id: session,
        client_state: state,
        recording_id: `rec-${session}`,
        recording_started_at: "2026-12-01T10:00:08.000Z",
        recording_ended_at: endedAt,
        recording_urls: { mp3: "https://rec.example.test/1.mp3" },
      });
    const send = async (event: unknown) => worker.fetch(await signedRequest(keys, "/telnyx/events", event), testEnv);
    expect((await send(saved("sess-v", "2026-12-01T10:00:38.000Z"))).status).toBe(200);
    expect((await send(saved("sess-v", "2026-12-01T10:00:38.000Z"))).status).toBe(200);
    expect((await send(saved("sess-short", "2026-12-01T10:00:09.000Z"))).status).toBe(200);
    expect(google.sends.map((s) => s.body.message.data)).toEqual([{ hub_event: "voicemail", call_id: "sess-v" }]);
  });
});

describe("GET /health/deep push_config", () => {
  it("reports the missing secret without failing overall health, and true once it is set", async () => {
    const worker = makeWorker(new FakeTelnyx());
    const base = makeEnv(await makeKeys(), []);
    const deep = (e: Env) => worker.fetch(new Request("https://hub.example.test/health/deep", { headers: { authorization: `Bearer ${TEST_HEALTH_TOKEN}` } }), e);
    const without = await deep(base);
    expect(without.status).toBe(200);
    const body = await without.json<{ ok: boolean; checks: Record<string, boolean> }>();
    expect(body).toMatchObject({ ok: true, checks: { push_config: false } });
    const withSecret = await deep({ ...base, FCM_SERVICE_ACCOUNT: account.json });
    const text = await withSecret.text();
    expect(JSON.parse(text)).toMatchObject({ ok: true, checks: { push_config: true } });
    expect(text).not.toContain("PRIVATE KEY");
    expect(text).not.toContain(CLIENT_EMAIL);
  });
});

describe("the app's routes", () => {
  it("PUT /api/push/token stores this phone's id, moves it from another row, and DELETE clears it", async () => {
    const h = await makeHarness();
    const first = await createDevice(env.DB, "Old sign-in");
    const second = await createDevice(env.DB, "Phone");
    if (!first.ok || !second.ok) throw new Error("no device");
    const put = (token: string, body: unknown) =>
      h.device(token, "/api/push/token", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await put(first.token, { token: PHONE_A })).status).toBe(204);
    expect((await put(second.token, { token: PHONE_A })).status).toBe(204);
    const rows = await env.DB.prepare("SELECT id, push_token, push_token_at FROM device_tokens").all<{ id: string; push_token: string | null; push_token_at: string | null }>();
    expect(rows.results.find((r) => r.id === first.device.id)?.push_token).toBeNull();
    expect(rows.results.find((r) => r.id === second.device.id)).toMatchObject({ push_token: PHONE_A });
    expect(rows.results.find((r) => r.id === second.device.id)?.push_token_at).not.toBeNull();

    expect((await put(second.token, { token: "short" })).status).toBe(400);
    expect((await put(second.token, { token: "has spaces in it, which no FCM id has" })).status).toBe(400);
    expect((await put(second.token, {})).status).toBe(400);
    expect((await h.device(second.token, "/api/push/token")).status).toBe(405);
    expect((await h.device(second.token, "/api/push/other", { method: "PUT" })).status).toBe(404);
    // The browser session has no phone to notify.
    expect((await h.owner("/api/push/token", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: PHONE_B }) })).status).toBe(403);
    // Without a session: 401, as every route.
    expect((await h.raw("/api/push/token", { method: "PUT", body: JSON.stringify({ token: PHONE_B }) })).status).toBe(401);

    expect((await h.device(second.token, "/api/push/token", { method: "DELETE" })).status).toBe(204);
    expect(await env.DB.prepare("SELECT push_token FROM device_tokens WHERE id = ?1").bind(second.device.id).first<string | null>("push_token")).toBeNull();
  });

  it("GET /api/counts counts unread messages and holds waiting", async () => {
    const h = await makeHarness();
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    // Two unread messages: a conversation where the caller spoke and a recorded voicemail.
    await seedCall({ id: "m1", route: "assistant", receivedAt: at(5), transcript: [["assistant", "Hello"], ["user", "Hi"]] });
    await seedCall({ id: "v1", route: "voicemail", receivedAt: at(6), recording: "stored" });
    // Not counted: read, silent, a missed call without a recording, a call the owner answered.
    await seedCall({ id: "m2", route: "assistant", receivedAt: at(7), transcript: [["user", "Hi"]] });
    await env.DB.prepare("UPDATE calls SET seen_at = ?2 WHERE call_session_id = ?1").bind("m2", at(1)).run();
    await seedCall({ id: "s1", route: "assistant", receivedAt: at(8), transcript: [["assistant", "Hello?"]] });
    await seedCall({ id: "x1", route: "voicemail", receivedAt: at(9) });
    await seedCall({ id: "h1", route: "human", receivedAt: at(10) });
    for (const [id, status] of [["b1", "pending"], ["b2", "confirming"], ["b3", "confirmed"], ["b4", "declined"]] as const) {
      await env.DB.prepare(
        `INSERT INTO bookings (id, status, kind, starts_at, ends_at, guest_name, reason, created_at) VALUES (?1, ?2, 'call', ?3, ?3, 'Sam', 'x', ?3)`,
      )
        .bind(id, status, new Date(Date.now() + 86_400_000).toISOString())
        .run();
    }
    const created = await createDevice(env.DB, "Phone");
    if (!created.ok) throw new Error("no device");
    const res = await h.device(created.token, "/api/counts");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // Texts are counted only while TEXTING is on (test/texting.test.ts); it is off here.
    expect(await res.json()).toEqual({ counts: { messages: 2, meetings: 2, texts: 0 } });
    // Reading a message lowers the count.
    expect((await h.device(created.token, "/api/calls/m1/seen", { method: "POST" })).status).toBe(204);
    expect(await (await h.device(created.token, "/api/counts")).json()).toEqual({ counts: { messages: 1, meetings: 2, texts: 0 } });
    expect((await h.device(created.token, "/api/counts", { method: "POST" })).status).toBe(405);
    expect((await h.raw("/api/counts")).status).toBe(401);
  });
});
