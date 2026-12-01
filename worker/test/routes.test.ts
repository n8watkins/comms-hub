import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { VOICEMAIL_GREETING } from "../src/texml";
import { formRequest, makeEnv, makeKeys, nowSeconds, resetDb, type SentEmail, type TestKeys } from "./helpers";

let keys: TestKeys;
let sent: SentEmail[];
let testEnv: Env;

beforeEach(async () => {
  await resetDb();
  keys = await makeKeys();
  sent = [];
  testEnv = makeEnv(keys, sent);
});

const TOKEN = "?k=test-token";
const call = (path: string, params: Record<string, string>) => worker.fetch(formRequest(path + TOKEN, params), testEnv);

const inbound = (extra: Record<string, string> = {}) => ({
  CallSid: "call-1",
  From: "+15555550100",
  To: "+15555550199",
  CallStatus: "ringing",
  ...extra,
});

async function row(sid: string) {
  return env.DB.prepare("SELECT * FROM calls WHERE call_sid = ?1").bind(sid).first<Record<string, unknown>>();
}

describe("GET /health", () => {
  it("returns ok with no data and needs no auth", async () => {
    const res = await worker.fetch(new Request("https://hub.example.test/health"), testEnv);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("rejects other methods and unknown paths", async () => {
    expect((await worker.fetch(new Request("https://hub.example.test/health", { method: "POST" }), testEnv)).status).toBe(405);
    expect((await worker.fetch(new Request("https://hub.example.test/nope"), testEnv)).status).toBe(404);
  });
});

describe("authentication", () => {
  it("rejects unauthenticated requests on every Telnyx route and writes nothing", async () => {
    for (const path of ["/telnyx/voice", "/telnyx/status", "/telnyx/recording", "/telnyx/after-assistant", "/telnyx/insight"]) {
      const res = await worker.fetch(formRequest(path, inbound()), testEnv);
      expect(res.status, path).toBe(401);
    }
    expect(await row("call-1")).toBeNull();
  });

  it("rejects a wrong token", async () => {
    const res = await worker.fetch(formRequest("/telnyx/voice?k=wrong", inbound()), testEnv);
    expect(res.status).toBe(401);
  });

  it("accepts a correctly signed request without a token", async () => {
    const ts = nowSeconds();
    const params = inbound();
    const body = new URLSearchParams(params).toString();
    const res = await worker.fetch(
      formRequest("/telnyx/voice", params, { "telnyx-timestamp": ts, "telnyx-signature-ed25519": await keys.sign(ts, body) }),
      testEnv,
    );
    expect(res.status).toBe(200);
    expect((await row("call-1"))?.auth_method).toBe("signature");
  });

  it("rejects a stale signed request", async () => {
    const ts = String(Math.floor(Date.now() / 1000) - 400);
    const params = inbound();
    const body = new URLSearchParams(params).toString();
    const res = await worker.fetch(
      formRequest("/telnyx/voice" + TOKEN, params, { "telnyx-timestamp": ts, "telnyx-signature-ed25519": await keys.sign(ts, body) }),
      testEnv,
    );
    expect(res.status).toBe(401);
  });

  it("refuses GET on Telnyx routes", async () => {
    expect((await worker.fetch(new Request("https://hub.example.test/telnyx/voice" + TOKEN), testEnv)).status).toBe(405);
  });
});

describe("POST /telnyx/voice", () => {
  it("connects a normal call to the assistant and records it", async () => {
    const res = await call("/telnyx/voice", inbound());
    const xml = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(xml).toContain('<AIAssistant id="assistant-test-0000"/>');
    expect(xml).toContain("/telnyx/after-assistant?k=test-token");
    expect(xml).not.toContain("<Record");
    const r = await row("call-1");
    expect(r).toMatchObject({
      from_number: "+15555550100",
      to_number: "+15555550199",
      screening: "clear",
      route: "assistant",
      auth_method: "token",
    });
    expect(String(r?.received_at)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(String(r?.param_names)).toContain("CallSid");
    expect(String(r?.param_names)).not.toContain("+1555");
  });

  it("sends a flagged call to voicemail with the greeting and a bounded recording", async () => {
    const res = await call("/telnyx/voice", inbound({ CallerName: "SPAM LIKELY" }));
    const xml = await res.text();
    expect(xml).toContain(VOICEMAIL_GREETING);
    expect(xml).toMatch(/<Record [^>]*maxLength="120"/);
    expect(xml).toContain("/telnyx/recording?k=test-token");
    expect(xml).toContain("<Hangup/>");
    expect(xml).not.toContain("AIAssistant");
    expect(await row("call-1")).toMatchObject({ screening: "flagged", route: "voicemail" });
  });

  it("is idempotent: a duplicate delivery returns the first route and adds no row", async () => {
    await call("/telnyx/voice", inbound({ CallerName: "SPAM LIKELY" }));
    // The retry arrives without the flag, but the stored decision wins.
    const again = await (await call("/telnyx/voice", inbound())).text();
    expect(again).toContain("<Record");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM calls").first<{ n: number }>();
    expect(count?.n).toBe(1);
  });

  it("falls back to voicemail when no assistant id is configured", async () => {
    const res = await worker.fetch(formRequest("/telnyx/voice" + TOKEN, inbound()), { ...testEnv, ASSISTANT_ID: "" });
    expect(await res.text()).toContain("<Record");
  });

  it("still answers the call when the database fails", async () => {
    const broken = { ...testEnv, DB: { prepare: () => { throw new Error("db down"); } } as unknown as D1Database };
    const res = await worker.fetch(formRequest("/telnyx/voice" + TOKEN, inbound()), broken);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("AIAssistant");
  });

  it("escapes the assistant id in the TeXML", async () => {
    const res = await worker.fetch(formRequest("/telnyx/voice" + TOKEN, inbound()), { ...testEnv, ASSISTANT_ID: 'a"/><x' });
    expect(await res.text()).not.toContain('"/><x');
  });
});

describe("status, recording and after-assistant callbacks", () => {
  beforeEach(async () => {
    await call("/telnyx/voice", inbound());
  });

  it("stores the final status and duration, and keeps a terminal status", async () => {
    await call("/telnyx/status", { CallSid: "call-1", CallStatus: "completed", CallDuration: "42", CallSessionId: "sess-1" });
    expect(await row("call-1")).toMatchObject({ status: "completed", duration_secs: 42, call_session_id: "sess-1" });
    await call("/telnyx/status", { CallSid: "call-1", CallStatus: "in-progress" });
    expect((await row("call-1"))?.status).toBe("completed");
    await call("/telnyx/status", { CallSid: "call-1", CallStatus: "completed", CallDuration: "42" });
    expect((await row("call-1"))?.duration_secs).toBe(42);
  });

  it("answers 200 for an unknown call and 400 without CallSid", async () => {
    expect((await call("/telnyx/status", { CallSid: "other", CallStatus: "completed" })).status).toBe(200);
    expect((await call("/telnyx/status", { CallStatus: "completed" })).status).toBe(400);
    expect((await call("/telnyx/recording", { RecordingSid: "r" })).status).toBe(400);
  });

  it("stores the recording for a voicemail, repeatedly without harm", async () => {
    const params = { CallSid: "call-1", RecordingSid: "rec-1", RecordingUrl: "https://rec.example.test/1.mp3", RecordingDuration: "17" };
    expect((await call("/telnyx/recording", params)).status).toBe(200);
    expect((await call("/telnyx/recording", params)).status).toBe(200);
    expect(await row("call-1")).toMatchObject({ recording_sid: "rec-1", recording_url: params.RecordingUrl, recording_secs: 17 });
  });

  it("records why the assistant ended and hangs up", async () => {
    const res = await call("/telnyx/after-assistant", { CallSid: "call-1", Reason: "hangup" });
    expect(await res.text()).toContain("<Hangup/>");
    expect((await row("call-1"))?.end_reason).toBe("hangup");
  });
});
