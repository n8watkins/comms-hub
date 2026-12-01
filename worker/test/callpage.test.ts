import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { callMedia, parseRange, renderCallPage } from "../src/callpage";
import type { CallRow } from "../src/calls";
import { BRAND_PATH, iconBytes } from "../src/lines";
import { AUDIO_PATH, CALL_PAGE_PATH, buildCallLink, buildLink, verifyCallLink } from "../src/links";
import { FakeTelnyx, TEST_LINK_SECRET, makeEnv, makeKeys, makeWorker, resetDb, tamperSignature } from "./helpers";

const ORIGIN = "https://hub.example.test";
let telnyx: FakeTelnyx;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;
const AUDIO = new Uint8Array(Array.from({ length: 100 }, (_, i) => i));

beforeEach(async () => {
  await resetDb();
  for (const o of (await env.RECORDINGS.list()).objects) await env.RECORDINGS.delete(o.key);
  telnyx = new FakeTelnyx();
  testEnv = makeEnv(await makeKeys(), []);
  worker = makeWorker(telnyx);
});

async function get(url: string | null, init: RequestInit = {}): Promise<Response> {
  if (!url) throw new Error("no link");
  return worker.fetch(new Request(url, init), testEnv);
}

const view = (id = "sess-1", ttl = 3600, now?: number) => buildCallLink(ORIGIN, TEST_LINK_SECRET, "view", id, ttl, now);

async function seedCall(extra = "") {
  await env.DB.prepare(
    `INSERT INTO calls (call_session_id, call_control_id, from_number, to_number, caller_name, received_at, started_at, duration_secs, screening, route, status, updated_at${extra ? ", fallback_reason" : ""})
     VALUES ('sess-1', 'cc', '+15555550100', '+15555550199', 'Id <b>Name</b>', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z', 125, 'clear', 'assistant', 'completed', '2026-12-01T10:00:00.000Z'${extra ? `, '${extra}'` : ""})`,
  ).run();
}

async function seedAll() {
  await seedCall();
  await env.DB.prepare(
    "INSERT INTO insights (conversation_id, call_session_id, matched_by, summary_json, received_at) VALUES ('c1', 'sess-1', 'id', ?1, '2026-12-01T10:03:00.000Z')",
  )
    .bind(
      JSON.stringify({
        caller_name: "Alex <i>Example</i>",
        caller_type: "recruiter",
        organization: "Example Recruiting",
        hiring_company: "not given",
        role: "Platform engineer",
        gist: "Wants to talk about a role. See https://evil.test/x",
        missing: ["Pay", "Callback number"],
        suggested_next_step: "Reply by email",
        is_spam: false,
      }),
    )
    .run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO transcript_messages VALUES ('sess-1', 0, 'assistant', 'Hello, this is Hazel.', '2026-12-01T10:00:02.000Z')"),
    env.DB.prepare("INSERT INTO transcript_messages VALUES ('sess-1', 1, 'user', 'Hi <script>alert(1)</script>', '2026-12-01T10:01:05.000Z')"),
  ]);
}

async function seedAudio() {
  await env.RECORDINGS.put("recordings/sess-1.mp3", AUDIO, { httpMetadata: { contentType: "audio/mpeg" } });
  await env.DB.prepare(
    "INSERT INTO call_recordings (call_session_id, recording_id, r2_key, size_bytes, content_type, stored_at, attempts, created_at) VALUES ('sess-1', 'rec-1', 'recordings/sess-1.mp3', 100, 'audio/mpeg', '2026-12-01T10:03:00.000Z', 1, '2026-12-01T10:03:00.000Z')",
  ).run();
}

describe("call links", () => {
  it("round trip, and the action, id, expiry and signature are all bound", async () => {
    const link = (await view("abc-1"))!;
    expect(link).toMatch(/^https:\/\/hub\.example\.test\/calls\/abc-1\/\d+\/[\w-]+$/);
    const [, , , , id, exp, sig] = link.split("/") as [string, string, string, string, string, string, string];
    expect(await verifyCallLink(TEST_LINK_SECRET, "view", id, Number(exp), sig)).toBe("ok");
    expect(await verifyCallLink(TEST_LINK_SECRET, "audio", id, Number(exp), sig)).toBe("invalid");
    expect(await verifyCallLink(TEST_LINK_SECRET, "view", "abc-2", Number(exp), sig)).toBe("invalid");
    expect(await verifyCallLink(TEST_LINK_SECRET, "view", id, Number(exp) + 1, sig)).toBe("invalid");
    expect(await verifyCallLink("another-secret-0123456789", "view", id, Number(exp), sig)).toBe("invalid");
    expect(await verifyCallLink(TEST_LINK_SECRET, "view", id, Number(exp), sig, Number(exp) + 1)).toBe("expired");
  });

  it("match the link scripts/call-link.mjs prints (one test vector, computed with node:crypto)", async () => {
    const exp = 1_900_000_000;
    expect(await buildCallLink(ORIGIN, TEST_LINK_SECRET, "view", "sess-test-1", 0, exp)).toBe(
      `${ORIGIN}${CALL_PAGE_PATH}/sess-test-1/${exp}/knl5wfJTeLsuuUCB8REiKqEmXhzSlIVOfsgjb-s8Iq8`,
    );
  });

  it("refuses a bad session id and a short secret", async () => {
    expect(await buildCallLink(ORIGIN, TEST_LINK_SECRET, "view", "../x", 10)).toBeNull();
    expect(await buildCallLink(ORIGIN, "short", "view", "abc", 10)).toBeNull();
  });
});

describe("GET /calls/...", () => {
  it("shows who, when, route, summary, transcript, audio player and the block button", async () => {
    await seedAll();
    await seedAudio();
    const res = await get(await view());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h1>Alex &lt;i&gt;Example&lt;/i&gt;</h1>");
    expect(html).toContain('<p class="sub"><span class="nw">Recruiter</span> &middot; <span class="nw">Example Recruiting</span></p>');
    expect(html).toContain('<p class="sub"><span class="nw">(555) 555-0100</span></p>');
    expect(html).toContain('<span class="time">Tue, Dec 1, 2:00 AM PST</span>');
    expect(html).toContain('<span class="nw">2 min 5 s call</span> &middot; <span class="nw">about 17 cents</span>');
    expect(html).toContain("<b>Hazel answered</b>");
    expect(html).toMatch(/<span class="chip l-n8builds icon"><img src="\/brand\/n8builds-20\.png" srcset="\/brand\/n8builds-20\.png 1x, \/brand\/n8builds-40\.png 2x" width="20" height="20" alt="">N8 Builds<\/span>/);
    // The recording sits right under the summary card; the details and transcript follow.
    expect(html.indexOf('id="recording"')).toBeLessThan(html.indexOf("<h2>Details</h2>"));
    expect(html.indexOf("<h2>Details</h2>")).toBeLessThan(html.indexOf('id="transcript"'));
    expect(html).toContain(".card:target{");
    expect(html).toContain("Platform engineer");
    expect(html).toContain("[link removed]");
    expect(html).toContain("Pay");
    expect(html).toContain("Reply by email");
    // Transcript: Hazel and Caller, relative times from the start of the call.
    expect(html).toContain('<span class="who">Hazel · 0:02</span>Hello, this is Hazel.');
    expect(html).toContain('<span class="who">Caller · 1:05</span>Hi &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain("<script>");
    expect(html).toMatch(/<audio controls preload="metadata" src="https:\/\/hub\.example\.test\/audio\/sess-1\/\d+\/[\w-]+">/);
    expect(html).toMatch(/href="https:\/\/hub\.example\.test\/blocklist\?action=block&amp;number=%2B15555550100/);
    expect(html).toContain("Block this number");
  });

  it("offers Unblock for a blocked number", async () => {
    await seedAll();
    await env.DB.prepare("INSERT INTO blocked_numbers (number, created_at) VALUES ('+15555550100', 'x')").run();
    const html = await (await get(await view())).text();
    expect(html).toContain("Unblock this number");
    expect(html).toContain("action=unblock");
  });

  it("sends the private-page headers and a nonce-based CSP that allows only its own media", async () => {
    await seedAll();
    const res = await get(await view());
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /style-src 'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("media-src 'self'");
    expect(csp).toContain("img-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    const html = await res.text();
    expect(html).toContain(`<style nonce="${nonce}">`);
    expect(html).toContain('name="robots" content="noindex');
    expect(html).not.toMatch(/<script|<link/);
    // The only image is the line icon, from this Worker.
    for (const m of html.matchAll(/<img [^>]*src="([^"]+)"/g)) expect(m[1]).toMatch(/^\/brand\//);
    expect(html).not.toMatch(/ style="/);
    const second = (await get(await view())).headers.get("content-security-policy");
    expect(second).not.toBe(csp);
  });

  it("works for a call with no summary, transcript or recording", async () => {
    await seedCall("daily_limit");
    await env.DB.prepare("UPDATE calls SET route = 'voicemail'").run();
    const html = await (await get(await view())).text();
    expect(html).toContain("<b>Voicemail: daily spending limit reached</b>");
    // Only what exists is shown: no player, no transcript section, no empty details.
    expect(html).not.toContain("<audio");
    expect(html).not.toContain('id="recording"');
    expect(html).not.toContain('id="transcript"');
    expect(html).not.toContain("<h2>Details</h2>");
  });

  it("shows an assistant call without a saved transcript honestly", async () => {
    await seedCall();
    const html = await (await get(await view())).text();
    expect(html).toContain('id="transcript"');
    expect(html).toContain("No transcript was saved for this call.");
  });

  it("says the recording is still being saved, and retries the copy in the background", async () => {
    await seedAll();
    await env.DB.prepare("INSERT INTO call_recordings (call_session_id, recording_id, created_at) VALUES ('sess-1', 'rec-1', 'x')").run();
    telnyx.recordingLookup = () => "https://dl.example.test/rec-1.mp3";
    telnyx.files.set("https://dl.example.test/rec-1.mp3", { bytes: AUDIO });
    const html = await (await get(await view())).text();
    expect(html).toContain("still being saved");
    // Without a context the background copy is awaited before the response returns.
    expect(await env.RECORDINGS.head("recordings/sess-1.mp3")).not.toBeNull();
  });

  it("answers every invalid case with the same plain 403", async () => {
    await seedAll();
    const good = (await view())!;
    const expired = await view("sess-1", 10, Math.floor(Date.now() / 1000) - 100);
    const missingCall = await view("no-such-call");
    const tampered = tamperSignature(good);
    const audioWithViewSig = good.replace("/calls/", "/audio/");
    const others = [expired, missingCall, tampered, audioWithViewSig, `${ORIGIN}${CALL_PAGE_PATH}/`, `${ORIGIN}${CALL_PAGE_PATH}/sess-1/abc/def`, `${ORIGIN}${CALL_PAGE_PATH}/sess-1/1/2/3`];
    const bodies = new Set<string>();
    for (const url of others) {
      const res = await get(url);
      expect(res.status).toBe(403);
      expect(res.headers.get("content-type")).toContain("text/plain");
      expect(res.headers.get("cache-control")).toBe("no-store");
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    expect((await get(good, { method: "POST" })).status).toBe(403);
  });
});

describe("GET /audio/...", () => {
  const audio = (ttl = 3600) => buildCallLink(ORIGIN, TEST_LINK_SECRET, "audio", "sess-1", ttl);

  it("serves the whole file with range support advertised", async () => {
    await seedAll();
    await seedAudio();
    const res = await get(await audio());
    expect(res.status).toBe(200);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(AUDIO);
  });

  it("answers range requests with 206 and the right bytes", async () => {
    await seedAll();
    await seedAudio();
    const url = await audio();
    const part = await get(url, { headers: { range: "bytes=10-19" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 10-19/100");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(AUDIO.slice(10, 20));
    const open = await get(url, { headers: { range: "bytes=90-" } });
    expect(open.headers.get("content-range")).toBe("bytes 90-99/100");
    const suffix = await get(url, { headers: { range: "bytes=-5" } });
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(AUDIO.slice(95));
    const bad = await get(url, { headers: { range: "bytes=500-600" } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe("bytes */100");
    const head = await get(url, { method: "HEAD", headers: { range: "bytes=0-9" } });
    expect(head.status).toBe(206);
    expect(head.headers.get("content-length")).toBe("10");
  });

  it("refuses a bad link, an expired link, a page link and a call without a stored recording", async () => {
    await seedAll();
    expect((await get(await audio())).status).toBe(403);
    await seedAudio();
    expect((await get(await audio(-10))).status).toBe(403);
    expect((await get((await view())!.replace("/calls/", "/audio/"))).status).toBe(403);
    expect((await get(`${ORIGIN}${AUDIO_PATH}/sess-1/1/x`)).status).toBe(403);
  });
});

describe("parseRange", () => {
  it("handles the forms a player sends", () => {
    expect(parseRange(null, 100)).toBe("none");
    expect(parseRange("items=1-2", 100)).toBe("none");
    expect(parseRange("bytes=0-", 100)).toEqual({ offset: 0, length: 100 });
    expect(parseRange("bytes=0-9999", 100)).toEqual({ offset: 0, length: 100 });
    expect(parseRange("bytes=-500", 100)).toEqual({ offset: 0, length: 100 });
    expect(parseRange("bytes=100-", 100)).toBe("bad");
    expect(parseRange("bytes=-0", 100)).toBe("bad");
    expect(parseRange("bytes=5-2", 100)).toBe("none");
    expect(parseRange("bytes=0-1,5-6", 100)).toBe("none");
  });
});

describe("block link from the page", () => {
  it("is the existing confirmation page, which changes nothing on GET", async () => {
    const link = await buildLink(ORIGIN, TEST_LINK_SECRET, "block", "+15555550100", 3600);
    const res = await get(link);
    expect(res.status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM blocked_numbers").first<{ n: number }>()).toEqual({ n: 0 });
  });
});

describe("flagged calls on the page", () => {
  async function seedFlagged(flags: string[]) {
    await seedCall();
    await env.DB.prepare("INSERT INTO insights (conversation_id, call_session_id, matched_by, summary_json, received_at) VALUES ('c1', 'sess-1', 'id', ?1, '2026-12-01T10:03:00.000Z')")
      .bind(JSON.stringify({ caller_name: "not given", caller_type: "sales", gist: "Tried to sell a service.", suggested_next_step: "not given", flags, ended_by: "assistant_ended_early" }))
      .run();
  }

  it("shows Flagged as its own heading over the pills, and puts Block inside Next step", async () => {
    await seedFlagged(["sales_pitch", "asked_for_private_details"]);
    const html = await (await get(await view())).text();
    expect(html).toContain('<div class="flags"><h2>Flagged</h2><ul><li class="flag block">Sales pitch</li><li class="flag info">Asked for private details</li></ul></div>');
    expect(html).toMatch(/<div class="panel danger"><h2>Next step<\/h2><p>Block this number if you do not want more calls from it\.<\/p><a class="btn" href="[^"]+">Block this number<\/a><\/div>/);
    expect(html).toContain("<b>Hazel ended the call early</b>");
    expect(html.match(/>Block this number<\/a>/g)).toHaveLength(1);
    expect(html.indexOf("Block this number</a>")).toBeLessThan(html.indexOf("<h2>Transcript</h2>"));
  });

  it("keeps Block a quiet link at the end for crisis and official calls", async () => {
    await seedFlagged(["crisis", "sales_pitch"]);
    const html = await (await get(await view())).text();
    expect(html).toContain('<li class="flag block">Sales pitch</li><li class="flag care">Crisis</li>');
    expect(html).not.toContain("Block this number if you do not");
    expect(html).toMatch(/<p class="quiet"><a href="[^"]+">Block this number<\/a><\/p>/);
    expect(html.indexOf("Block this number</a>")).toBeGreaterThan(html.indexOf("<h2>Transcript</h2>"));
  });
});

describe("renderCallPage for a voicemail", () => {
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
    screening: "flagged",
    route: "voicemail",
    fallback_reason: null,
    status: "completed",
    answered_by: null,
    app_ring_secs: null,
    cell_ring_secs: null,
    human_leg_control_id: null,
  };
  const recording = { call_session_id: "sess-v", recording_id: "r", r2_key: "k", size_bytes: 1, content_type: "audio/mpeg", stored_at: "x", attempts: 1, last_attempt_at: null };
  const base = { call, summary: null, messages: [], recording, audioUrl: "https://hub.example.test/audio/sess-v/1/x", blockUrl: "https://hub.example.test/blocklist?x=1", blocked: false, assistantName: "Hazel", centsPerMinute: 5.7, nonce: "n" };

  it("shows the player at #recording and what they said at #transcript", () => {
    const html = renderCallPage({ ...base, voicemailTranscript: { status: "ready", text: "Call me <back> at www.evil.test" } });
    expect(html).toContain("<b>Voicemail: flagged as likely spam</b>");
    expect(html).toContain('<span class="nw">30 s message</span>');
    expect(html).not.toContain("cents");
    expect(html).toContain('<section class="card" id="recording"><h2>Recording</h2><audio controls');
    expect(html).toContain('<section class="card" id="transcript"><h2>What they said</h2><p class="said">&ldquo;Call me &lt;back&gt; at [link removed]&rdquo;</p></section>');
    expect(html.indexOf('id="recording"')).toBeLessThan(html.indexOf('id="transcript"'));
    expect(html).not.toContain("<h2>Transcript</h2>");
  });

  it("says the transcript is not ready yet, and shows nothing when there is none", () => {
    expect(renderCallPage({ ...base, voicemailTranscript: { status: "pending" } })).toContain("The transcript is not ready yet. Listen to the message instead.");
    const none = renderCallPage({ ...base, voicemailTranscript: null });
    expect(none).not.toContain("What they said");
    expect(none).not.toContain('id="transcript"');
  });

  it("names the line from the called number", () => {
    expect(renderCallPage(base)).toContain('<span class="chip l-n8builds icon">');
  });
});

describe("callMedia", () => {
  it("reports a recording and a transcript only when they exist", async () => {
    await seedCall();
    expect(await callMedia(env.DB, "sess-1")).toEqual({ recording: false, transcript: false });
    await env.DB.prepare("INSERT INTO transcript_messages VALUES ('sess-1', 0, 'system', 'prompt', NULL)").run();
    expect((await callMedia(env.DB, "sess-1")).transcript).toBe(false);
    await env.DB.prepare("INSERT INTO transcript_messages VALUES ('sess-1', 1, 'assistant', 'Hello.', NULL)").run();
    await env.DB.prepare("INSERT INTO call_recordings (call_session_id, recording_id, created_at) VALUES ('sess-1', 'rec-1', 'x')").run();
    expect(await callMedia(env.DB, "sess-1")).toEqual({ recording: true, transcript: true });
  });
});

describe("GET /brand/...", () => {
  it("serves the line icons as public, cacheable PNGs and nothing else", async () => {
    for (const [file, size] of [["n8builds-20.png", 20], ["n8builds-40.png", 40]] as const) {
      const res = await get(`${ORIGIN}${BRAND_PATH}/${file}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toContain("public");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const view = new DataView(bytes.buffer);
      expect([view.getUint32(16), view.getUint32(20)]).toEqual([size, size]);
      expect(bytes.byteLength).toBeLessThan(4096);
    }
    for (const bad of ["x.png", "../index.ts", "", "toString", "n8builds-20.png/x"]) expect((await get(`${ORIGIN}${BRAND_PATH}/${bad}`)).status).toBe(404);
    expect((await get(`${ORIGIN}${BRAND_PATH}/n8builds-20.png`, { method: "POST" })).status).toBe(404);
    expect(iconBytes("constructor")).toBeNull();
  });
});
