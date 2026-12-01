import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { voicemailReason } from "../src/voicemail";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type SentEmail, type TestKeys } from "./helpers";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let sent: SentEmail[];
let failSend = false;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  await resetDb();
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  sent = [];
  failSend = false;
  testEnv = makeEnv(keys, sent, { failSend: () => failSend });
  worker = makeWorker(telnyx);
});

async function send(event: unknown): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), testEnv);
}

const RECORD_STATE = btoa(JSON.stringify({ c: "v3:cc-1", s: "record" }));

function saved(extra: Record<string, unknown> = {}, id?: string) {
  return callEvent(
    "call.recording.saved",
    {
      client_state: RECORD_STATE,
      recording_id: "rec-1",
      recording_started_at: "2026-12-01T10:00:08.000Z",
      recording_ended_at: "2026-12-01T10:00:38.000Z",
      recording_urls: { mp3: "https://rec.example.test/1.mp3" },
      ...extra,
    },
    id,
  );
}

async function flaggedCall(initiated: Record<string, unknown> = {}) {
  await send(callEvent("call.initiated", { ...INITIATED, call_screening_result: "spam_likely", ...initiated }));
}

describe("voicemail reason wording", () => {
  it("uses the configured name and falls back to the assistant", () => {
    const failed = { screening: "clear" as const, fallback_reason: "assistant_start_failed:x" };
    expect(voicemailReason(failed, "Nova")).toBe("Nova could not start on this call, so it went to voicemail.");
    expect(voicemailReason(failed, "")).toBe("The assistant could not start on this call, so it went to voicemail.");
    expect(voicemailReason({ screening: "flagged", fallback_reason: null }, undefined)).toBe(
      "Telnyx flagged the call as suspected spam, so the assistant did not pick up.",
    );
  });
});

describe("voicemail email", () => {
  it("emails the owner once with who, when, length, why, and the two links", async () => {
    await flaggedCall();
    expect((await send(saved())).status).toBe(200);
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toBe("owner@example.test");
    expect(mail.subject).toBe("Voicemail: Alex Example (30 s)");
    expect(mail.text).toContain("(555) 555-0100");
    expect(mail.text).not.toContain("+15555550100");
    expect(mail.text).toContain("30 s message");
    expect(mail.text).toContain("Telnyx flagged the call as suspected spam, so Hazel did not pick up.");
    // Dec 1 2026 10:00 UTC is 2:00 AM Pacific.
    expect(mail.text).toMatch(/Tue, Dec 1, 2:00 AM PST/);
    expect(mail.text).toMatch(/Listen: https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+/);
    expect(mail.text).toMatch(/Block this number: https:\/\/hub\.example\.test\/blocklist\?action=block&number=%2B15555550100/);
    expect(mail.html).toContain(">Listen</a>");
    expect(mail.html).toContain(">Block this number</a>");
    expect(mail.html).not.toContain("<img");
    const row = await env.DB.prepare("SELECT voicemail_emailed_at FROM calls WHERE call_session_id = 'sess-1'").first<{ voicemail_emailed_at: string | null }>();
    expect(row?.voicemail_emailed_at).toBeTruthy();
  });

  it("sends once for a redelivered event and for different events about the same call", async () => {
    await flaggedCall();
    const same = saved({}, "evt-same");
    await send(same);
    await send(same);
    await send(saved({}, "evt-other"));
    expect(sent).toHaveLength(1);
  });

  it("sends once for concurrent events", async () => {
    await flaggedCall();
    await Promise.all([send(saved({}, "e1")), send(saved({}, "e2")), send(saved({}, "e3"))]);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing for a recording shorter than two seconds", async () => {
    await flaggedCall();
    await send(saved({ recording_ended_at: "2026-12-01T10:00:09.000Z" }));
    expect(sent).toHaveLength(0);
    // The call is still hung up and the recording is still stored.
    expect(telnyx.last("hangup")).toBeDefined();
  });

  it("sends nothing when the call never produced a recording", async () => {
    await flaggedCall();
    await send(callEvent("call.hangup", { hangup_cause: "normal_clearing", start_time: "2026-12-01T10:00:00.000Z" }));
    expect(sent).toHaveLength(0);
  });

  it("sends nothing for the recording of an assistant call", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(saved({ client_state: undefined }));
    expect(sent).toHaveLength(0);
  });

  it("names a spending limit and an assistant that could not start", async () => {
    await send(callEvent("call.initiated", INITIATED));
    await send(callEvent("call.conversation.start_failed", { reason: "boom", client_state: btoa(JSON.stringify({ c: "v3:cc-1", s: "ai" })) }));
    await send(saved());
    expect(sent[0]?.text).toContain("Hazel could not start on this call, so it went to voicemail.");

    sent.length = 0;
    await env.DB.prepare("UPDATE calls SET fallback_reason = 'monthly_limit', voicemail_emailed_at = NULL, voicemail_claimed_at = NULL").run();
    await send(saved({}, "again"));
    expect(sent[0]?.text).toContain("The monthly spending limit was reached, so Hazel did not pick up.");
  });

  it("does not fail the event when the email cannot be sent, and a later event sends it", async () => {
    await flaggedCall();
    failSend = true;
    expect((await send(saved({}, "first"))).status).toBe(200);
    expect(sent).toHaveLength(0);
    failSend = false;
    await send(saved({}, "second"));
    expect(sent).toHaveLength(1);
  });

  it("escapes a hostile caller id name", async () => {
    await flaggedCall({ caller_id_name: '<script>alert(1)</script> http://evil.test/x' });
    await send(saved());
    expect(sent[0]?.html).not.toContain("<script>");
    expect(sent[0]?.html).not.toContain("evil.test");
  });
});
