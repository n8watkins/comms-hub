import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { clean, parseInsightEvent } from "../src/summary";
import { composeSummaryEmail } from "../src/summaryemail";
import { FakeTelnyx, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type SentEmail, type TestKeys } from "./helpers";

let keys: TestKeys;
let sent: SentEmail[];
let testEnv: Env;
let failNext = false;
const worker = makeWorker(new FakeTelnyx());

beforeEach(async () => {
  await resetDb();
  keys = await makeKeys();
  sent = [];
  failNext = false;
  testEnv = makeEnv(keys, sent, { failSend: () => failNext });
});

const summary = {
  caller_name: "Alex Example",
  company: "Example Recruiting",
  caller_type: "recruiter",
  reason: "Role at a platform team, see https://jobs.example.test/123 for details",
  callback: "alex@example.test or +15555550142",
  good_times: "weekday mornings",
  suggested_next_step: "Reply by email this week",
  is_spam: false,
};

function body(overrides: Record<string, unknown> = {}, results: unknown[] = [{ insight_id: "i1", result: JSON.stringify(summary) }]) {
  return JSON.stringify({
    record_type: "event",
    event_type: "conversation_insight_result",
    payload: { conversation_id: "conv-1", status: "completed", insight_group_id: "g1", results, metadata: {}, ...overrides },
  });
}

async function post(raw: string, opts: { sign?: boolean; ts?: string } = {}) {
  return worker.fetch(await signedRequest(keys, "/telnyx/insight", raw, opts), testEnv);
}

async function addCall(sessionId: string, from: string, receivedAt: string, route = "assistant", controlId: string | null = null, conversationId: string | null = null) {
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, received_at, screening, route, conversation_id, updated_at)
     VALUES (?1, ?2, ?3, '+15555550199', ?4, 'clear', ?5, ?6, ?4)`,
  ).bind(sessionId, controlId, from, receivedAt, route, conversationId).run();
}

describe("POST /telnyx/insight", () => {
  it("rejects unsigned, mis-signed, tampered and stale deliveries", async () => {
    const raw = body();
    expect((await post(raw, { sign: false })).status).toBe(401);
    expect((await post(raw, { ts: String(Math.floor(Date.now() / 1000) - 600) })).status).toBe(401);
    const signed = await signedRequest(keys, "/telnyx/insight", raw);
    const tampered = new Request(signed.url, { method: "POST", headers: signed.headers, body: raw.replace("Example", "Evil") });
    expect((await worker.fetch(tampered, testEnv)).status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it("ignores other event types and rejects malformed bodies", async () => {
    expect(await (await post(JSON.stringify({ event_type: "something.else", payload: {} }))).text()).toBe("ignored");
    expect((await post("not json")).status).toBe(400);
    expect((await post(JSON.stringify({ event_type: "conversation_insight_result", payload: {} }))).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("stores the summary against the conversation and emails a plain, link-free summary", async () => {
    await addCall("sess-1", "+15555550100", new Date(Date.now() - 60_000).toISOString(), "assistant", "cc-1", "conv-1");
    const res = await post(body());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("emailed");
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.to).toBe("owner@example.test");
    expect(mail.from.email).toBe("calls@example.test");
    expect(mail.subject).toContain("Alex Example");
    expect(mail.text).toContain("(555) 555-0100");
    expect(mail.text).toContain("Example Recruiting");
    // The caller gave a different callback number: it comes first, then the number they called from.
    expect(mail.text).toContain("Callback: (555) 555-0142\nCalled from: (555) 555-0100 (No verification sent)\nEmail: alex@example.test");
    expect(mail.text).not.toContain("Reach them");
    expect(mail.text).toContain("Reply by email this week");
    // Links from the caller's words are stripped; the only links left are our own signed ones.
    const links = (mail.text + mail.html).match(/https?:\/\/[^\s"<]+/g) ?? [];
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toMatch(
        /^https:\/\/hub\.example\.test\/(blocklist\?action=(block|voicemail)&(amp;)?number=%2B15555550100&|calls\/sess-1\/\d+\/[\w-]+(#(recording|transcript))?$|brand\/(comms-tile-72|icon-[a-z]+-(blue|red|gray|white))\.png$|google\/save-contact\/[\w-]+\/\d+\/[\w-]+$)/,
      );
    }
    expect(mail.text + mail.html).toContain("[link removed]");
    expect(mail.text).toContain("Block: https://hub.example.test/blocklist?action=block");
    expect(mail.text).toContain("Send to voicemail: https://hub.example.test/blocklist?action=voicemail");
    expect(mail.html).toContain(">Block</a>");
    expect(mail.html).toContain(">Send to voicemail</a>");
    // Without HUB_URL, Open in call history opens the signed call page.
    expect(mail.text).toMatch(/Open in call history: https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+\n/);
    // This call has neither a recording nor a transcript yet, so neither is offered.
    expect(mail.html).not.toContain(">Listen</a>");
    expect(mail.html).not.toContain(">Read transcript</a>");
    expect(mail.html).toContain('src="https://hub.example.test/brand/comms-tile-72.png"');
  });

  it("links the Hub, and offers the undo for a number already on the voicemail list", async () => {
    await addCall("sess-1", "+15555550100", new Date(Date.now() - 60_000).toISOString(), "assistant", "cc-1", "conv-1");
    await env.DB.prepare("INSERT INTO voicemail_numbers (number, created_at) VALUES ('+15555550100', 'x')").run();
    testEnv = { ...testEnv, HUB_URL: "https://calls.example.test" };
    await post(body());
    const mail = sent[0]!;
    expect(mail.text).toContain("Open in call history: https://calls.example.test/call/sess-1\n");
    expect(mail.html).toMatch(/href="https:\/\/calls\.example\.test\/call\/sess-1"[^>]*>Open in call history<\/a>/);
    // On a list, the actions are buttons, each with its icon.
    expect(mail.html).toMatch(/action=unvoicemail[^"]*"[^>]*><img src="https:\/\/hub\.example\.test\/brand\/icon-answer-blue\.png"[^>]*>Let Hazel answer<\/a>/);
    expect(mail.html).toMatch(/action=block[^"]*"[^>]*><img src="https:\/\/hub\.example\.test\/brand\/icon-block-red\.png"[^>]*>Block<\/a>/);
  });

  it("shows the carrier's verdict and whose contact the number is", async () => {
    await addCall("sess-1", "+15555550100", new Date(Date.now() - 60_000).toISOString(), "assistant", "cc-1", "conv-1");
    await env.DB.prepare("UPDATE calls SET caller_attestation = 'A', caller_attestation_validated = 1").run();
    await env.DB.prepare(
      "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES ('+15555550100', 'people/c1', 'Jordan Sample', 'Jordan', '', NULL, 0, 'x')",
    ).run();
    await post(body());
    const mail = sent[0]!;
    expect(mail.text).toContain("Called from: (555) 555-0100 (Number verified by carrier)");
    expect(mail.text).toContain("Number matches your contact: Jordan Sample\nCaller said: Alex Example\n(Name differs from your contact)");
  });

  it("offers Listen and Read transcript when the call has a recording and a transcript", async () => {
    await addCall("sess-1", "+15555550100", new Date(Date.now() - 60_000).toISOString(), "assistant", "cc-1", "conv-1");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO transcript_messages VALUES ('sess-1', 0, 'assistant', 'Hello.', NULL)"),
      env.DB.prepare("INSERT INTO call_recordings (call_session_id, recording_id, created_at) VALUES ('sess-1', 'rec-1', 'x')"),
    ]);
    await post(body());
    const mail = sent[0]!;
    expect(mail.html).toMatch(/href="https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+#recording"[^>]*><img src="https:\/\/hub\.example\.test\/brand\/icon-listen-blue\.png"[^>]*>Listen<\/a>/);
    expect(mail.html).toMatch(/href="https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+#transcript"[^>]*><img src="https:\/\/hub\.example\.test\/brand\/icon-transcript-blue\.png"[^>]*>Read transcript<\/a>/);
    expect(mail.text).toMatch(/Listen: https:\/\/hub\.example\.test\/calls\/sess-1\/\d+\/[\w-]+#recording/);
    const stored = await env.DB.prepare("SELECT * FROM insights WHERE conversation_id = 'conv-1'").first<Record<string, unknown>>();
    expect(stored).toMatchObject({ call_session_id: "sess-1", matched_by: "id", insight_group_id: "g1" });
    expect(stored?.emailed_at).toBeTruthy();
  });

  it("does not email twice for a duplicate delivery", async () => {
    expect(await (await post(body())).text()).toBe("emailed");
    expect(await (await post(body())).text()).toBe("duplicate");
    expect(sent).toHaveLength(1);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM insights").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("sends only one email for concurrent deliveries", async () => {
    const outcomes = await Promise.all([post(body()), post(body()), post(body())].map(async (p) => (await p).text()));
    expect(sent).toHaveLength(1);
    expect(outcomes.filter((o) => o === "emailed")).toHaveLength(1);
  });

  it("returns 500 when email fails and lets the redelivery send it", async () => {
    failNext = true;
    expect((await post(body())).status).toBe(500);
    expect(sent).toHaveLength(0);
    failNext = false;
    expect(await (await post(body())).text()).toBe("emailed");
    expect(sent).toHaveLength(1);
  });

  it("matches the most recent unmatched assistant call when the insight carries no call id, and says so", async () => {
    await addCall("old", "+15555550111", new Date(Date.now() - 5 * 3600_000).toISOString());
    await addCall("vm", "+15555550122", new Date(Date.now() - 30_000).toISOString(), "voicemail");
    await addCall("sess-2", "+15555550133", new Date(Date.now() - 90_000).toISOString());
    await post(body());
    expect(sent[0]?.text).toContain("(555) 555-0133");
    expect(sent[0]?.text).toContain("Matched to this call by time. Check it is the right one.");
  });

  it("still emails when no call can be matched", async () => {
    await post(body());
    expect(sent[0]?.text).toContain("could not be matched to a call record");
  });

  it("does not email when the insight has no results", async () => {
    expect(await (await post(body({}, []))).text()).toBe("no-results");
    expect(sent).toHaveLength(0);
  });

  it("marks spam in the subject", async () => {
    await post(body({}, [{ insight_id: "i1", result: JSON.stringify({ ...summary, is_spam: true }) }]));
    expect(sent[0]?.subject.startsWith("Possible spam: ")).toBe(true);
  });
});

describe("parseInsightEvent", () => {
  it("accepts the shape in Telnyx's OpenAPI (data envelope, call ids)", () => {
    const event = parseInsightEvent({
      data: {
        event_type: "call.conversation_insights.generated",
        id: "evt-1",
        payload: { call_session_id: "sess-9", call_control_id: "cc-9", insight_group_id: "g", results: [{ insight_id: "i", result: { reason: "x" } }] },
      },
    });
    expect(event).toMatchObject({ conversationId: "sess-9", callHints: ["sess-9", "sess-9", "cc-9"], summary: { reason: "x" } });
  });

  it("treats a non-JSON result string as the reason and merges several results", () => {
    const event = parseInsightEvent(JSON.parse(body({}, [{ result: "plain text" }, { result: '{"company":"Acme"}' }])));
    expect(event).toMatchObject({ summary: { reason: "plain text", company: "Acme" } });
  });
});

describe("summary text", () => {
  it("removes links, control characters and long text", () => {
    expect(clean("see www.evil.test/x and http://a.test\nnext\u0007")).toBe("see [link removed] and [link removed] next");
    expect(clean("a".repeat(1000)).length).toBe(600);
  });

  it("escapes HTML and tolerates missing fields", () => {
    const mail = composeSummaryEmail({ caller_name: "<b>x</b>" }, { match: null, blockUrl: null, viewUrl: null, centsPerMinute: 5.7 });
    expect(mail.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>x</b>");
    // Facts that were not given are left out rather than listed as "not given".
    expect(mail.text).not.toContain("not given");
    expect(mail.html).not.toContain("not given");
  });
});

describe("call flags in the history", () => {
  it("stores known flags and how the call ended, so the history can be queried by flag", async () => {
    const flagged = { ...summary, flags: ["sales_pitch", "bogus", "refused_to_identify"], ended_by: "assistant_ended_early" };
    await post(body({}, [{ insight_id: "i1", result: JSON.stringify(flagged) }]));
    const rows = await env.DB.prepare("SELECT flag FROM insight_flags WHERE conversation_id = 'conv-1' ORDER BY flag").all<{ flag: string }>();
    expect(rows.results.map((r) => r.flag)).toEqual(["refused_to_identify", "sales_pitch"]);
    const stored = await env.DB.prepare("SELECT ended_by FROM insights WHERE conversation_id = 'conv-1'").first<{ ended_by: string }>();
    expect(stored?.ended_by).toBe("assistant_ended_early");
    const byFlag = await env.DB.prepare("SELECT conversation_id FROM insight_flags WHERE flag = 'sales_pitch'").all();
    expect(byFlag.results).toHaveLength(1);
    expect(sent[0]?.subject.startsWith("Sales:")).toBe(true);
  });

  it("stores no flags for an old-shape summary and a duplicate delivery adds none", async () => {
    await post(body());
    await post(body());
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM insight_flags").first<{ n: number }>();
    expect(n?.n).toBe(0);
    const stored = await env.DB.prepare("SELECT ended_by FROM insights WHERE conversation_id = 'conv-1'").first<{ ended_by: string | null }>();
    expect(stored?.ended_by).toBeNull();
  });
});
