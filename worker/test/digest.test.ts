// CALL_EMAILS (each, daily, both), the daily "Today's calls" list sent by the cron job exactly once a
// day, and the translated summaries (spoken_language) in the summary email, its plain text, the call
// page and the list.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { CallRow } from "../src/calls";
import { renderCallPage } from "../src/callpage";
import { composeDigestEmail, digestItem, emailsEachCall, readCallEmails, runDailyDigest, type DigestDeps } from "../src/digest";
import { scheduledJobs } from "../src/index";
import { composeSummaryEmail, needsEmailNow } from "../src/summaryemail";
import { normalizeSummary, parseLanguage, translationNote } from "../src/summaryfields";
import { emailVoicemail } from "../src/voicemail";
import { FakeTelnyx, TEST_LINK_SECRET, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type SentEmail, type TestKeys } from "./helpers";

// Tuesday, Dec 8 2026 in Los Angeles is PST (UTC-8): 18:05 there is 02:05 UTC on Dec 9.
const AT_1805 = new Date("2026-12-09T02:05:00.000Z");
const AT_1750 = new Date("2026-12-09T01:50:00.000Z");
const AT_2340 = new Date("2026-12-09T07:40:00.000Z");
const NEXT_DAY_0010 = new Date("2026-12-09T08:10:00.000Z");
const NEXT_DAY_1805 = new Date("2026-12-10T02:05:00.000Z");

let sent: SentEmail[];
let logged: Array<Record<string, unknown>>;
let failSend = false;

beforeEach(async () => {
  await resetDb();
  sent = [];
  logged = [];
  failSend = false;
});

function deps(over: Partial<DigestDeps> = {}): DigestDeps {
  return {
    db: env.DB,
    send: (email) => {
      if (failSend) return Promise.reject(new Error("email down"));
      sent.push({ to: "owner@example.test", from: { email: "calls@example.test", name: "Comms Hub" }, ...email });
      return Promise.resolve();
    },
    callEmails: "daily",
    digestTime: "18:00",
    linkSecret: TEST_LINK_SECRET,
    workerUrl: "https://hub.example.test",
    hubUrl: "",
    assistantName: "Hazel",
    centsPerMinute: 5.7,
    log: (event, data) => logged.push({ event, ...data }),
    ...over,
  };
}

interface CallSeed {
  id: string;
  receivedAt: string;
  route?: string;
  from?: string;
  durationSecs?: number | null;
  recordingSecs?: number | null;
  answered?: boolean;
  callerName?: string | null;
  transcript?: string | null;
  direction?: string;
  summary?: Record<string, unknown>;
}

async function addCall(s: CallSeed): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, direction, started_at, received_at, route, status, answered_at, duration_secs, recording_secs, caller_name, voicemail_transcript, voicemail_transcript_status, updated_at)
     VALUES (?1, ?2, ?3, '+15555550199', ?4, ?5, ?5, ?6, 'completed', ?7, ?8, ?9, ?10, ?11, ?12, ?5)`,
  )
    .bind(
      s.id,
      `cc-${s.id}`,
      s.from ?? "+15555550100",
      s.direction ?? "incoming",
      s.receivedAt,
      s.route ?? "assistant",
      s.answered === false ? null : s.receivedAt,
      s.durationSecs ?? null,
      s.recordingSecs ?? null,
      s.callerName ?? null,
      s.transcript ?? null,
      s.transcript ? "ready" : null,
    )
    .run();
  if (s.summary) {
    await env.DB.prepare("INSERT INTO insights (conversation_id, call_session_id, matched_by, summary_json, received_at) VALUES (?1, ?2, 'id', ?3, ?4)")
      .bind(`conv-${s.id}`, s.id, JSON.stringify(s.summary), s.receivedAt)
      .run();
  }
}

const RECRUITER = {
  caller_name: "Alex Example",
  caller_type: "recruiter",
  organization: "Example Recruiting",
  gist: "Calling about a platform engineering role at a fintech client. Wants a call this week.",
  ended_by: "message_taken",
  flags: [],
};

const SPANISH = {
  caller_name: "Maria Sample",
  caller_type: "client",
  gist: "Wants a quote for a small business website.",
  ended_by: "message_taken",
  spoken_language: "Spanish",
  flags: [],
};

const PITCH = { caller_name: "Sam Seller", caller_type: "sales", gist: "Selling search ads.", ended_by: "assistant_ended_early", flags: ["sales_pitch"] };

/** Three calls on Dec 8 (PST): a recruiter, a Spanish-speaking client, a sales pitch; and a voicemail. */
async function seedDay(): Promise<void> {
  await addCall({ id: "s-1", receivedAt: "2026-12-08T17:14:00.000Z", durationSecs: 150, summary: RECRUITER });
  await addCall({ id: "s-2", receivedAt: "2026-12-08T19:30:00.000Z", from: "+15555550101", durationSecs: 61, summary: SPANISH });
  await addCall({ id: "s-3", receivedAt: "2026-12-08T21:00:00.000Z", from: "+15555550102", durationSecs: 40, summary: PITCH });
  await addCall({ id: "s-4", receivedAt: "2026-12-08T23:45:00.000Z", from: "+15555550103", route: "voicemail", answered: false, recordingSecs: 22, transcript: "Hi, it is Jordan. Please call me back about the invoice." });
}

describe("CALL_EMAILS", () => {
  it("reads each, daily and both; anything else is each, logged when it was set", () => {
    const log: string[] = [];
    expect(readCallEmails("daily")).toBe("daily");
    expect(readCallEmails(" Both ")).toBe("both");
    expect(readCallEmails(undefined)).toBe("each");
    expect(readCallEmails("weekly", (e) => log.push(e))).toBe("each");
    expect(log).toEqual(["config_error"]);
  });

  it("emails each call except in daily mode, where only a call that needs it now goes out", () => {
    expect(emailsEachCall("each", false)).toBe(true);
    expect(emailsEachCall("both", false)).toBe(true);
    expect(emailsEachCall("daily", false)).toBe(false);
    expect(emailsEachCall("daily", true)).toBe(true);
  });

  it("counts block-worthy, crisis and official flags as needing an email now, and not the amber notes", () => {
    expect(needsEmailNow(normalizeSummary({ flags: ["sales_pitch"] }))).toBe(true);
    expect(needsEmailNow(normalizeSummary({ flags: ["refused_to_identify"] }))).toBe(true);
    expect(needsEmailNow(normalizeSummary({ flags: ["crisis"] }))).toBe(true);
    expect(needsEmailNow(normalizeSummary({ flags: ["legal_or_official"] }))).toBe(true);
    expect(needsEmailNow(normalizeSummary({ flags: ["off_topic", "wrong_number", "silent"] }))).toBe(false);
    expect(needsEmailNow(normalizeSummary({}))).toBe(false);
  });
});

describe("the summary email in each mode", () => {
  let keys: TestKeys;
  const worker = makeWorker(new FakeTelnyx());

  beforeEach(async () => {
    keys = await makeKeys();
  });

  async function deliver(mode: string, summary: Record<string, unknown>, id = "s-i"): Promise<string> {
    await addCall({ id, receivedAt: new Date(Date.now() - 60_000).toISOString(), durationSecs: 90 });
    const testEnv = makeEnv(keys, sent, {}, { CALL_EMAILS: mode });
    const raw = JSON.stringify({
      event_type: "conversation_insight_result",
      payload: { conversation_id: `conv-${id}`, call_session_id: id, results: [{ result: JSON.stringify(summary) }] },
    });
    const res = await worker.fetch(await signedRequest(keys, "/telnyx/insight", raw), testEnv);
    expect(res.status).toBe(200);
    return res.text();
  }

  it("each: every call is emailed at once", async () => {
    expect(await deliver("each", RECRUITER)).toBe("emailed");
    expect(sent).toHaveLength(1);
  });

  it("both: every call is emailed at once too", async () => {
    expect(await deliver("both", RECRUITER)).toBe("emailed");
    expect(sent).toHaveLength(1);
  });

  it("daily: an ordinary call is stored for the list and not emailed", async () => {
    expect(await deliver("daily", RECRUITER)).toBe("deferred");
    expect(sent).toHaveLength(0);
    const row = await env.DB.prepare("SELECT summary_json, email_claimed_at, emailed_at FROM insights WHERE conversation_id = 'conv-s-i'").first<Record<string, string | null>>();
    expect((JSON.parse(String(row?.summary_json)) as { caller_name: string }).caller_name).toBe("Alex Example");
    expect(row?.email_claimed_at).toBeNull();
    expect(row?.emailed_at).toBeNull();
  });

  it("daily: a call with only an amber note still waits for the list", async () => {
    expect(await deliver("daily", { ...RECRUITER, flags: ["off_topic"] })).toBe("deferred");
    expect(sent).toHaveLength(0);
  });

  it("daily: a block-worthy, crisis or official call is still emailed at once, exactly once", async () => {
    expect(await deliver("daily", PITCH, "s-pitch")).toBe("emailed");
    expect(await deliver("daily", { ...RECRUITER, flags: ["crisis"] }, "s-crisis")).toBe("emailed");
    expect(await deliver("daily", { ...RECRUITER, flags: ["legal_or_official"] }, "s-legal")).toBe("emailed");
    expect(sent.map((m) => m.subject)).toEqual([expect.stringMatching(/^Sales: Sam Seller/), expect.stringMatching(/^Crisis call:/), expect.stringMatching(/^Legal or official:/)]);
  });
});

describe("the voicemail email in each mode", () => {
  const vmDeps = (callEmails?: "each" | "daily" | "both") => ({
    db: env.DB,
    send: (email: { subject: string; text: string; html: string }) => {
      sent.push({ to: "owner@example.test", from: { email: "calls@example.test", name: "Comms Hub" }, ...email });
      return Promise.resolve();
    },
    origin: "https://hub.example.test",
    linkSecret: TEST_LINK_SECRET,
    log: () => undefined,
    callEmails,
  });

  it("daily: no email of its own and no claim, so the list carries it", async () => {
    await addCall({ id: "s-vm", receivedAt: new Date().toISOString(), route: "voicemail", answered: false, recordingSecs: 20 });
    expect(await emailVoicemail(vmDeps("daily"), "s-vm", 20)).toBe("deferred");
    expect(sent).toHaveLength(0);
    expect(await env.DB.prepare("SELECT voicemail_claimed_at FROM calls WHERE call_session_id = 's-vm'").first("voicemail_claimed_at")).toBeNull();
  });

  it("each and both: emailed once", async () => {
    await addCall({ id: "s-vm1", receivedAt: new Date().toISOString(), route: "voicemail", answered: false, recordingSecs: 20 });
    await addCall({ id: "s-vm2", receivedAt: new Date().toISOString(), route: "voicemail", answered: false, recordingSecs: 20 });
    expect(await emailVoicemail(vmDeps("each"), "s-vm1", 20)).toBe("emailed");
    expect(await emailVoicemail(vmDeps("both"), "s-vm2", 20)).toBe("emailed");
    expect(await emailVoicemail(vmDeps(), "s-vm2", 20)).toBe("duplicate");
    expect(sent).toHaveLength(2);
  });
});

describe("the daily list", () => {
  it("is off in each mode: nothing is claimed or sent", async () => {
    await seedDay();
    expect(await runDailyDigest(deps({ callEmails: "each" }), AT_1805)).toBe("off");
    expect(sent).toHaveLength(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM call_digests").first("n")).toBe(0);
  });

  it("waits for DIGEST_TIME, Los Angeles time", async () => {
    await seedDay();
    expect(await runDailyDigest(deps(), AT_1750)).toBe("not_due");
    expect(await runDailyDigest(deps({ digestTime: "19:00" }), AT_1805)).toBe("not_due");
    expect(sent).toHaveLength(0);
  });

  it("is sent once with every call of the day: who, outcome, length, cost, flags, summary and a link to each call", async () => {
    await seedDay();
    expect(await runDailyDigest(deps(), AT_1805)).toBe("sent");
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.subject).toBe("Today's calls: 4 calls, 1 flagged");

    const t = mail.text;
    expect(t).toContain("Today's calls: 4 calls since Mon, Dec 7, 5:55 PM PST. About $0.34 in all.");
    // In the order they came in, each with its time, outcome, name, length and cost.
    const order = ["9:14 AM. Message taken", "11:30 AM. Message taken", "1:00 PM. Hazel ended the call early", "3:45 PM. Voicemail"].map((s) => t.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t).toContain("9:14 AM. Message taken\nAlex Example\n2 min 30 s call, about $0.17\n");
    expect(t).toContain("FLAGGED: Sales pitch");
    expect(t).toContain("Calling about a platform engineering role at a fintech client.");
    expect(t).toContain("Maria Sample");
    expect(t).toContain("Spoken in Spanish, translated");
    expect(t).toContain('"Hi, it is Jordan. Please call me back about the invoice."');
    expect(t).toContain("22 s message");
    expect((t.match(/Open in call history: https:\/\/hub\.example\.test\/calls\/s-\d\//g) ?? []).length).toBe(4);
    // Every amount is dollars and cents.
    expect(t).not.toMatch(/\d+ cents/);

    const h = mail.html;
    expect(h).toContain("n8builds.dev");
    expect(h).toContain("4 calls");
    expect(h).toContain("Sales pitch");
    expect(h).toContain("Spoken in Spanish, translated");
    expect(h).toContain("about $0.17");
    expect(h).toContain("https://hub.example.test/brand/");
    expect((h.match(/Open in call history/g) ?? []).length).toBe(4);
    // Each panel is titled with the time and what happened.
    expect(h).toContain("1:00 PM · Hazel ended the call early");

    const row = await env.DB.prepare("SELECT day_key, sent_at, call_count, window_start, window_end FROM call_digests").first<Record<string, unknown>>();
    expect(row).toMatchObject({ day_key: "2026-12-08", call_count: 4, window_end: "2026-12-09T01:55:00.000Z", window_start: "2026-12-08T01:55:00.000Z" });
    expect(row?.sent_at).not.toBeNull();
  });

  it("is sent once even when the cron runs twice, at the same moment or again later that day", async () => {
    await seedDay();
    const results = await Promise.all([runDailyDigest(deps(), AT_1805), runDailyDigest(deps(), AT_1805)]);
    expect(results.sort()).toEqual(["sent", "taken"]);
    expect(await runDailyDigest(deps(), new Date(AT_1805.getTime() + 15 * 60_000))).toBe("taken");
    expect(await runDailyDigest(deps(), AT_2340)).toBe("taken");
    expect(sent).toHaveLength(1);
  });

  it("still goes out when the cron is late, and the next day waits for its own time", async () => {
    await seedDay();
    expect(await runDailyDigest(deps(), AT_2340)).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(await runDailyDigest(deps(), NEXT_DAY_0010)).toBe("not_due");
    expect(sent).toHaveLength(1);
  });

  it("sends nothing on a day without calls, and marks the day done", async () => {
    expect(await runDailyDigest(deps(), AT_1805)).toBe("empty");
    expect(sent).toHaveLength(0);
    expect(await env.DB.prepare("SELECT call_count FROM call_digests WHERE day_key = '2026-12-08' AND sent_at IS NOT NULL").first("call_count")).toBe(0);
    expect(await runDailyDigest(deps(), AT_2340)).toBe("taken");
    expect(sent).toHaveLength(0);
  });

  it("leaves out outgoing calls, calls with no route yet and calls from before the window", async () => {
    await addCall({ id: "s-out", receivedAt: "2026-12-08T20:00:00.000Z", direction: "outgoing", summary: RECRUITER });
    await env.DB.prepare("INSERT INTO calls (call_session_id, from_number, received_at, updated_at) VALUES ('s-ringing', '+15555550104', '2026-12-08T20:00:00.000Z', '2026-12-08T20:00:00.000Z')").run();
    await addCall({ id: "s-old", receivedAt: "2026-12-07T20:00:00.000Z", summary: RECRUITER });
    // Ends less than ten minutes before the run: it waits for the next list, with its summary.
    await addCall({ id: "s-late", receivedAt: "2026-12-09T02:00:00.000Z", summary: RECRUITER });
    expect(await runDailyDigest(deps(), AT_1805)).toBe("empty");
    expect(sent).toHaveLength(0);
  });

  it("starts where the previous list ended, so no call is listed twice or missed", async () => {
    await seedDay();
    expect(await runDailyDigest(deps(), AT_1805)).toBe("sent");
    await addCall({ id: "s-5", receivedAt: "2026-12-09T02:00:00.000Z", from: "+15555550105", durationSecs: 30, summary: { ...RECRUITER, caller_name: "Riley Late" } });
    await addCall({ id: "s-6", receivedAt: "2026-12-09T18:00:00.000Z", from: "+15555550106", durationSecs: 30, summary: { ...RECRUITER, caller_name: "Casey Next" } });
    expect(await runDailyDigest(deps(), NEXT_DAY_1805)).toBe("sent");
    expect(sent).toHaveLength(2);
    const second = sent[1]!.text;
    expect(second).toContain("Riley Late");
    expect(second).toContain("Casey Next");
    expect(second).not.toContain("Alex Example");
    // The call from the evening before is marked with its day.
    expect(second).toContain("Tue 6:00 PM. Message taken");
    expect(sent[1]!.subject).toBe("Today's calls: 2 calls");
  });

  it("tries again on the next run when the email fails, and takes over a claim left by a run that died", async () => {
    await seedDay();
    failSend = true;
    await expect(runDailyDigest(deps(), AT_1805)).rejects.toThrow("email down");
    expect(await env.DB.prepare("SELECT claimed_at FROM call_digests").first("claimed_at")).toBeNull();
    failSend = false;
    expect(await runDailyDigest(deps(), new Date(AT_1805.getTime() + 15 * 60_000))).toBe("sent");
    expect(sent).toHaveLength(1);

    await resetDb();
    sent = [];
    await seedDay();
    // A run claimed the day a minute ago and is still sending: leave it.
    await env.DB.prepare("INSERT INTO call_digests (day_key, claimed_at) VALUES ('2026-12-08', ?1)").bind(new Date(AT_1805.getTime() - 60_000).toISOString()).run();
    expect(await runDailyDigest(deps(), AT_1805)).toBe("taken");
    // Five minutes later it is clearly gone: take over.
    expect(await runDailyDigest(deps(), new Date(AT_1805.getTime() + 4 * 60_000))).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("is a job of the cron trigger, reading CALL_EMAILS and DIGEST_TIME from the Worker's settings", async () => {
    await seedDay();
    const keys = await makeKeys();
    const testEnv = makeEnv(keys, sent, {}, { CALL_EMAILS: "both", DIGEST_TIME: "18:00", WORKER_URL: "https://hub.example.test" });
    const job = scheduledJobs(testEnv, () => null, () => AT_1805).find((j) => j.name === "daily_digest");
    expect(await job?.run()).toBe("sent");
    expect(await job?.run()).toBe("taken");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.from).toEqual({ email: "calls@example.test", name: "Comms Hub" });
    expect(sent[0]!.subject).toBe("Today's calls: 4 calls, 1 flagged");
  });

  it("escapes what callers said and drops links", () => {
    const call = { ...callRow("s-x"), caller_name: null };
    const item = digestItem(
      { call, summary: { caller_name: "<b>Eve</b>", gist: "See www.evil.test now <script>", flags: [] }, contactName: null, href: null },
      { listDayKey: "2026-12-01", centsPerMinute: 5.7 },
    );
    const mail = composeDigestEmail({ items: [item], now: AT_1805, windowStart: "2026-12-08T01:55:00.000Z" });
    expect(mail.html).not.toContain("<b>Eve</b>");
    expect(mail.html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
    expect(mail.html).not.toContain("www.evil.test");
    expect(mail.html).not.toContain("<script>");
  });
});

function callRow(id: string): CallRow {
  return {
    call_session_id: id,
    call_control_id: "cc",
    from_number: "+15555550100",
    to_number: "+15555550199",
    caller_name: "ALEX EXAMPLE",
    received_at: "2026-12-01T18:00:00.000Z",
    started_at: "2026-12-01T18:00:00.000Z",
    answered_at: "2026-12-01T18:00:01.000Z",
    duration_secs: 95,
    recording_secs: null,
    screening: "clear",
    route: "assistant",
    fallback_reason: null,
    status: "completed",
    answered_by: null,
    app_ring_secs: null,
    cell_ring_secs: null,
    human_leg_control_id: null,
  };
}

describe("translated summaries", () => {
  it("reads spoken_language: a language name, nothing for English, junk or a sentence", () => {
    expect(parseLanguage("Spanish")).toBe("Spanish");
    expect(parseLanguage("spanish")).toBe("Spanish");
    expect(parseLanguage("Spanish and English")).toBe("Spanish and English");
    expect(parseLanguage("Haitian Creole")).toBe("Haitian Creole");
    for (const english of ["English", "english", "EN", "en-US", "", "not given", null, 3]) expect(parseLanguage(english)).toBe("");
    expect(parseLanguage("Spanish, see www.evil.test")).toBe("");
    expect(parseLanguage("<b>Spanish</b>")).toBe("");
    expect(parseLanguage("The caller spoke mostly Spanish but switched to English at the end of the call")).toBe("");
    expect(translationNote(normalizeSummary({ spoken_language: "Vietnamese" }))).toBe("Spoken in Vietnamese, translated");
    expect(translationNote(normalizeSummary({ spoken_language: "English" }))).toBe("");
    expect(translationNote(normalizeSummary({}))).toBe("");
  });

  const ctx = { match: { call: callRow("s-t"), how: "id" as const }, viewUrl: "https://hub.example.test/calls/s-t/1/x", centsPerMinute: 5.7, assistantName: "Hazel", assetOrigin: "https://hub.example.test" };

  it("say which language in the summary email, under the gist, in HTML and plain text", () => {
    const mail = composeSummaryEmail(SPANISH, ctx);
    // A quiet line right under the gist; its last two words stay together.
    expect(mail.html).toContain("Wants a quote for a small business&nbsp;website.</td></tr>\n<tr><td style=\"padding:4px 20px 0;");
    expect(mail.html).toContain(">Spoken in Spanish,&nbsp;translated</td></tr>");
    expect(mail.text).toContain("Wants a quote for a small business website.\nSpoken in Spanish, translated\n");

    const english = composeSummaryEmail({ ...SPANISH, spoken_language: "English" }, ctx);
    expect(english.html).not.toContain("Spoken in");
    expect(english.text).not.toContain("Spoken in");
  });

  it("are not marked on a silent call", () => {
    const mail = composeSummaryEmail({ spoken_language: "Spanish", flags: ["silent"], ended_by: "timed_out" }, ctx);
    expect(mail.text).not.toContain("Spoken in");
  });

  it("say which language on the call page, and that the transcript is as spoken", () => {
    const base = { call: callRow("s-t"), recording: null, audioUrl: null, actions: [], assistantName: "Hazel", centsPerMinute: 5.7, nonce: "n" };
    const messages = [
      { role: "assistant", content: "Hola, soy Hazel.", sentAt: null },
      { role: "user", content: "Quiero una cotización.", sentAt: null },
    ];
    const html = renderCallPage({ ...base, summary: normalizeSummary(SPANISH), messages });
    expect(html).toContain('<p class="about">Wants a quote for a small business website.</p>\n<p class="lang">Spoken in Spanish, translated</p>');
    expect(html).toContain('<p class="lang tlang">As spoken, in Spanish. The summary above is in English.</p>');
    expect(html).toContain("Quiero una cotización.");

    const english = renderCallPage({ ...base, summary: normalizeSummary({ ...SPANISH, spoken_language: "English" }), messages });
    expect(english).not.toContain('class="lang');
  });

  it("show the caller's job title beside the caller type", () => {
    const mail = composeSummaryEmail({ ...RECRUITER, caller_title: "Talent partner" }, ctx);
    expect(mail.text).toContain("Recruiter, Talent partner, Example Recruiting");
    expect(mail.html).toContain("Talent partner");
    const page = renderCallPage({ call: callRow("s-t"), summary: normalizeSummary({ ...RECRUITER, caller_title: "Talent partner" }), messages: [], recording: null, audioUrl: null, actions: [], centsPerMinute: 5.7, nonce: "n" });
    expect(page).toContain('<span class="nw">Talent partner</span>');
  });
});
