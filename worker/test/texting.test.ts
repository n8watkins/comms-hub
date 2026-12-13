// Texting (src/texting, src/api/texts.ts, src/api/people.ts): off means off everywhere; the signed messaging
// webhook; storing a text once; the push; STOP and START; every reason a send is refused; a send that goes
// out once whatever is retried; delivery statuses in any order; conversations, read marks and counts; the
// person history; search; and the nightly backup. Telnyx and Google are faked; nothing leaves the test.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { dumpDatabase } from "../src/backup";
import { createDevice } from "../src/api/devices";
import { createWorker } from "../src/index";
import { forgetAccessToken } from "../src/push/fcm";
import { eventKey, pushData } from "../src/push/notify";
import { createTelnyxClient } from "../src/telnyx";
import { countSegments } from "../src/texting/segments";
import { keywordOf } from "../src/texting/store";
import { AUD, makeAccessKeys, OWNER, seedCall, TEAM, type AccessKeys } from "./api-helpers";
import { FakeTelnyx, makeEnv, makeKeys, resetDb, signedRequest, type TestKeys } from "./helpers";

const ORIGIN = "https://hub.example.test";
const BUSINESS = "+15555550199";
const ALEX = "+15555550123";
const SAM = "+15555550124";
const PROFILE = "4001aaaa-bbbb-cccc-dddd-000000000001";

// -- Fakes ----------------------------------------------------------------------------------------

interface TelnyxSend {
  key: string | null;
  authorization: string | null;
  body: Record<string, unknown>;
}

/** Telnyx's POST /v2/messages, with its idempotency: the same key answers the first answer again. */
class FakeMessaging {
  readonly sends: TelnyxSend[] = [];
  /** What the next send answers; default: accepted with a new id. */
  answer: (send: TelnyxSend) => { status: number; body: unknown } | "network" = () => ({ status: 200, body: { data: { id: `tx-${this.sends.length}`, parts: 1, to: [{ phone_number: ALEX, status: "queued" }] } } });
  private readonly byKey = new Map<string, { status: number; body: unknown }>();

  readonly fetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== "https://api.telnyx.com/v2/messages") return Promise.resolve(new Response("unexpected url", { status: 599 }));
    const headers = new Headers(init?.headers);
    const send: TelnyxSend = {
      key: headers.get("idempotency-key"),
      authorization: headers.get("authorization"),
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
    };
    this.sends.push(send);
    const replay = send.key ? this.byKey.get(send.key) : undefined;
    if (replay) return Promise.resolve(new Response(JSON.stringify(replay.body), { status: replay.status }));
    const answer = this.answer(send);
    if (answer === "network") return Promise.reject(new TypeError("network down"));
    if (answer.status < 300 && send.key) this.byKey.set(send.key, answer);
    return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
  };
}

/** Google's token endpoint and FCM, faked just enough to count pushes. */
class FakeFcm {
  readonly sends: Array<Record<string, string>> = [];
  readonly fetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://oauth2.googleapis.com/token") return Promise.resolve(Response.json({ access_token: "test-access", expires_in: 3600 }));
    if (url.startsWith("https://fcm.googleapis.com/")) {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { message: { data: Record<string, string> } };
      this.sends.push(body.message.data);
      return Promise.resolve(Response.json({ name: "projects/demo/messages/1" }));
    }
    return Promise.resolve(new Response("unexpected url", { status: 599 }));
  };
}

async function serviceAccount(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  let bin = "";
  for (const b of new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer)) bin += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${(btoa(bin).match(/.{1,64}/g) ?? []).join("\n")}\n-----END PRIVATE KEY-----\n`;
  return JSON.stringify({ type: "service_account", project_id: "demo-test-project", private_key_id: "k", private_key: pem, client_email: "push@demo-test-project.iam.example.test" });
}

// -- Harness ----------------------------------------------------------------------------------------

interface Harness {
  keys: TestKeys;
  access: AccessKeys;
  messaging: FakeMessaging;
  fcm: FakeFcm;
  testEnv: Env;
  owner: (path: string, init?: RequestInit) => Promise<Response>;
  webhook: (body: unknown, opts?: { sign?: boolean; ts?: string }) => Promise<Response>;
  send: (to: string, text: string, key?: string | null) => Promise<Response>;
}

let keyCounter = 0;
const newKey = (): string => `key-${Date.now()}-${(keyCounter += 1)}`;

async function harness(vars: Record<string, string> = {}): Promise<Harness> {
  const keys = await makeKeys();
  const access = await makeAccessKeys();
  const messaging = new FakeMessaging();
  const fcm = new FakeFcm();
  const telnyx = new FakeTelnyx();
  const testEnv = makeEnv(keys, [], {}, {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    OWNER_EMAIL: OWNER,
    TEXTING: "on",
    TELNYX_MESSAGING_PROFILE_ID: PROFILE,
    BUSINESS_NUMBER: BUSINESS,
    FCM_SERVICE_ACCOUNT: await serviceAccount(),
    TEXT_DAILY_CAP: "50",
    TEXT_HOURLY_PER_NUMBER_CAP: "10",
    ...vars,
  });
  const worker = createWorker({
    makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: telnyx.fetch }),
    fetch: messaging.fetch,
    accessKeys: access.keys,
    pushFetch: fcm.fetch,
    makeGoogle: () => null,
  });
  const owner = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("cf-access-jwt-assertion", await access.sign());
    if (init.method && init.method !== "GET") headers.set("sec-fetch-site", "same-origin");
    return worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), testEnv);
  };
  return {
    keys,
    access,
    messaging,
    fcm,
    testEnv,
    owner,
    webhook: async (body, opts = {}) => worker.fetch(await signedRequest(keys, "/telnyx/messaging", body, opts), testEnv),
    send: (to, text, key = newKey()) =>
      owner("/api/texts", { method: "POST", headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) }, body: JSON.stringify({ to, text }) }),
  };
}

let eventCounter = 0;
function received(opts: { id?: string; from?: string; to?: string; text?: string; media?: Array<{ content_type: string }>; at?: string; auto?: string } = {}) {
  eventCounter += 1;
  return {
    data: {
      event_type: "message.received",
      id: `evt-${eventCounter}`,
      occurred_at: opts.at ?? "2026-12-13T10:00:00.000Z",
      record_type: "event",
      payload: {
        id: opts.id ?? `in-${eventCounter}`,
        direction: "inbound",
        type: opts.media?.length ? "MMS" : "SMS",
        text: opts.text ?? "Hi, is Tuesday still good?",
        parts: 1,
        from: { phone_number: opts.from ?? ALEX, carrier: "Example Wireless", line_type: "Wireless" },
        to: [{ phone_number: opts.to ?? BUSINESS, status: "webhook_delivered" }],
        media: (opts.media ?? []).map((m, i) => ({ url: `https://media.example.test/${i}`, content_type: m.content_type, size: 1000 })),
        errors: [],
        received_at: opts.at ?? "2026-12-13T10:00:00.000Z",
        messaging_profile_id: PROFILE,
        ...(opts.auto ? { autoresponse_type: opts.auto } : {}),
      },
    },
    meta: { attempt: 1, delivered_to: `${ORIGIN}/telnyx/messaging` },
  };
}

function statusEvent(telnyxId: string, status: string, opts: { at: string; type?: string; errors?: unknown[]; to?: string; from?: string; text?: string } ) {
  eventCounter += 1;
  return {
    data: {
      event_type: opts.type ?? (status === "sent" ? "message.sent" : "message.finalized"),
      id: `evt-${eventCounter}`,
      occurred_at: opts.at,
      record_type: "event",
      payload: {
        id: telnyxId,
        direction: "outbound",
        type: "SMS",
        text: opts.text ?? "On my way",
        parts: 1,
        from: { phone_number: opts.from ?? BUSINESS },
        to: [{ phone_number: opts.to ?? ALEX, status }],
        errors: opts.errors ?? [],
        received_at: "2026-12-13T09:59:00.000Z",
        sent_at: "2026-12-13T09:59:01.000Z",
        completed_at: status === "sent" ? null : opts.at,
      },
    },
    meta: { attempt: 1 },
  };
}

const count = async (sql: string): Promise<number> => (await env.DB.prepare(sql).first<number>("n")) ?? 0;
const textRows = () => count("SELECT COUNT(*) AS n FROM text_messages");

beforeEach(async () => {
  await resetDb();
  forgetAccessToken();
});

async function addPhone(): Promise<void> {
  const created = await createDevice(env.DB, "Pixel test");
  if (!created.ok) throw new Error("no device");
  await env.DB.prepare("UPDATE device_tokens SET push_token = 'fcm-test-token-0000000000000' WHERE id = ?1").bind(created.device.id).run();
}

// -- Off means off ----------------------------------------------------------------------------------

describe("with TEXTING off", () => {
  it("every texting route answers 404 texting_off and nothing can send", async () => {
    const h = await harness({ TEXTING: "off" });
    const routes: Array<[string, RequestInit]> = [
      ["/api/texts", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": newKey() }, body: JSON.stringify({ to: ALEX, text: "Hi" }) }],
      ["/api/texts", { method: "GET" }],
      ["/api/texts/conversations", { method: "GET" }],
      [`/api/texts/conversations/${encodeURIComponent(ALEX)}`, { method: "GET" }],
      [`/api/texts/conversations/${encodeURIComponent(ALEX)}/read`, { method: "POST" }],
      ["/api/texts/t_00000000000000000000000000000000", { method: "GET" }],
    ];
    for (const [path, init] of routes) {
      const res = await h.owner(path, init);
      expect([path, res.status, ((await res.json<unknown>()) as { error: { code: string } }).error.code]).toEqual([path, 404, "texting_off"]);
    }
    expect(h.messaging.sends).toHaveLength(0);
  });

  it("any value but on is off", async () => {
    for (const value of ["", "On ", "yes", "true", "1", "off"]) {
      const h = await harness({ TEXTING: value });
      const on = value.trim().toLowerCase() === "on";
      expect([value, (await h.owner("/api/texts/conversations")).status]).toEqual([value, on ? 200 : 404]);
    }
  });

  it("the webhook acknowledges a signed event and stores nothing, and still refuses an unsigned one", async () => {
    const h = await harness({ TEXTING: "off" });
    await addPhone();
    const res = await h.webhook(received({ text: "STOP" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("texting_off");
    expect(await textRows()).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM text_opt_outs")).toBe(0);
    expect(h.fcm.sends).toHaveLength(0);
    expect((await h.webhook(received(), { sign: false })).status).toBe(401);
  });

  it("status says texting false, counts say 0, search and the person history leave texts out", async () => {
    const h = await harness({ TEXTING: "off" });
    // A text stored while texting was on stays out of everything once it is off.
    await env.DB.prepare("INSERT INTO text_messages (id, telnyx_id, direction, other_number, body, status, created_at) VALUES ('t_1', 'x1', 'incoming', ?1, 'plumbing question', 'received', '2026-12-13T10:00:00.000Z')").bind(ALEX).run();
    await seedCall({ id: "c1", from: ALEX, route: "assistant", receivedAt: "2026-12-13T09:00:00.000Z", summary: { gist: "Asked about plumbing" } });
    const status = (await (await h.owner("/api/status")).json<unknown>()) as { status: { texting: boolean } };
    expect(status.status.texting).toBe(false);
    expect(((await (await h.owner("/api/counts")).json<unknown>()) as { counts: { texts: number } }).counts.texts).toBe(0);
    const search = (await (await h.owner("/api/search?q=plumbing")).json<unknown>()) as { results: Array<{ kind: string }> };
    expect(search.results.map((r) => r.kind)).toEqual(["receptionist"]);
    const history = (await (await h.owner(`/api/people/${encodeURIComponent(ALEX)}/history`)).json<unknown>()) as { texting: boolean; items: Array<{ type: string }>; person: { optedOut: unknown } };
    expect(history.texting).toBe(false);
    expect(history.items.map((i) => i.type)).toEqual(["call"]);
    expect(history.person.optedOut).toBeNull();
  });

  it("the deep health check does not ask for the texting tables while texting is off", async () => {
    const h = await harness({ TEXTING: "off" });
    await env.DB.prepare("ALTER TABLE text_opt_outs RENAME TO text_opt_outs_hidden").run();
    try {
      const req = (vars: Env) => createWorker({ makeClient: () => createTelnyxClient({ apiKey: "k", fetch: h.messaging.fetch }) }).fetch(new Request(`${ORIGIN}/health/deep`, { headers: { authorization: `Bearer ${vars.HEALTH_TOKEN}` } }), vars);
      const off = (await (await req(h.testEnv)).json<unknown>()) as { checks: { migrations: boolean } };
      expect(off.checks.migrations).toBe(true);
      const on = (await (await req({ ...h.testEnv, TEXTING: "on" })).json<unknown>()) as { checks: { migrations: boolean } };
      expect(on.checks.migrations).toBe(false);
    } finally {
      await env.DB.prepare("ALTER TABLE text_opt_outs_hidden RENAME TO text_opt_outs").run();
    }
  });

  it("needs no migration: with 0021 not applied at all, everything the Worker does still works", async () => {
    const h = await harness({ TEXTING: "off" });
    await seedCall({ id: "c1", from: ALEX, route: "assistant", receivedAt: "2026-12-13T09:00:00.000Z", summary: { gist: "Asked about plumbing" } });
    await addPhone();
    // Both texting tables gone, as in a database that has never had migration 0021.
    await env.DB.prepare("ALTER TABLE text_messages RENAME TO text_messages_hidden").run();
    await env.DB.prepare("ALTER TABLE text_opt_outs RENAME TO text_opt_outs_hidden").run();
    try {
      const get = async (path: string) => {
        const res = await h.owner(path);
        return [path, res.status] as const;
      };
      expect(await get("/api/status")).toEqual(["/api/status", 200]);
      expect(await get("/api/counts")).toEqual(["/api/counts", 200]);
      expect(await get("/api/search?q=plumbing")).toEqual(["/api/search?q=plumbing", 200]);
      expect(await get(`/api/people/${encodeURIComponent(ALEX)}/history`)).toEqual([`/api/people/${encodeURIComponent(ALEX)}/history`, 200]);
      expect(await get("/api/texts/conversations")).toEqual(["/api/texts/conversations", 404]);
      const hook = await h.webhook(received({ text: "STOP" }));
      expect([hook.status, await hook.text()]).toEqual([200, "texting_off"]);
      const deep = await createWorker({ makeClient: () => createTelnyxClient({ apiKey: "k", fetch: h.messaging.fetch }) }).fetch(
        new Request(`${ORIGIN}/health/deep`, { headers: { authorization: `Bearer ${h.testEnv.HEALTH_TOKEN}` } }),
        h.testEnv,
      );
      expect(((await deep.json<unknown>()) as { checks: { migrations: boolean } }).checks.migrations).toBe(true);
      // The nightly backup reads whatever tables exist (the renamed ones show only under their hidden names).
      expect((await dumpDatabase(env.DB, new Date("2026-12-13T11:05:00.000Z"))).sql).not.toMatch(/CREATE TABLE "?text_(messages|opt_outs)"? /);
    } finally {
      await env.DB.prepare("ALTER TABLE text_messages_hidden RENAME TO text_messages").run();
      await env.DB.prepare("ALTER TABLE text_opt_outs_hidden RENAME TO text_opt_outs").run();
    }
  });
});

// -- The webhook ------------------------------------------------------------------------------------

describe("the messaging webhook", () => {
  it("refuses an unsigned, a wrongly signed or a stale event", async () => {
    const h = await harness();
    expect((await h.webhook(received(), { sign: false })).status).toBe(401);
    const other = await makeKeys();
    const raw = JSON.stringify(received());
    const ts = String(Math.floor(Date.now() / 1000));
    const forged = new Request(`${ORIGIN}/telnyx/messaging`, { method: "POST", headers: { "telnyx-timestamp": ts, "telnyx-signature-ed25519": await other.sign(ts, raw) }, body: raw });
    const worker = createWorker({ makeClient: () => createTelnyxClient({ apiKey: "k", fetch: h.messaging.fetch }) });
    expect((await worker.fetch(forged, h.testEnv)).status).toBe(401);
    expect((await h.webhook(received(), { ts: String(Math.floor(Date.now() / 1000) - 3600) })).status).toBe(401);
    expect(await textRows()).toBe(0);
  });

  it("stores an incoming text and pushes its id to the phone", async () => {
    const h = await harness();
    await addPhone();
    const res = await h.webhook(received({ id: "in-a", text: "Hi, is Tuesday still good?\nThanks" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("stored");
    const row = await env.DB.prepare("SELECT * FROM text_messages").first<Record<string, unknown>>();
    expect(row).toMatchObject({ telnyx_id: "in-a", direction: "incoming", other_number: ALEX, business_number: BUSINESS, body: "Hi, is Tuesday still good?\nThanks", status: "received", read_at: null, media_count: 0 });
    expect(h.fcm.sends).toEqual([{ hub_event: "text", text_id: row?.id }]);
    // The push carries the id only; the app fetches the text.
    const one = (await (await h.owner(`/api/texts/${String(row?.id)}`)).json<unknown>()) as { text: { number: string; text: string; read: boolean } };
    expect(one.text).toMatchObject({ number: ALEX, text: "Hi, is Tuesday still good?\nThanks", read: false });
  });

  it("stores a redelivered event once and pushes once", async () => {
    const h = await harness();
    await addPhone();
    const event = received({ id: "in-dup" });
    expect(await (await h.webhook(event)).text()).toBe("stored");
    expect(await (await h.webhook(event)).text()).toBe("duplicate");
    // The same message in a new event (Telnyx's retry to the failover address) is the same text.
    expect(await (await h.webhook({ ...event, data: { ...event.data, id: "evt-other" } })).text()).toBe("duplicate");
    expect(await textRows()).toBe(1);
    expect(h.fcm.sends).toHaveLength(1);
  });

  it("stores a picture message as a count and types, shown as Picture message", async () => {
    const h = await harness();
    await h.webhook(received({ id: "mms-1", text: "", media: [{ content_type: "image/jpeg" }, { content_type: "image/png" }, { content_type: "image/jpeg" }] }));
    await h.webhook(received({ id: "mms-2", text: "Here is the leak", media: [{ content_type: "image/heic" }], at: "2026-12-13T10:01:00.000Z" }));
    const page = (await (await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}`)).json<unknown>()) as { messages: Array<{ text: string; media: unknown }> };
    expect(page.messages).toEqual([
      expect.objectContaining({ text: "Here is the leak", media: { count: 1, types: ["image/heic"] } }),
      expect.objectContaining({ text: "Picture message", media: { count: 3, types: ["image/jpeg", "image/png"] } }),
    ]);
    // Nothing of the pictures themselves is kept.
    expect(JSON.stringify(await env.DB.prepare("SELECT * FROM text_messages").all())).not.toContain("media.example.test");
  });

  it("keeps a text from a blocked number for the record, read, without a push", async () => {
    const h = await harness();
    await addPhone();
    await env.DB.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES (?1, NULL, 'x')").bind(SAM).run();
    expect(await (await h.webhook(received({ from: SAM }))).text()).toBe("stored");
    expect(h.fcm.sends).toHaveLength(0);
    expect(await count("SELECT COUNT(*) AS n FROM text_messages WHERE read_at IS NOT NULL")).toBe(1);
  });

  it("ignores a text to another number on the profile, and refuses a payload that is not an event", async () => {
    const h = await harness();
    expect(await (await h.webhook(received({ to: "+15555550177" }))).text()).toBe("not_ours");
    expect((await h.webhook({ hello: "world" })).status).toBe(400);
    expect(await (await h.webhook({ data: { event_type: "number_order.complete", id: "e", payload: {} } })).text()).toBe("ignored");
    expect(await textRows()).toBe(0);
  });

  it("answers 500 when storing fails, so Telnyx tries again", async () => {
    const h = await harness();
    await env.DB.prepare("ALTER TABLE text_messages RENAME TO text_messages_hidden").run();
    try {
      expect((await h.webhook(received())).status).toBe(500);
    } finally {
      await env.DB.prepare("ALTER TABLE text_messages_hidden RENAME TO text_messages").run();
    }
  });
});

describe("STOP and START", () => {
  it("knows Telnyx's keywords, whole messages only", () => {
    for (const word of ["STOP", "stop", " Stop. ", "unsubscribe", "Stop all", "opt-out", "QUIT!"]) expect([word, keywordOf(word, undefined)?.kind]).toEqual([word, "stop"]);
    for (const word of ["START", "start", "Unstop"]) expect([word, keywordOf(word, undefined)?.kind]).toEqual([word, "start"]);
    for (const word of ["please stop calling", "Can we start Monday?", "HELP", ""]) expect([word, keywordOf(word, undefined)]).toEqual([word, null]);
    expect(keywordOf("Arrêt", "STOP")?.kind).toBe("stop");
  });

  it("records an opt-out on STOP, refuses to text the number, and clears it on START", async () => {
    const h = await harness();
    await h.webhook(received({ id: "s1", text: "Stop", at: "2026-12-13T10:00:00.000Z" }));
    expect(await env.DB.prepare("SELECT keyword FROM text_opt_outs WHERE number = ?1").bind(ALEX).first("keyword")).toBe("STOP");
    const refused = await h.send(ALEX, "Sorry to bother you");
    expect(refused.status).toBe(403);
    expect(((await refused.json<unknown>()) as { error: { code: string } }).error.code).toBe("opted_out");
    expect(h.messaging.sends).toHaveLength(0);
    const conv = (await (await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}`)).json<unknown>()) as { conversation: { optedOut: boolean } };
    expect(conv.conversation.optedOut).toBe(true);

    await h.webhook(received({ id: "s2", text: "START", at: "2026-12-13T11:00:00.000Z" }));
    expect(await count("SELECT COUNT(*) AS n FROM text_opt_outs")).toBe(0);
    // A late redelivery of the old STOP changes nothing: the text is already stored.
    await h.webhook(received({ id: "s1", text: "Stop", at: "2026-12-13T10:00:00.000Z" }));
    expect(await count("SELECT COUNT(*) AS n FROM text_opt_outs")).toBe(0);
    expect((await h.send(ALEX, "Thanks for coming back")).status).toBe(201);
  });

  it("records Telnyx's own STOP block (40300) when a send hits it", async () => {
    const h = await harness();
    h.messaging.answer = () => ({ status: 403, body: { errors: [{ code: "40300", title: "Blocked due to STOP message", detail: "Messages cannot be sent due to an existing block rule." }] } });
    const res = await h.send(ALEX, "Hello");
    expect(res.status).toBe(403);
    const body = (await res.json<unknown>()) as { error: { code: string }; text: { status: string } };
    expect(body.error.code).toBe("opted_out");
    expect(body.text.status).toBe("failed");
    expect(await count("SELECT COUNT(*) AS n FROM text_opt_outs")).toBe(1);
  });
});

// -- Sending ----------------------------------------------------------------------------------------

describe("sending", () => {
  it("sends from the business number with the profile, the key and the owner's words", async () => {
    const h = await harness();
    const res = await h.send(ALEX, "On my way, about 10 minutes.", "key-send-0001");
    expect(res.status).toBe(201);
    const body = (await res.json<unknown>()) as { text: Record<string, unknown>; replayed: boolean };
    expect(body.replayed).toBe(false);
    expect(body.text).toMatchObject({ direction: "outgoing", number: ALEX, text: "On my way, about 10 minutes.", status: "queued", read: true, parts: 1 });
    expect(h.messaging.sends).toEqual([
      {
        key: "key-send-0001",
        authorization: "Bearer test-api-key",
        body: { from: BUSINESS, to: ALEX, text: "On my way, about 10 minutes.", messaging_profile_id: PROFILE, type: "SMS", use_profile_webhooks: true },
      },
    ]);
  });

  it("accepts a number in any common format and sends it as E.164", async () => {
    const h = await harness();
    expect((await h.send("(555) 555-0123", "Hi")).status).toBe(201);
    expect(h.messaging.sends[0]?.body.to).toBe(ALEX);
  });

  it("refuses every send it must, each with a plain reason and nothing sent", async () => {
    const h = await harness();
    await env.DB.prepare("INSERT INTO blocked_numbers (number, note, created_at) VALUES (?1, NULL, 'x')").bind(SAM).run();
    const cases: Array<[string, () => Promise<Response>, number, string]> = [
      ["no key", () => h.send(ALEX, "Hi", null), 400, "bad_idempotency_key"],
      ["short key", () => h.send(ALEX, "Hi", "abc"), 400, "bad_idempotency_key"],
      ["emergency", () => h.send("911", "Help"), 400, "number_not_allowed"],
      ["international", () => h.send("+447700900123", "Hi"), 400, "number_not_allowed"],
      ["Caribbean", () => h.send("+18765550123", "Hi"), 400, "number_not_allowed"],
      ["premium", () => h.send("+19005550123", "Hi"), 400, "number_not_allowed"],
      ["not a number", () => h.send("hello", "Hi"), 400, "number_not_allowed"],
      ["empty", () => h.send(ALEX, "   "), 400, "empty_text"],
      ["too long, plain", () => h.send(ALEX, "a".repeat(613)), 400, "text_too_long"],
      ["too long, emoji", () => h.send(ALEX, `${"a".repeat(267)}🙂`), 400, "text_too_long"],
      ["blocked", () => h.send(SAM, "Hi"), 403, "number_blocked"],
    ];
    for (const [name, run, status, code] of cases) {
      const res = await run();
      const body = (await res.json<unknown>()) as { error: { code: string; message: string } };
      expect([name, res.status, body.error.code]).toEqual([name, status, code]);
      expect(body.error.message.length).toBeGreaterThan(10);
    }
    const bad = await h.owner("/api/texts", { method: "POST", headers: { "idempotency-key": newKey() }, body: "not json" });
    expect(bad.status).toBe(400);
    expect(h.messaging.sends).toHaveLength(0);
    expect(await textRows()).toBe(0);
    // The longest texts that fit four parts go.
    expect((await h.send(ALEX, "a".repeat(612))).status).toBe(201);
    expect((await h.send(ALEX, `${"a".repeat(266)}🙂`)).status).toBe(201);
  });

  it("answers 503 texting_not_set_up without the messaging profile or the business number", async () => {
    const setups: Array<Record<string, string>> = [{ TELNYX_MESSAGING_PROFILE_ID: "" }, { BUSINESS_NUMBER: "" }, { TELNYX_MESSAGING_PROFILE_ID: "not a profile" }];
    for (const vars of setups) {
      const h = await harness(vars);
      const res = await h.send(ALEX, "Hi");
      expect(res.status).toBe(503);
      expect(((await res.json<unknown>()) as { error: { code: string } }).error.code).toBe("texting_not_set_up");
      expect(h.messaging.sends).toHaveLength(0);
      // Reading still works.
      expect((await h.owner("/api/texts/conversations")).status).toBe(200);
    }
  });

  it("stops at the daily cap and at the per-number hourly cap", async () => {
    const h = await harness({ TEXT_DAILY_CAP: "3", TEXT_HOURLY_PER_NUMBER_CAP: "2" });
    expect((await h.send(ALEX, "one")).status).toBe(201);
    expect((await h.send(ALEX, "two")).status).toBe(201);
    const hourly = await h.send(ALEX, "three");
    expect(hourly.status).toBe(429);
    expect(((await hourly.json<unknown>()) as { error: { code: string } }).error.code).toBe("number_cap_reached");
    expect((await h.send(SAM, "three")).status).toBe(201);
    const daily = await h.send("+15555550125", "four");
    expect(daily.status).toBe(429);
    expect(((await daily.json<unknown>()) as { error: { code: string } }).error.code).toBe("daily_cap_reached");
    expect(h.messaging.sends).toHaveLength(3);
    // Texts older than the windows no longer count.
    await env.DB.prepare("UPDATE text_messages SET created_at = '2026-01-01T00:00:00.000Z'").run();
    expect((await h.send(ALEX, "next day")).status).toBe(201);
  });

  it("an unusable cap var falls back to its default", async () => {
    const h = await harness({ TEXT_DAILY_CAP: "lots", TEXT_HOURLY_PER_NUMBER_CAP: "0" });
    for (let i = 0; i < 10; i += 1) expect((await h.send(ALEX, `n${i}`)).status).toBe(201);
    expect((await h.send(ALEX, "eleventh")).status).toBe(429);
  });

  it("a retried send goes out once and answers the same text", async () => {
    const h = await harness();
    const first = await h.send(ALEX, "See you at 3", "key-retry-0001");
    const again = await h.send(ALEX, "See you at 3", "key-retry-0001");
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const a = (await first.json<unknown>()) as { text: { id: string } };
    const b = (await again.json<unknown>()) as { text: { id: string }; replayed: boolean };
    expect(b.replayed).toBe(true);
    expect(b.text.id).toBe(a.text.id);
    expect(h.messaging.sends).toHaveLength(1);
    expect(await textRows()).toBe(1);
    // The same key for other words is a client mistake, refused.
    const reused = await h.send(ALEX, "Something else", "key-retry-0001");
    expect(reused.status).toBe(422);
    expect(((await reused.json<unknown>()) as { error: { code: string } }).error.code).toBe("idempotency_key_reused");
  });

  it("a send whose answer was lost is retried with the same key at Telnyx, so it still goes out once", async () => {
    const h = await harness();
    let calls = 0;
    h.messaging.answer = () => {
      calls += 1;
      return calls === 1 ? "network" : { status: 200, body: { data: { id: "tx-late", parts: 1, to: [{ status: "sent" }] } } };
    };
    const lost = await h.send(ALEX, "Running late", "key-lost-0001");
    expect(lost.status).toBe(502);
    const lostBody = (await lost.json<unknown>()) as { error: { code: string }; text: { status: string } };
    expect(lostBody.error.code).toBe("send_unconfirmed");
    expect(lostBody.text.status).toBe("sending");
    const retry = await h.send(ALEX, "Running late", "key-lost-0001");
    expect(retry.status).toBe(201);
    expect(((await retry.json<unknown>()) as { text: { status: string } }).text.status).toBe("sent");
    expect(h.messaging.sends.map((s) => s.key)).toEqual(["key-lost-0001", "key-lost-0001"]);
    expect(await textRows()).toBe(1);
    // A server error is the same: unknown, retried with the key.
    h.messaging.answer = () => ({ status: 503, body: { errors: [{ code: "10016", title: "Try again" }] } });
    expect((await h.send(ALEX, "Second", "key-lost-0002")).status).toBe(502);
  });

  it("answers 409 while the same send is in flight, and refuses a retry too late to be safe", async () => {
    const h = await harness();
    const now = new Date().toISOString();
    const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT INTO text_messages (id, direction, other_number, body, status, created_at, idempotency_key, request_hash) VALUES ('t_a', 'outgoing', ?1, 'Hi', 'sending', ?2, 'key-flight-0001', ?3)")
      .bind(ALEX, now, await hash(`${ALEX}\nHi`))
      .run();
    const flight = await h.send(ALEX, "Hi", "key-flight-0001");
    expect(flight.status).toBe(409);
    expect(((await flight.json<unknown>()) as { error: { code: string } }).error.code).toBe("send_in_progress");
    await env.DB.prepare("INSERT INTO text_messages (id, direction, other_number, body, status, created_at, idempotency_key, request_hash, error_code) VALUES ('t_b', 'outgoing', ?1, 'Hi', 'sending', '2026-01-01T00:00:00.000Z', 'key-old-00001', ?2, 'no_answer')")
      .bind(ALEX, await hash(`${ALEX}\nHi`))
      .run();
    const old = await h.send(ALEX, "Hi", "key-old-00001");
    expect(old.status).toBe(200);
    expect(((await old.json<unknown>()) as { text: { status: string; error: { code: string } } }).text).toMatchObject({ status: "failed", error: { code: "unconfirmed_send" } });
    expect(h.messaging.sends).toHaveLength(0);
  });

  it("a send Telnyx refuses is stored as failed with Telnyx's reason", async () => {
    const h = await harness();
    h.messaging.answer = () => ({ status: 422, body: { errors: [{ code: "40310", title: "Invalid 'to' address" }] } });
    const res = await h.send(ALEX, "Hello");
    expect(res.status).toBe(502);
    const body = (await res.json<unknown>()) as { error: { code: string; message: string }; text: { status: string; error: { code: string } } };
    expect(body.error.code).toBe("telnyx_refused");
    expect(body.error.message).toContain("40310");
    expect(body.text).toMatchObject({ status: "failed", error: { code: "40310" } });
    // Retrying the same key answers the same failure without asking Telnyx again.
    expect((await h.send(ALEX, "Hello", h.messaging.sends[0]?.key ?? "")).status).toBe(200);
    expect(h.messaging.sends).toHaveLength(1);
  });

  it("counts SMS parts as the network does", () => {
    expect(countSegments("Hello")).toEqual({ encoding: "GSM-7", units: 5, segments: 1 });
    expect(countSegments("a".repeat(160)).segments).toBe(1);
    expect(countSegments("a".repeat(161)).segments).toBe(2);
    expect(countSegments("{".repeat(80))).toEqual({ encoding: "GSM-7", units: 160, segments: 1 });
    // é is in the GSM-7 alphabet; ï and curly quotes are not.
    expect(countSegments("café").encoding).toBe("GSM-7");
    expect(countSegments("naïve")).toEqual({ encoding: "UCS-2", units: 5, segments: 1 });
    expect(countSegments("it’s").encoding).toBe("UCS-2");
    expect(countSegments("🙂".repeat(35))).toEqual({ encoding: "UCS-2", units: 70, segments: 1 });
    expect(countSegments("🙂".repeat(36)).segments).toBe(2);
  });
});

// -- Statuses ---------------------------------------------------------------------------------------

describe("delivery statuses", () => {
  async function sentText(h: Harness): Promise<string> {
    const res = await h.send(ALEX, "On my way");
    return ((await res.json<unknown>()) as { text: { id: string } }).text.id;
  }
  const statusOf = (id: string) => env.DB.prepare("SELECT status, error_code, error_title, completed_at FROM text_messages WHERE id = ?1").bind(id).first();

  it("moves from queued to sent to delivered", async () => {
    const h = await harness();
    const id = await sentText(h);
    expect(await (await h.webhook(statusEvent("tx-1", "sent", { at: "2026-12-13T10:00:01.000Z" }))).text()).toBe("status_updated");
    expect(await statusOf(id)).toMatchObject({ status: "sent" });
    expect(await (await h.webhook(statusEvent("tx-1", "delivered", { at: "2026-12-13T10:00:03.000Z" }))).text()).toBe("status_updated");
    expect(await statusOf(id)).toMatchObject({ status: "delivered", completed_at: "2026-12-13T10:00:03.000Z", error_code: null });
    const page = (await (await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}`)).json<unknown>()) as { messages: Array<{ status: string; deliveredAt: string }> };
    expect(page.messages[0]).toMatchObject({ status: "delivered", deliveredAt: "2026-12-13T10:00:03.000Z" });
  });

  it("keeps the final status when the events arrive out of order or twice", async () => {
    const h = await harness();
    const id = await sentText(h);
    const delivered = statusEvent("tx-1", "delivered", { at: "2026-12-13T10:00:03.000Z" });
    await h.webhook(delivered);
    expect(await (await h.webhook(statusEvent("tx-1", "sent", { at: "2026-12-13T10:00:01.000Z" }))).text()).toBe("status_stale");
    expect(await (await h.webhook(delivered)).text()).toBe("status_updated");
    expect(await statusOf(id)).toMatchObject({ status: "delivered" });
  });

  it("stores a failure with Telnyx's error code and detail", async () => {
    const h = await harness();
    const id = await sentText(h);
    await h.webhook(statusEvent("tx-1", "delivery_failed", { at: "2026-12-13T10:00:03.000Z", errors: [{ code: "40002", title: "Blocked as spam", detail: "The carrier blocked the message as spam." }] }));
    expect(await statusOf(id)).toMatchObject({ status: "failed", error_code: "40002", error_title: "The carrier blocked the message as spam." });
    await h.webhook(statusEvent("tx-2", "delivery_unconfirmed", { at: "2026-12-13T10:00:03.000Z" }));
  });

  it("stores a text sent from the business number elsewhere, and ignores one sent from another number", async () => {
    const h = await harness();
    expect(await (await h.webhook(statusEvent("tx-portal", "delivered", { at: "2026-12-13T10:00:03.000Z", to: SAM, text: "Sent from the portal" }))).text()).toBe("stored_outgoing");
    expect(await env.DB.prepare("SELECT direction, other_number, body, status FROM text_messages WHERE telnyx_id = 'tx-portal'").first()).toEqual({ direction: "outgoing", other_number: SAM, body: "Sent from the portal", status: "delivered" });
    expect(await (await h.webhook(statusEvent("tx-else", "sent", { at: "2026-12-13T10:00:03.000Z", from: "+15555550188" }))).text()).toBe("unknown_message");
    expect(await textRows()).toBe(1);
  });

  it("merges a status that arrived before Telnyx's answer to the send", async () => {
    const h = await harness();
    // The webhook for tx-1 arrives first and stores the text on its own row...
    await h.webhook(statusEvent("tx-1", "sent", { at: "2026-12-13T10:00:01.000Z", text: "On my way" }));
    expect(await textRows()).toBe(1);
    // ...then Telnyx's answer to the send names the same message id.
    const res = await h.send(ALEX, "On my way");
    expect(res.status).toBe(201);
    expect(((await res.json<unknown>()) as { text: { status: string } }).text.status).toBe("sent");
    expect(await textRows()).toBe(1);
    expect(await env.DB.prepare("SELECT telnyx_id, idempotency_key IS NOT NULL AS keyed FROM text_messages").first()).toEqual({ telnyx_id: "tx-1", keyed: 1 });
  });
});

// -- Reading ----------------------------------------------------------------------------------------

describe("conversations, read marks and counts", () => {
  it("lists one row per person with the last text, unread count and contact name, newest first, paged", async () => {
    const h = await harness();
    await env.DB.prepare("INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES (?1, 'people/c1', 'Alex Example', 'Alex', 'Example Co', NULL, 0, 'x')").bind(ALEX).run();
    await h.webhook(received({ id: "a1", from: ALEX, text: "First", at: "2026-12-13T09:00:00.000Z" }));
    await h.webhook(received({ id: "a2", from: ALEX, text: "Second", at: "2026-12-13T09:05:00.000Z" }));
    await h.webhook(received({ id: "s1", from: SAM, text: "From Sam", at: "2026-12-13T09:10:00.000Z" }));
    await h.webhook(received({ id: "c1", from: "+15555550125", text: "Third person", at: "2026-12-13T08:00:00.000Z" }));

    const first = (await (await h.owner("/api/texts/conversations?limit=2")).json<unknown>()) as { conversations: Array<Record<string, unknown>>; nextCursor: string };
    expect(first.conversations.map((c) => [c.number, c.unread, c.name])).toEqual([
      [SAM, 1, null],
      [ALEX, 2, "Alex Example"],
    ]);
    expect(first.conversations[1]?.lastMessage).toMatchObject({ text: "Second" });
    expect(first.conversations[1]?.contact).toEqual({ name: "Alex Example", organization: "Example Co", personal: false });
    const second = (await (await h.owner(`/api/texts/conversations?limit=2&cursor=${first.nextCursor}`)).json<unknown>()) as { conversations: Array<{ number: string }>; nextCursor: string | null };
    expect(second.conversations.map((c) => c.number)).toEqual(["+15555550125"]);
    expect(second.nextCursor).toBeNull();
    expect((await h.owner("/api/texts/conversations?cursor=nope!")).status).toBe(400);
    expect((await h.owner("/api/texts/conversations?limit=0")).status).toBe(400);

    expect(((await (await h.owner("/api/counts")).json<unknown>()) as { counts: { texts: number } }).counts.texts).toBe(4);
    expect((await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}/read`, { method: "POST" })).status).toBe(204);
    expect(((await (await h.owner("/api/counts")).json<unknown>()) as { counts: { texts: number } }).counts.texts).toBe(2);
    const alex = (await (await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}`)).json<unknown>()) as { conversation: { unread: number }; messages: Array<{ read: boolean }> };
    expect(alex.conversation.unread).toBe(0);
    expect(alex.messages.every((m) => m.read)).toBe(true);
    // Marking read again is fine; a bad number is not.
    expect((await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}/read`, { method: "POST" })).status).toBe(204);
    expect((await h.owner("/api/texts/conversations/hello/read", { method: "POST" })).status).toBe(400);
    expect((await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}/read`)).status).toBe(405);
  });

  it("pages one conversation newest first", async () => {
    const h = await harness();
    for (let i = 0; i < 5; i += 1) await h.webhook(received({ id: `p${i}`, text: `n${i}`, at: `2026-12-13T09:0${i}:00.000Z` }));
    const one = (await (await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}?limit=3`)).json<unknown>()) as { messages: Array<{ text: string }>; nextCursor: string };
    expect(one.messages.map((m) => m.text)).toEqual(["n4", "n3", "n2"]);
    const two = (await (await h.owner(`/api/texts/conversations/${encodeURIComponent(ALEX)}?limit=3&cursor=${one.nextCursor}`)).json<unknown>()) as { messages: Array<{ text: string }>; nextCursor: string | null };
    expect(two.messages.map((m) => m.text)).toEqual(["n1", "n0"]);
    expect(two.nextCursor).toBeNull();
  });

  it("status says texting true and the routes need a signed-in owner", async () => {
    const h = await harness();
    expect(((await (await h.owner("/api/status")).json<unknown>()) as { status: { texting: boolean } }).status.texting).toBe(true);
    const worker = createWorker({ makeClient: () => createTelnyxClient({ apiKey: "k", fetch: h.messaging.fetch }), fetch: h.messaging.fetch });
    for (const path of ["/api/texts/conversations", "/api/people/%2B15555550123/history"]) {
      expect((await worker.fetch(new Request(`${ORIGIN}${path}`), h.testEnv)).status).toBe(401);
    }
    const post = await worker.fetch(new Request(`${ORIGIN}/api/texts`, { method: "POST", headers: { "idempotency-key": newKey() }, body: JSON.stringify({ to: ALEX, text: "x" }) }), h.testEnv);
    expect(post.status).toBe(401);
    expect(h.messaging.sends).toHaveLength(0);
  });
});

// -- The person history -----------------------------------------------------------------------------

describe("the person history", () => {
  it("merges calls and texts with one person into one feed, newest first, paged by one cursor", async () => {
    const h = await harness();
    await seedCall({ id: "call-1", from: ALEX, route: "assistant", receivedAt: "2026-12-13T08:00:00.000Z", duration: 95, summary: { gist: "Asked for a quote on a bathroom remodel" } });
    await seedCall({ id: "call-2", from: ALEX, route: "voicemail", receivedAt: "2026-12-13T10:30:00.000Z", answered: false, recording: "stored" });
    await seedCall({ id: "call-other", from: SAM, route: "human", receivedAt: "2026-12-13T09:30:00.000Z" });
    await env.DB.prepare(
      "INSERT INTO calls (call_session_id, from_number, to_number, direction, received_at, started_at, status, updated_at, duration_secs) VALUES ('call-out', ?1, ?2, 'outgoing', '2026-12-13T11:00:00.000Z', '2026-12-13T11:00:00.000Z', 'completed', 'x', 40)",
    )
      .bind(BUSINESS, ALEX)
      .run();
    await h.webhook(received({ id: "x1", text: "Is the quote ready?", at: "2026-12-13T09:00:00.000Z" }));
    await h.send(ALEX, "Yes, sending it now");
    await env.DB.prepare("UPDATE text_messages SET created_at = '2026-12-13T10:00:00.000Z' WHERE direction = 'outgoing'").run();

    const path = `/api/people/${encodeURIComponent(ALEX)}/history`;
    const all = (await (await h.owner(path)).json<unknown>()) as { person: Record<string, unknown>; texting: boolean; items: Array<Record<string, unknown>>; nextCursor: string | null };
    expect(all.texting).toBe(true);
    expect(all.person).toMatchObject({ number: ALEX, blocked: false, optedOut: false });
    expect(all.items.map((i) => (i.type === "call" ? `call:${(i.call as { id: string }).id}` : `text:${(i.text as { text: string }).text}`))).toEqual([
      "call:call-out",
      "call:call-2",
      "text:Yes, sending it now",
      "text:Is the quote ready?",
      "call:call-1",
    ]);
    expect(all.items[4]).toEqual({
      type: "call",
      at: "2026-12-13T08:00:00.000Z",
      call: { id: "call-1", kind: "assistant", direction: "incoming", durationSecs: 95, summary: "Asked for a quote on a bathroom remodel" },
      // Every item names its line; with only the default line, that is n8builds.dev on the business number.
      line: {
        id: "n8builds",
        name: "n8builds.dev",
        numberLast4: "0199",
        icon: { x1: "https://hub.example.test/brand/n8-tile-24.png", x2: "https://hub.example.test/brand/n8-tile-48.png", x3: "https://hub.example.test/brand/n8-tile-72.png" },
      },
    });
    // A text names its line too (texts are on the default line).
    expect((all.items[2]?.line as { id: string }).id).toBe("n8builds");
    expect((all.items[0]?.call as { kind: string; direction: string }).kind).toBe("outgoing");
    expect((all.items[1]?.call as { kind: string }).kind).toBe("voicemail");
    expect(all.nextCursor).toBeNull();

    // Paged two at a time, the same feed comes back in order, with nothing twice and nothing missing.
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i += 1) {
      const page = (await (await h.owner(`${path}?limit=2${cursor ? `&cursor=${cursor}` : ""}`)).json<unknown>()) as { items: Array<Record<string, unknown>>; nextCursor: string | null };
      seen.push(...page.items.map((it) => (it.type === "call" ? (it.call as { id: string }).id : (it.text as { id: string }).id)));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual(all.items.map((it) => (it.type === "call" ? (it.call as { id: string }).id : (it.text as { id: string }).id)));

    expect((await h.owner("/api/people/hello/history")).status).toBe(400);
    expect((await h.owner(`/api/people/${encodeURIComponent(ALEX)}`)).status).toBe(404);
    expect((await h.owner(`${path}?limit=101`)).status).toBe(400);
  });
});

// -- Search -----------------------------------------------------------------------------------------

describe("search", () => {
  it("finds texts as their own source, merged with calls under one cursor", async () => {
    const h = await harness();
    await seedCall({ id: "call-q", from: SAM, route: "assistant", receivedAt: "2026-12-13T09:30:00.000Z", summary: { gist: "Wants a quote for the deck" } });
    await h.webhook(received({ id: "q1", text: "Can I get a quote for the fence? Email me at alex@example.test", at: "2026-12-13T10:00:00.000Z" }));
    await h.webhook(received({ id: "q2", text: "Nothing to see here", at: "2026-12-13T11:00:00.000Z" }));
    const res = (await (await h.owner("/api/search?q=quote")).json<unknown>()) as { results: Array<Record<string, unknown>>; nextCursor: string | null };
    expect(res.results.map((r) => [r.kind, r.matched])).toEqual([
      ["text", "text"],
      ["receptionist", "summary"],
    ]);
    expect(res.results[0]).toMatchObject({ number: ALEX, when: "2026-12-13T10:00:00.000Z" });
    const snippet = res.results[0]?.snippet as { text: string; start: number; end: number };
    expect(snippet.text.slice(snippet.start, snippet.end)).toBe("quote");
    expect(snippet.text).not.toContain("alex@example.test");
    // One at a time: the text first, then the call.
    const one = (await (await h.owner("/api/search?q=quote&limit=1")).json<unknown>()) as { results: Array<{ kind: string }>; nextCursor: string };
    expect(one.results.map((r) => r.kind)).toEqual(["text"]);
    const two = (await (await h.owner(`/api/search?q=quote&limit=1&cursor=${one.nextCursor}`)).json<unknown>()) as { results: Array<{ kind: string }>; nextCursor: string | null };
    expect(two.results.map((r) => r.kind)).toEqual(["receptionist"]);
    expect(two.nextCursor).toBeNull();
  });
});

// -- Push payload and backup ------------------------------------------------------------------------

describe("the push payload and the nightly backup", () => {
  it("a text push carries its type and id only, claimed under its own key", () => {
    expect(pushData({ type: "text", textId: "t_abc" })).toEqual({ hub_event: "text", text_id: "t_abc" });
    expect(eventKey({ type: "text", textId: "t_abc" })).toBe("text:t_abc");
  });

  it("the backup dumps both texting tables with their rows and loads back", async () => {
    const h = await harness();
    await h.webhook(received({ id: "b1", text: "Line one\nline 'two'" }));
    await h.webhook(received({ id: "b2", text: "STOP", from: SAM }));
    const dump = await dumpDatabase(env.DB, new Date("2026-12-13T11:05:00.000Z"));
    // (SQLite quotes a table's name in its stored CREATE once the table was renamed, as tests above do.)
    expect(dump.sql).toMatch(/CREATE TABLE "?text_messages"?/);
    expect(dump.sql).toMatch(/CREATE TABLE "?text_opt_outs"?/);
    expect(dump.sql).toContain("-- text_messages: 2 rows");
    expect(dump.sql).toContain("-- text_opt_outs: 1 rows");
    expect(dump.sql).toContain("CREATE INDEX text_messages_unread");
    const scratch = (env as unknown as { MIGRATION_DB: D1Database }).MIGRATION_DB;
    const existing = await scratch.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'").all<{ name: string }>();
    if (existing.results.length > 0) await scratch.batch(existing.results.map((r) => scratch.prepare(`DROP TABLE IF EXISTS "${r.name}"`)));
    // The whole dump, split into statements as test/backup.test.ts does (CREATE statements span lines).
    const lines = dump.sql.split("\n");
    let current: string[] = [];
    const starts = (l: string | undefined): boolean => l === undefined || l === "" || /^(INSERT |CREATE |PRAGMA |-- )/.test(l);
    for (const [i, line] of lines.entries()) {
      if (current.length === 0 && (line === "" || line.startsWith("-- "))) continue;
      current.push(line);
      if (line.endsWith(";") && starts(lines[i + 1])) {
        await scratch.prepare(current.join("\n").replace(/;$/, "")).run();
        current = [];
      }
    }
    const restored = await scratch.prepare("SELECT telnyx_id, body FROM text_messages ORDER BY telnyx_id").all();
    expect(restored.results).toEqual([
      { telnyx_id: "b1", body: "Line one\nline 'two'" },
      { telnyx_id: "b2", body: "STOP" },
    ]);
    expect(await scratch.prepare("SELECT number FROM text_opt_outs").first("number")).toBe(SAM);
  });
});
