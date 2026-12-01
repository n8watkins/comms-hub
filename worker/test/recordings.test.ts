import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { getTranscript, parseTranscript } from "../src/calls";
import { copyRecording, needsRetry, recordingKey } from "../src/recordings";
import { createTelnyxClient } from "../src/telnyx";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

const AUDIO = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);

beforeEach(async () => {
  await resetDb();
  for (const o of (await env.RECORDINGS.list()).objects) await env.RECORDINGS.delete(o.key);
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  testEnv = makeEnv(keys, []);
  worker = makeWorker(telnyx);
  telnyx.files.set("https://rec.example.test/1.mp3", { bytes: AUDIO });
});

async function send(event: unknown, ctx?: Pick<ExecutionContext, "waitUntil">): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), testEnv, ctx);
}

const stored = () =>
  env.DB.prepare("SELECT * FROM call_recordings WHERE call_session_id = 'sess-1'").first<Record<string, unknown>>();

function saved(extra: Record<string, unknown> = {}, id?: string) {
  return callEvent(
    "call.recording.saved",
    {
      recording_id: "rec-1",
      channels: "dual",
      recording_started_at: "2026-12-01T10:00:08.000Z",
      recording_ended_at: "2026-12-01T10:03:38.000Z",
      recording_urls: { mp3: "https://rec.example.test/1.mp3" },
      ...extra,
    },
    id,
  );
}

describe("recording copy", () => {
  it("copies the audio into R2 under a key from the call session id and records it in D1", async () => {
    await send(callEvent("call.initiated", INITIATED));
    expect((await send(saved())).status).toBe(200);
    const object = await env.RECORDINGS.get("recordings/sess-1.mp3");
    expect(new Uint8Array((await object?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(AUDIO);
    expect(object?.httpMetadata?.contentType).toBe("audio/mpeg");
    expect(await stored()).toMatchObject({
      recording_id: "rec-1",
      r2_key: "recordings/sess-1.mp3",
      size_bytes: AUDIO.length,
      content_type: "audio/mpeg",
      attempts: 1,
    });
    expect((await stored())?.stored_at).toBeTruthy();
    // The event link needs no key, so none is sent.
    expect(telnyx.downloads).toEqual(["GET https://rec.example.test/1.mp3"]);
  });

  it("hands the copy to waitUntil and still answers the event", async () => {
    await send(callEvent("call.initiated", INITIATED));
    const work: Promise<unknown>[] = [];
    const res = await send(saved(), { waitUntil: (p) => void work.push(p) });
    expect(res.status).toBe(200);
    expect(work.length).toBeGreaterThan(0);
    await Promise.all(work);
    expect(await env.RECORDINGS.head("recordings/sess-1.mp3")).not.toBeNull();
  });

  it("is idempotent: a repeat does not download again", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(saved({}, "a"));
    await send(saved({}, "b"));
    expect(telnyx.downloads).toHaveLength(1);
    expect(await stored()).toMatchObject({ attempts: 1 });
  });

  it("falls back to the API by recording id when the event link is dead", async () => {
    await send(callEvent("call.initiated", INITIATED));
    telnyx.files.delete("https://rec.example.test/1.mp3");
    telnyx.recordingLookup = (id) => (id === "rec-1" ? "https://dl.example.test/rec-1.mp3" : null);
    telnyx.files.set("https://dl.example.test/rec-1.mp3", { bytes: AUDIO });
    await send(saved());
    expect((await stored())?.stored_at).toBeTruthy();
    expect(telnyx.downloads).toEqual([
      "GET https://rec.example.test/1.mp3",
      "GET https://api.telnyx.com/v2/recordings/rec-1 (auth)",
      "GET https://dl.example.test/rec-1.mp3",
    ]);
  });

  it("answers the event even when every way of fetching fails, and a later try recovers", async () => {
    await send(callEvent("call.initiated", INITIATED));
    telnyx.files.delete("https://rec.example.test/1.mp3");
    expect((await send(saved())).status).toBe(200);
    expect(await env.RECORDINGS.head("recordings/sess-1.mp3")).toBeNull();
    const failed = await stored();
    expect(failed?.stored_at).toBeNull();
    expect(String(failed?.last_error)).toContain("HTTP 404");

    // Later the API has it.
    telnyx.recordingLookup = () => "https://dl.example.test/rec-1.mp3";
    telnyx.files.set("https://dl.example.test/rec-1.mp3", { bytes: AUDIO });
    const client = createTelnyxClient({ apiKey: "k", fetch: telnyx.fetch });
    const outcome = await copyRecording({ db: env.DB, bucket: env.RECORDINGS, client, log: () => undefined }, "sess-1", []);
    expect(outcome).toBe("stored");
    expect(await env.RECORDINGS.head("recordings/sess-1.mp3")).not.toBeNull();
  });

  it("sends the key to a telnyx.com download URL only after it refused without one", async () => {
    await send(callEvent("call.initiated", INITIATED));
    telnyx.files.clear();
    const dl = "https://files.telnyx.com/rec-1.mp3";
    let calls = 0;
    const fetchWithAuth: typeof fetch = (input, init) => {
      calls += 1;
      const auth = new Headers(init?.headers).get("authorization");
      return Promise.resolve(auth ? new Response(AUDIO, { headers: { "content-type": "audio/mpeg" } }) : new Response("no", { status: 403 }));
    };
    const client = createTelnyxClient({ apiKey: "k", fetch: fetchWithAuth });
    const file = await client.downloadRecording(dl);
    expect(file.bytes.byteLength).toBe(AUDIO.length);
    expect(calls).toBe(2);
    // A host that is not telnyx.com never sees the key.
    calls = 0;
    await expect(client.downloadRecording("https://other.example.test/x.mp3")).rejects.toThrow("HTTP 403");
    expect(calls).toBe(1);
    await expect(client.downloadRecording("http://rec.example.test/x.mp3")).rejects.toThrow("not https");
  });

  it("keeps a wav as wav", () => {
    expect(recordingKey("s", "audio/wav")).toBe("recordings/s.wav");
    expect(recordingKey("s", "audio/mpeg")).toBe("recordings/s.mp3");
  });

  it("retries a missing copy only after a pause, with a recording id, and not forever", () => {
    const base = { call_session_id: "s", recording_id: "r", r2_key: null, size_bytes: null, content_type: null, stored_at: null, attempts: 1, last_attempt_at: "2026-12-01T10:00:00.000Z" };
    const at = (iso: string) => new Date(iso);
    expect(needsRetry(base, at("2026-12-01T10:01:00.000Z"))).toBe(false);
    expect(needsRetry(base, at("2026-12-01T10:06:00.000Z"))).toBe(true);
    expect(needsRetry({ ...base, recording_id: null }, at("2026-12-02T10:00:00.000Z"))).toBe(false);
    expect(needsRetry({ ...base, attempts: 10 }, at("2026-12-02T10:00:00.000Z"))).toBe(false);
    expect(needsRetry({ ...base, stored_at: "x" }, at("2026-12-02T10:00:00.000Z"))).toBe(false);
    expect(needsRetry(null)).toBe(false);
  });
});

describe("transcript", () => {
  const messages = [
    { role: "assistant", content: "Hello, this is Hazel.", timestamp: "2026-12-01T10:00:02.000Z" },
    { role: "user", content: "Hi, it is Alex.", timestamp: "2026-12-01T10:00:09.000Z" },
    { role: "tool", content: "" },
    { content: "no role" },
  ];

  it("stores the messages of call.conversation.ended in order", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "hangup", messages }));
    const stored = await getTranscript(env.DB, "sess-1");
    expect(stored).toEqual([
      { role: "assistant", content: "Hello, this is Hazel.", sentAt: "2026-12-01T10:00:02.000Z" },
      { role: "user", content: "Hi, it is Alex.", sentAt: "2026-12-01T10:00:09.000Z" },
      { role: "unknown", content: "no role", sentAt: null },
    ]);
  });

  it("stores the transcript and then hangs up the call, but keeps the transcript when the call is handed on", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "timeout", messages }, "e1"));
    expect(await getTranscript(env.DB, "sess-1")).toHaveLength(3);
    expect(telnyx.actions().filter((a) => a === "hangup")).toHaveLength(1);
    await send(callEvent("call.conversation.ended", { conversation_id: "conv-1", reason: "transfer", messages }, "e2"));
    expect(telnyx.actions().filter((a) => a === "hangup")).toHaveLength(1);
  });

  it("is safe to repeat", async () => {
    await send(callEvent("call.conversation.ended", { messages }, "x1"));
    await send(callEvent("call.conversation.ended", { messages }, "x2"));
    expect(await getTranscript(env.DB, "sess-1")).toHaveLength(3);
  });

  it("tolerates a missing or odd messages field and numeric timestamps", () => {
    expect(parseTranscript(undefined)).toEqual([]);
    expect(parseTranscript("nope")).toEqual([]);
    expect(parseTranscript([null, 4, { content: 5 }, { role: "user", content: "x", timestamp: 1_764_583_200 }])).toEqual([
      { role: "user", content: "x", sentAt: "2025-12-01T10:00:00.000Z" },
    ]);
  });
});
