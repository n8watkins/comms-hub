import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { CallRow } from "../src/calls";
import { composeVoicemailEmail, voicemailReason } from "../src/voicemail";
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

describe("voicemail transcript in the email", () => {
  const call: CallRow = {
    call_session_id: "sess-v",
    call_control_id: "cc",
    from_number: "+15555550100",
    to_number: "+15555550199",
    caller_name: "Alex Example",
    received_at: "2026-12-01T10:00:00.000Z",
    started_at: "2026-12-01T10:00:00.000Z",
    answered_at: null,
    duration_secs: null,
    recording_secs: 30,
    screening: "clear",
    route: "voicemail",
    fallback_reason: "daily_limit",
    status: "completed",
    answered_by: null,
    app_ring_secs: null,
    cell_ring_secs: null,
    human_leg_control_id: null,
  };
  const ctx = { call, recordingSecs: 30, viewUrl: "https://hub.example.test/calls/sess-v/1/x", blockUrl: "https://hub.example.test/blocklist?x=1", assistantName: "Hazel" };

  it("shows what they said under the transcript icon, wrapping long words, with Listen and no Read transcript", () => {
    const mail = composeVoicemailEmail({
      ...ctx,
      assetOrigin: "https://hub.example.test",
      voicemailTranscript: { status: "ready", text: "Hi, it's Alex <b>about</b> the role. Call me back at www.evil.test please." },
    });
    expect(mail.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-transcript-gray\.png" width="16" height="16"[^>]*>What they said</);
    expect(mail.html).toMatch(/overflow-wrap:break-word;word-break:normal">&ldquo;Hi, it/);
    expect(mail.html).toContain("&ldquo;Hi, it&#39;s Alex &lt;b&gt;about&lt;/b&gt; the role. Call me back at [link removed]&nbsp;please.&rdquo;");
    expect(mail.html).not.toContain("evil.test");
    expect(mail.html).toMatch(/<a [^>]*background:#ffffff;color:#0b5cc9;border:2px solid #b9c6da[^>]*><img [^>]*icon-listen-blue\.png[^>]*>Listen</);
    expect(mail.html).not.toMatch(/background:#0b5cc9/);
    // The words are already in the email: no Read transcript button repeating them.
    expect(mail.html).not.toContain(">Read transcript</a>");
    expect(mail.text).not.toContain("Read transcript:");
    expect(mail.text).toMatch(/Listen: https:\/\/hub\.example\.test\/calls\/sess-v\/1\/x#recording/);
    expect(mail.text).toContain('What they said:\n"Hi, it\'s Alex <b>about</b> the role.');
    expect(mail.html).toMatch(/<div style="display:none[^>]*>n8builds\.dev\. Voicemail: daily spending limit reached\. 30 s message\. &quot;Hi, it/);
    // What they said comes before the next step and its actions.
    expect(mail.html.indexOf(">What they said<")).toBeLessThan(mail.html.indexOf(">Next step<"));
  });

  it("says plainly when the number is on the voicemail list, and offers its undo", () => {
    const listed: CallRow = { ...call, screening: "clear", fallback_reason: "voicemail_list" };
    const mail = composeVoicemailEmail({
      ...ctx,
      call: listed,
      actions: [
        { kind: "block", label: "Block", href: "https://hub.example.test/blocklist?b=1", explain: "Block rejects calls before anyone answers: no voicemail, no cost." },
        { kind: "unvoicemail", label: "Let Hazel answer", href: "https://hub.example.test/blocklist?u=1", explain: "Let Hazel answer takes this number off your voicemail list." },
      ],
    });
    expect(mail.html).toContain("Voicemail: on your voicemail&nbsp;list");
    expect(mail.text).toContain("This number is on your voicemail list, so Hazel did not pick up.");
    expect(mail.html).toContain(">Let Hazel answer</a>");
    expect(mail.html).toMatch(/border:2px solid #b9c6da;[^"]*"[^>]*>Let Hazel answer<\/a>/);
    expect(voicemailReason(listed, "Hazel")).toBe("This number is on your voicemail list, so Hazel did not pick up.");
  });

  it("shows the number actions as quiet links on an ordinary voicemail, and names a known contact", () => {
    const plain: CallRow = { ...call, screening: "clear", fallback_reason: "daily_limit" };
    const mail = composeVoicemailEmail({
      ...ctx,
      call: plain,
      contactName: "Jordan Sample",
      actions: [{ kind: "block", label: "Block", href: "https://hub.example.test/blocklist?b=1", explain: "Block rejects calls before anyone answers: no voicemail, no cost." }],
    });
    expect(mail.html).toMatch(/text-decoration:underline">Block<\/a>/);
    expect(mail.html).toContain(">Jordan Sample</div>");
    expect(mail.text).toContain("Jordan Sample\nNumber matches your contact: Jordan Sample\nCallback: (555) 555-0100 (No verification sent)");
  });

  it("says the transcript is not ready yet, and offers only Listen", () => {
    const mail = composeVoicemailEmail({ ...ctx, voicemailTranscript: { status: "pending" } });
    expect(mail.html).toContain(">What they said<");
    expect(mail.html).toContain("The transcript is not ready yet. Listen to the message&nbsp;instead.");
    expect(mail.html).not.toContain(">Read transcript</a>");
    expect(mail.text).toContain("The transcript is not ready yet. Listen to the message instead.");
  });

  it("shows no block at all when there is no transcript, and treats empty text as none", () => {
    for (const t of [undefined, null, { status: "ready" as const, text: "   " }]) {
      const mail = composeVoicemailEmail({ ...ctx, voicemailTranscript: t });
      expect(mail.html).not.toContain("What they said");
      expect(mail.html).not.toContain(">Read transcript</a>");
      expect(mail.html).toContain(">Listen</a>");
    }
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
    expect(mail.text).toMatch(/Listen: https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+#recording/);
    expect(mail.text).toMatch(/Block: https:\/\/hub\.example\.test\/blocklist\?action=block&number=%2B15555550100/);
    expect(mail.text).toMatch(/Send to voicemail: https:\/\/hub\.example\.test\/blocklist\?action=voicemail&number=%2B15555550100/);
    expect(mail.text).toMatch(/Open in call history: https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+\n/);
    expect(mail.html).toContain(">Listen</a>");
    // Block and Send to voicemail sit inside the next step, as on every call email.
    expect(mail.html.indexOf(">Block</a>")).toBeGreaterThan(mail.html.indexOf(">Next step<"));
    expect(mail.html).toContain("Listen to the&nbsp;message.");
    expect(mail.html).toContain("Voicemail: flagged as likely&nbsp;spam");
    expect(mail.html).toContain('src="https://hub.example.test/brand/n8-tile-72.png"');
    // The caller ID name is the heading; the number once, labeled, with the carrier's verdict that
    // call.initiated carried (shaken_stir_attestation "A").
    expect(mail.text).toContain("Alex Example\nCallback: (555) 555-0100 (Number verified by carrier)\n");
    // A call flagged as spam gets the number actions as buttons.
    expect(mail.html).toMatch(/border:2px solid #e8b4ae;[^"]*"><img src="https:\/\/hub\.example\.test\/brand\/icon-block-red\.png"[^>]*>Block<\/a>/);
    // VOICEMAIL_TRANSCRIPTION is off by default: no What they said block and no Read transcript button
    // (test/transcribe.test.ts covers it switched on).
    expect(mail.html).not.toContain("What they said");
    expect(mail.html).not.toContain(">Read transcript</a>");
    const row = await env.DB.prepare("SELECT voicemail_emailed_at FROM calls WHERE call_session_id = 'sess-1'").first<{ voicemail_emailed_at: string | null }>();
    expect(row?.voicemail_emailed_at).toBeTruthy();
  });

  it("links the call in the Hub when HUB_URL is set, and offers the undo for a listed number", async () => {
    await flaggedCall();
    await env.DB.prepare("INSERT INTO voicemail_numbers (number, created_at) VALUES ('+15555550100', 'x')").run();
    testEnv = { ...testEnv, HUB_URL: "https://calls.example.test" };
    await send(saved());
    const mail = sent[0]!;
    expect(mail.text).toContain("Open in call history: https://calls.example.test/call/sess-1\n");
    expect(mail.text).toMatch(/Let Hazel answer: https:\/\/hub\.example\.test\/blocklist\?action=unvoicemail&number=%2B15555550100/);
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
