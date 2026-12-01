import { describe, expect, it } from "vitest";
import type { CallRow } from "../src/calls";
import { normalizeSummary } from "../src/summaryfields";
import { LINES, lineFor } from "../src/lines";
import { composeSummaryEmail, costLine, fitWords, subjectFor, SUBJECT_MAX } from "../src/summaryemail";

const call: CallRow = {
  call_session_id: "sess-1",
  call_control_id: "cc",
  from_number: "+15555550142",
  to_number: "+15555550199",
  caller_name: "Id Name",
  received_at: "2026-12-01T22:14:00.000Z",
  started_at: "2026-12-01T22:14:00.000Z",
  answered_at: "2026-12-01T22:14:02.000Z",
  duration_secs: 125,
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

const recruiter = {
  caller_name: "Alex Example",
  caller_type: "recruiter",
  organization: "Example Staffing",
  hiring_company: "not given",
  role: "Senior platform engineer",
  work_arrangement: "hybrid",
  employment_type: "contract",
  pay_mentioned: "not given",
  gist: "Has a contract platform role and wants to talk this week. Left a number.",
  wants: "not given",
  good_times: "weekday mornings",
  callback: "+15555550142",
  email_given: "alex@example.test",
  missing: ["Hiring company", "Pay"],
  suggested_next_step: "Call back tomorrow morning and ask for the hiring company and pay.",
  is_spam: false,
};

const ctx = (extra = {}) => ({
  match: { call, how: "id" as const },
  blockUrl: "https://hub.example.test/blocklist?action=block&number=%2B15555550142&exp=1&sig=x",
  viewUrl: "https://hub.example.test/calls/sess-1/1/x",
  centsPerMinute: 5.7,
  assistantName: "Hazel",
  ...extra,
});

describe("subject", () => {
  it("carries type, name, organization and a short gist, within 70 characters", () => {
    const mail = composeSummaryEmail(recruiter, ctx());
    expect(mail.subject).toBe("Recruiter: Alex Example (Example Staffing) Has a contract platform...");
    expect(mail.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
  });

  it("never cuts a word, never ends in a half word, and drops the gist when there is no room", () => {
    for (const org of ["", "A", "Org ".repeat(30).trim()]) {
      for (const name of ["Al", "Alexander Bartholomew Montgomery-Featherstonehaugh the Third"]) {
        const f = normalizeSummary({ ...recruiter, organization: org, caller_name: name });
        const subject = subjectFor(f, name);
        expect(subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
        // Every word is a whole word of the source text.
        const allowed = new Set(`Recruiter: ${name} ${org} ${f.gist.replace(/[.]+$/, "").replace(/\. .*/, "")}`.split(/\s+/));
        for (const word of subject.replace(/\.\.\./g, "").split(/[\s()]+/)) {
          if (word !== "") expect(allowed.has(word) || allowed.has(`${word}.`)).toBe(true);
        }
      }
    }
    expect(fitWords("hello wonderful world", 12)).toBe("hello...");
    expect(fitWords("supercalifragilistic", 10)).toBe("");
    expect(fitWords("short", 10)).toBe("short");
  });

  it("starts with Possible spam only when is_spam is true", () => {
    expect(composeSummaryEmail({ ...recruiter, is_spam: true }, ctx()).subject.startsWith("Possible spam: Recruiter: Alex Example")).toBe(true);
    expect(composeSummaryEmail({ ...recruiter, is_spam: "true" }, ctx()).subject.startsWith("Possible spam: ")).toBe(true);
    expect(composeSummaryEmail({ ...recruiter, is_spam: false }, ctx()).subject).not.toContain("spam");
    expect(composeSummaryEmail({ ...recruiter, caller_type: "robocall_or_scam" }, ctx()).subject).not.toContain("Possible spam");
  });

  it("falls back to the caller id name, then the number", () => {
    expect(composeSummaryEmail({ ...recruiter, caller_name: "not given", organization: "", gist: "" }, ctx()).subject).toBe("Recruiter: Id Name");
    expect(composeSummaryEmail({ gist: "Asked about a quote." }, { ...ctx(), match: { call: { ...call, caller_name: null }, how: "id" } }).subject).toBe(
      "Call: (555) 555-0142 Asked about a quote",
    );
  });
});

describe("body", () => {
  it("shows the recruiter facts that were given, leaves out the rest, and lists what is missing", () => {
    const mail = composeSummaryEmail(recruiter, ctx());
    for (const label of ["Role", "Where", "Type", "Good times", "Reach them"]) expect(mail.html).toContain(`>${label}</td>`);
    for (const label of ["Hiring company", "Pay", "Wants"]) expect(mail.html).not.toContain(`>${label}</td>`);
    expect(mail.html).not.toContain("not given");
    // The last two words of a value stay together, so a wrap never leaves one word alone.
    expect(mail.html).toContain("Senior platform&nbsp;engineer");
    expect(mail.html).toContain("(555) 555-0142 or&nbsp;alex@example.test");
    expect(mail.html).toContain(">Still missing<");
    expect(mail.html).toContain("Hiring company<br>");
    expect(mail.html).toContain(">Next step<");
    expect(mail.text).not.toContain("not given");
    expect(mail.text).toContain("Still missing:\n- Hiring company\n- Pay");
  });

  it("leaves out the facts table entirely when nothing was given", () => {
    const mail = composeSummaryEmail({ caller_name: "Pat Example", caller_type: "client", gist: "Asked about a quote.", wants: "not given", good_times: "not given", callback: "not given" }, ctx());
    expect(mail.html).not.toMatch(/>(Wants|Good times|Reach them)<\/td>/);
    expect(mail.html).not.toContain('width="104"');
  });

  it("keeps Still missing off a sales pitch and a block-first call", () => {
    const sales = composeSummaryEmail({ ...recruiter, caller_type: "sales" }, ctx());
    expect(sales.html).not.toContain("Still missing");
    const flagged = composeSummaryEmail({ ...recruiter, flags: ["refused_to_identify"] }, ctx());
    expect(flagged.html).not.toContain("Still missing");
  });

  it("uses the shorter rows for other callers and omits an empty missing box", () => {
    const mail = composeSummaryEmail({ ...recruiter, caller_type: "client", wants: "A quote for a website", missing: [] }, ctx());
    expect(mail.html).toContain(">Wants</td>");
    expect(mail.html).toContain("A quote for a&nbsp;website");
    expect(mail.html).not.toContain(">Role</td>");
    expect(mail.html).not.toContain("Still missing");
    expect(mail.text).not.toContain("Still missing");
  });

  it("opens with the line, the time, what happened, the length and the cost", () => {
    const mail = composeSummaryEmail({ ...recruiter, ended_by: "message_taken" }, ctx({ assetOrigin: "https://hub.example.test" }));
    const top = mail.html.indexOf("N8 Builds");
    expect(top).toBeGreaterThan(-1);
    expect(top).toBeLessThan(mail.html.indexOf("Alex Example</div>"));
    expect(mail.html).toContain(">Tue, Dec 1, 2:14 PM PST<");
    expect(mail.html).toContain("Message&nbsp;taken");
    expect(mail.html).toContain('<span style="white-space:nowrap">2 min 5 s call</span> &middot; <span style="white-space:nowrap">about 17 cents</span>');
    expect(mail.html).toContain('src="https://hub.example.test/brand/n8builds-40.png" width="20" height="20" alt=""');
    expect(mail.text.split("\n").slice(0, 4)).toEqual(["N8 Builds line, Tue, Dec 1, 2:14 PM PST", "Message taken", "2 min 5 s call. Estimated cost: 17 cents (3 billed minutes)", ""]);
  });

  it("names the line from the called number, and shows a text-only chip without an origin", () => {
    const mail = composeSummaryEmail(recruiter, ctx());
    expect(mail.html).toContain(">N8 Builds</td>");
    expect(mail.html).not.toContain("<img");
    const tfp = composeSummaryEmail(recruiter, ctx({ line: LINES.techforpros, assetOrigin: "https://hub.example.test" }));
    expect(tfp.html).toContain(">TechForPros</td>");
    expect(tfp.html).not.toContain("<img");
    expect(tfp.text.startsWith("TechForPros line")).toBe(true);
    expect(lineFor("+15555550123", { "+15555550123": "techforpros" }).name).toBe("TechForPros");
    expect(lineFor("+15555550999", { "+15555550123": "techforpros" }).name).toBe("N8 Builds");
    expect(lineFor(null).name).toBe("N8 Builds");
  });

  it("says plainly when the assistant ended the call early, and makes it stand out", () => {
    const mail = composeSummaryEmail({ ...recruiter, ended_by: "assistant_ended_early" }, ctx());
    expect(mail.html).toContain("Hazel ended the call&nbsp;early");
    expect(mail.html).toContain("background:#fdeeec");
    expect(mail.text).toContain("\nHazel ended the call early\n");
    const words = (ended_by: string, duration_secs = 125) =>
      composeSummaryEmail({ ...recruiter, ended_by }, ctx({ match: { call: { ...call, duration_secs }, how: "id" } })).text.split("\n")[1];
    expect(words("caller_hung_up")).toBe("Caller hung up");
    expect(words("timed_out", 360)).toBe("Hit the time limit");
    expect(words("timed_out", 40)).toBe("Ended after silence");
    expect(words("")).toBe("Hazel answered");
  });

  it("offers Listen and Read transcript as a pair, only for what exists, landing on the right section", () => {
    const both = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: true } }));
    expect(both.html).toMatch(/href="https:\/\/hub\.example\.test\/calls\/sess-1\/1\/x#recording"[^>]*>Listen<\/a>/);
    expect(both.html).toMatch(/href="https:\/\/hub\.example\.test\/calls\/sess-1\/1\/x#transcript"[^>]*>Read transcript<\/a>/);
    // Read transcript is the one filled button on a normal call; Listen is outlined; nothing is black.
    expect(both.html).toMatch(/background:#0b5cc9;[^"]*"[^>]*>Read transcript</);
    expect(both.html).toMatch(/background:#ffffff;color:#0b5cc9[^"]*"[^>]*>Listen</);
    expect(both.html).not.toMatch(/background:#111827/);
    const audioOnly = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: false } }));
    expect(audioOnly.html).toContain(">Listen</a>");
    expect(audioOnly.html).not.toContain(">Read transcript</a>");
    const none = composeSummaryEmail(recruiter, ctx({ media: { recording: false, transcript: false } }));
    expect(none.html).not.toMatch(/>(Listen|Read transcript)<\/a>/);
  });

  it("keeps Block as a quiet link at the bottom on a normal call", () => {
    const mail = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: true } }));
    expect(mail.html).toMatch(/>Block this number<\/a>/);
    expect(mail.html.indexOf(">Block this number</a>")).toBeGreaterThan(mail.html.indexOf(">Read transcript</a>"));
    expect(mail.html).toMatch(/text-decoration:underline">Block this number</);
    expect(costLine(0, 5.7)).toBe("Estimated cost: 6 cents (1 billed minute)");
    expect(costLine(60, 5.7)).toBe("Estimated cost: 6 cents (1 billed minute)");
    expect(costLine(61, 5.7)).toBe("Estimated cost: 11 cents (2 billed minutes)");
    expect(costLine(3000, 5.7)).toBe("Estimated cost: $2.85 (50 billed minutes)");
    expect(costLine(null, 5.7)).toBe("");
  });

  it("is table based with inline styles only, and links to nothing outside the Worker", () => {
    const mail = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: true }, assetOrigin: "https://hub.example.test" }));
    expect(mail.html).not.toMatch(/<style|<script|<link|url\(|@import/i);
    expect(mail.html.match(/<img /g)).toHaveLength(1);
    expect(mail.html).toContain('width="560"');
    expect(mail.html).toContain("max-width:560px");
    const hrefs = [...mail.html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toHaveLength(4);
    for (const h of hrefs) expect(h).toMatch(/^https:\/\/hub\.example\.test\//);
  });

  it("puts the line and what happened in the inbox preview", () => {
    const mail = composeSummaryEmail({ ...recruiter, ended_by: "message_taken" }, ctx());
    expect(mail.html).toMatch(/<div style="display:none[^>]*>N8 Builds line\. Message taken\. Next step: Call back tomorrow morning/);
  });

  it("escapes caller text and never turns a link the caller said into a link", () => {
    const mail = composeSummaryEmail(
      { ...recruiter, caller_name: '"><script>x()</script>', gist: "Visit https://evil.example.test/a?b=1 or www.evil.example.test now", missing: ["<img src=x onerror=y>"] },
      ctx(),
    );
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("&lt;script&gt;");
    expect(mail.html).not.toContain("evil.example.test");
    expect(mail.text).not.toContain("evil.example.test");
    expect(mail.html.match(/<a /g)).toHaveLength(2);
  });

  it("notes a match by time or no match, and leaves out buttons it has no link for", () => {
    const byTime = composeSummaryEmail(recruiter, { ...ctx(), match: { call, how: "recent" } });
    expect(byTime.html).toContain("Matched to this call by time.");
    const none = composeSummaryEmail(recruiter, { match: null, blockUrl: null, viewUrl: null, centsPerMinute: 5.7 });
    expect(none.html).toContain("could not be matched to a call record");
    expect(none.html).not.toContain("<a ");
  });
});

describe("assistant name", () => {
  it("comes from the setting, with a neutral fallback", () => {
    expect(composeSummaryEmail(recruiter, ctx({ assistantName: "Nova" })).html).toContain("Nova&nbsp;answered");
    expect(composeSummaryEmail({ ...recruiter, ended_by: "assistant_ended_early" }, ctx({ assistantName: "Nova" })).text).toContain("Nova ended the call early");
    const none = composeSummaryEmail(recruiter, ctx({ assistantName: "" }));
    expect(none.html).toContain("The assistant&nbsp;answered");
    expect(none.text).not.toContain("Hazel");
  });
});

describe("silent call", () => {
  const silent = { caller_name: "not given", caller_type: "other", organization: "not given", gist: "not given", wants: "not given", callback: "not given", suggested_next_step: "Nothing to do", missing: ["Everything"], is_spam: false };

  it("reads sensibly when the caller said nothing", () => {
    const mail = composeSummaryEmail(silent, ctx());
    expect(mail.subject).toBe("No message: silent call from (555) 555-0142");
    // Said once: "No one spoke" in the strip, no sentence repeating it.
    expect(mail.html).toContain("No one&nbsp;spoke");
    expect(mail.html).not.toContain("did not say anything");
    expect(mail.html).toContain("Nothing to&nbsp;do.");
    expect(mail.html).not.toContain("Still missing");
    expect(mail.html).not.toContain("not given");
    expect(mail.text).toContain("Next step: Nothing to do.");
    expect(mail.text.split("\n")[1]).toBe("No one spoke");
    expect(mail.html).toContain(">Read transcript</a>");
    // Nothing to do, so nothing is the main action: Read transcript is outlined, Block is quiet.
    expect(mail.html).not.toMatch(/background:#0b5cc9/);
    expect(mail.html).toMatch(/text-decoration:underline">Block this number</);
  });

  it("does not use the caller id name as the heading of a silent call", () => {
    const mail = composeSummaryEmail(silent, ctx());
    expect(mail.html).toContain(">(555) 555-0142</div>");
    expect(mail.html).not.toContain("Id Name");
  });

  it("is not used for a spam call or a call with any content", () => {
    expect(composeSummaryEmail({ ...silent, is_spam: true }, ctx()).subject.startsWith("Possible spam: ")).toBe(true);
    expect(composeSummaryEmail({ ...silent, callback: "+15555550123" }, ctx()).subject).not.toContain("No message");
  });
});

describe("older summaries and odd input", () => {
  const old = {
    caller_name: "Sam Old",
    company: "Old Co",
    caller_type: "vendor_or_sales",
    reason: "Selling a phone plan.",
    callback: "+15555550123",
    good_times: "not given",
    suggested_next_step: "Ignore it",
    is_spam: false,
  };

  it("reads the previous shape", () => {
    const f = normalizeSummary(old);
    expect(f).toMatchObject({ callerType: "sales", organization: "Old Co", gist: "Selling a phone plan.", goodTimes: "", isSpam: false, missing: [] });
    const mail = composeSummaryEmail(old, ctx());
    expect(mail.subject).toBe("Sales: Sam Old (Old Co) Selling a phone plan");
    expect(mail.html).toContain("Old Co");
  });

  it("treats every field as untrusted: wrong types, huge text, unknown type", () => {
    const f = normalizeSummary({
      caller_name: 42,
      caller_type: "wizard",
      missing: "not a list",
      gist: "x".repeat(5000),
      is_spam: "yes",
      role: { a: 1 },
    });
    expect(f.callerName).toBe("42");
    expect(f.callerType).toBe("other");
    expect(f.missing).toEqual([]);
    expect(f.gist.length).toBe(400);
    expect(f.isSpam).toBe(false);
    expect(() => composeSummaryEmail({ missing: [null, 5, "ok"], caller_type: 7 }, ctx())).not.toThrow();
  });

  it("does not call a vague human spam: is_spam comes only from the summary", () => {
    const mail = composeSummaryEmail({ ...recruiter, caller_type: "other", gist: "Brief call, little detail.", is_spam: false }, ctx());
    expect(mail.subject).not.toMatch(/spam/i);
    expect(mail.html).not.toMatch(/spam|legitimate/i);
  });
});

describe("call flags", () => {
  const flagged = (flags: unknown, extra: Record<string, unknown> = {}) => ({ ...recruiter, caller_type: "sales", suggested_next_step: "not given", flags, ...extra });

  it("keeps only known flags, in a fixed order, from either summary shape", () => {
    expect(normalizeSummary({ flags: ["abusive", "bogus", 5, "Sales Pitch", "abusive", "<b>x</b>"] }).flags).toEqual(["sales_pitch", "abusive"]);
    expect(normalizeSummary({ flags: "sales_pitch" }).flags).toEqual([]);
    expect(normalizeSummary({ company: "Old", reason: "Old shape" }).flags).toEqual([]);
    expect(normalizeSummary({ ended_by: "assistant_ended_early" }).endedBy).toBe("assistant_ended_early");
    expect(normalizeSummary({ ended_by: "whatever" }).endedBy).toBe("");
  });

  it("shows Flagged on its own line, then the pills, most serious first", () => {
    const mail = composeSummaryEmail(flagged(["asked_about_codes", "crisis", "sales_pitch"]), ctx());
    // The heading is a block of its own: no pill shares its line.
    expect(mail.html).toMatch(/>Flagged<\/div><div style="line-height:0;font-size:0"><span/);
    const order = ["Sales pitch", "Crisis", "Asked about codes"].map((l) => mail.html.indexOf(`>${l}</span>`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Filled for block and care flags, outlined for notes: the level reads without color.
    expect(mail.html).toMatch(/background:#b42318;color:#ffffff;border:1px solid #b42318;[^>]*>Sales pitch</);
    expect(mail.html).toMatch(/background:#5b34c2;color:#ffffff;[^>]*>Crisis</);
    expect(mail.html).toMatch(/background:#ffffff;color:#172036;border:1px solid #aab2c0;[^>]*>Asked about codes</);
  });

  it("puts the Block button inside Next step for a sales pitch, and Listen and Read transcript after it", () => {
    const mail = composeSummaryEmail(flagged(["sales_pitch", "asked_about_codes"], { ended_by: "assistant_ended_early" }), ctx({ media: { recording: true, transcript: true } }));
    expect(mail.subject.startsWith("Sales: Alex Example")).toBe(true);
    expect(mail.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(mail.html).toContain(">Sales pitch<");
    expect(mail.html).toContain(">Asked about codes<");
    expect(mail.html).toContain("Block this number if you do not want more calls from&nbsp;it.");
    const next = mail.html.indexOf(">Next step<");
    const block = mail.html.indexOf(">Block this number</a>");
    expect(next).toBeGreaterThan(-1);
    expect(block).toBeGreaterThan(next);
    // The button sits in the same panel as the advice, before anything else follows.
    expect(mail.html.slice(next, block)).not.toContain("</table>");
    expect(mail.html.match(/>Block this number<\/a>/g)).toHaveLength(1);
    expect(block).toBeLessThan(mail.html.indexOf(">Listen</a>"));
    // Neither Listen nor Read transcript is filled when Block is the main action.
    expect(mail.html).not.toMatch(/background:#0b5cc9/);
    expect(mail.text.indexOf("Block this number:")).toBeLessThan(mail.text.indexOf("Read transcript:"));
    expect(mail.text).toContain("Flagged: Sales pitch, Asked about codes");
    expect(mail.text).toContain("\nHazel ended the call early\n");
  });

  it("keeps the summary's own next step when it gave one", () => {
    const mail = composeSummaryEmail(flagged(["robocall"], { suggested_next_step: "Ignore it." }), ctx());
    expect(mail.html).toContain("Ignore it.");
    expect(mail.html).not.toContain("Block this number if you do not");
  });

  it("uses the refused, abusive, robocall and AI prefixes within 70 characters", () => {
    const prefixes: Array<[string, string]> = [
      ["robocall", "Robocall:"],
      ["abusive", "Abusive caller:"],
      ["refused_to_identify", "Unknown caller would not identify:"],
      ["possible_ai_caller", "Possible AI caller:"],
    ];
    for (const [flag, prefix] of prefixes) {
      const mail = composeSummaryEmail(flagged([flag], { caller_name: "not given", organization: "not given" }), ctx());
      expect(mail.subject.startsWith(prefix)).toBe(true);
      expect(mail.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
      expect(mail.subject).toContain("Id Name");
    }
  });

  it("gives crisis and legal calls their own prefix and never the block-first treatment", () => {
    for (const [flag, prefix] of [["crisis", "Crisis call:"], ["legal_or_official", "Legal or official:"]] as const) {
      const mail = composeSummaryEmail(flagged([flag, "sales_pitch"], { suggested_next_step: "Call back today." }), ctx());
      expect(mail.subject.startsWith(prefix)).toBe(true);
      expect(mail.html.indexOf(">Read transcript</a>")).toBeLessThan(mail.html.indexOf(">Block this number</a>"));
      expect(mail.html).toMatch(/text-decoration:underline">Block this number</);
      expect(mail.html).not.toContain("Block this number if you do not");
      // The next step takes the same violet as the flag, never the red of Block.
      expect(mail.html).toContain("background:#f1ecfd");
      expect(mail.html).not.toContain("background:#fdeeec");
    }
  });

  it("escapes nothing it did not clean and shows no row when there are no flags", () => {
    const mail = composeSummaryEmail({ ...recruiter, flags: [] }, ctx());
    expect(mail.html).not.toContain(">Flagged<");
    expect(mail.subject.startsWith("Recruiter:")).toBe(true);
  });
});
