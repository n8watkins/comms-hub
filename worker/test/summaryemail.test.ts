import { describe, expect, it } from "vitest";
import type { CallRow } from "../src/calls";
import { normalizeSummary } from "../src/summaryfields";
import { BUILTIN_DEFAULT_LINE, NEW_LINE_CHIP, lineForNumber, lineOfCall, type Line } from "../src/lines";

const TFP: Line = {
  ...BUILTIN_DEFAULT_LINE,
  id: "techforpros",
  name: "techforpros.com",
  number: "+15555550123",
  isDefault: false,
  position: 1,
  iconSet: null,
  icon: null,
  chipBg: NEW_LINE_CHIP.bg,
  chipFg: NEW_LINE_CHIP.fg,
};
import { composeSummaryEmail, costLine, fitWords, subjectFor, SUBJECT_MAX } from "../src/summaryemail";
import { BLOCK_EXPLAIN, dollars, type NumberAction } from "../src/emailkit";
import { NAME_DIFFERS, carrierWords, contactDetails, namesAgree, phonesIn, sentenceCase } from "../src/summaryfields";

const BLOCK_HREF = "https://hub.example.test/blocklist?action=block&number=%2B15555550142&exp=1&sig=x";
const VOICEMAIL_HREF = "https://hub.example.test/blocklist?action=voicemail&number=%2B15555550142&exp=1&sig=y";
const actions: NumberAction[] = [
  { kind: "block", label: "Block", href: BLOCK_HREF, explain: BLOCK_EXPLAIN, short: "Block: never answered, no cost." },
  { kind: "voicemail", label: "Send to voicemail", href: VOICEMAIL_HREF, explain: "Send to voicemail skips Hazel from now on, about $0.01 a call.", short: "Voicemail: skips Hazel, about $0.01 a call." },
];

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
  actions,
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
    // Under the name: "Possible spam (Sales)", but plainly "Possible spam" when the type is unknown.
    expect(composeSummaryEmail({ ...recruiter, is_spam: true, caller_type: "sales" }, ctx()).text).toContain("\nPossible spam (Sales), Example Staffing\n");
    expect(composeSummaryEmail({ ...recruiter, is_spam: true, caller_type: "other" }, ctx()).text).toContain("\nPossible spam, Example Staffing\n");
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
    for (const label of ["Role", "Where", "Type", "Good times"]) expect(mail.html).toContain(`>${label}</td>`);
    for (const label of ["Hiring company", "Pay", "Wants", "Reach them"]) expect(mail.html).not.toContain(`>${label}</td>`);
    // Values start with a capital, whatever the summary gave ("hybrid", "contract", "weekday mornings").
    for (const value of ["Hybrid", "Contract", "Weekday mornings"]) expect(mail.html).toContain(`>${value}</td>`);
    expect(mail.text).toContain("Where: Hybrid");
    // Only the first letter changes; a name that mixes case (iOS) is left alone.
    expect(["hybrid", "Remote", "iOS developer", "eBay", "", "3 days a week"].map(sentenceCase)).toEqual(["Hybrid", "Remote", "iOS developer", "eBay", "", "3 days a week"]);
    expect(mail.html).not.toContain("not given");
    expect(mail.html).not.toContain("reach them");
    // The value column is narrow on a phone: words are never glued together there, since two glued
    // words wider than the column would break mid-word ("Weekday morning / s").
    expect(mail.html).toContain(">Senior platform engineer</td>");
    // The contact details are labeled, each once, right under the name.
    expect(mail.html).toMatch(/>Callback<\/td><td[^>]*><a href="tel:\+15555550142"[^>]*>\(555\) 555-0142<\/a>/);
    // An email address may break only at the @, never mid-word.
    expect(mail.html).toMatch(/>Email<\/td><td[^>]*overflow-wrap:break-word;word-break:normal">alex<wbr>@example\.test<\/td>/);
    expect(mail.html).not.toContain(">Called from</td>");
    expect(mail.html.split("(555) 555-0142").length - 1).toBe(1);
    expect(mail.html.indexOf(">Callback</td>")).toBeLessThan(mail.html.indexOf("Left a&nbsp;number."));
    // The carrier's verdict sits beside the number the call came from; this call carries none.
    expect(mail.text).toContain("Alex Example\nRecruiter, Example Staffing\nCallback: (555) 555-0142 (No verification sent)\nEmail: alex@example.test\n");
    expect(mail.html).toContain(">Still missing<");
    expect(mail.html).toContain("Hiring company<br>");
    expect(mail.html).toContain(">Next step<");
    expect(mail.text).not.toContain("not given");
    expect(mail.text).toContain("Still missing:\n- Hiring company\n- Pay");
  });

  it("leaves out the facts table entirely when nothing was given", () => {
    const mail = composeSummaryEmail({ caller_name: "Pat Example", caller_type: "client", gist: "Asked about a quote.", wants: "not given", good_times: "not given", callback: "not given" }, ctx());
    expect(mail.html).not.toMatch(/>(Wants|Good times|Reach them)<\/td>/);
    expect(mail.html).not.toContain("padding:8px 12px 8px 0");
  });

  it("shows a different callback number first, then the number they called from", () => {
    const mail = composeSummaryEmail({ ...recruiter, callback: "(555) 555-0188, her shop line" }, ctx());
    expect(mail.html.indexOf(">Callback</td>")).toBeLessThan(mail.html.indexOf(">Called from</td>"));
    expect(mail.html).toContain('href="tel:+15555550188"');
    expect(mail.html).toContain('href="tel:+15555550142"');
    expect(mail.text).toContain("Callback: (555) 555-0188\nCalled from: (555) 555-0142 (No verification sent)\nEmail: alex@example.test");
  });

  it("says in plain words what the carrier verified about the number, and claims nothing without it", () => {
    const words = (caller_attestation: string | null, caller_attestation_validated: number | null) =>
      composeSummaryEmail(recruiter, ctx({ match: { call: { ...call, caller_attestation, caller_attestation_validated }, how: "id" } }));
    const a = words("A", 1);
    expect(a.html).toMatch(/\(555\) 555-0142<\/a><div style="[^"]*color:#0f6e4f">Number verified by carrier<\/div>/);
    expect(a.text).toContain("Callback: (555) 555-0142 (Number verified by carrier)");
    expect(words("B", 1).text).toContain("(Partly verified)");
    expect(words("C", 1).html).toMatch(/color:#6a4700">Not verified</);
    expect(words("A", 0).text).toContain("(Not verified)");
    expect(words(null, null).text).toContain("(No verification sent)");
    expect([carrierWords("a", null), carrierWords("A", 1), carrierWords("b", 1), carrierWords("C", 1), carrierWords("A", 0), carrierWords("X", 1), carrierWords(null, null)]).toEqual([
      "Number verified by carrier",
      "Number verified by carrier",
      "Partly verified",
      "Not verified",
      "Not verified",
      "No verification sent",
      "No verification sent",
    ]);
    // When the number is the heading, the verdict sits right under it.
    const silent = composeSummaryEmail({ caller_type: "other", flags: ["silent"] }, ctx({ match: { call: { ...call, caller_attestation: "A", caller_attestation_validated: 1 }, how: "id" } }));
    expect(silent.html).toMatch(/>\(555\) 555-0142<\/div><\/td><\/tr>\n<tr><td style="padding:2px 20px 0"><div style="[^"]*">Number verified by carrier</);
    // With icons, the shield sits in its own cell, so the words wrap under themselves, not under it;
    // it carries a check only when the number is fully verified.
    const shielded = (attestation: string | null, validated: number | null): string =>
      composeSummaryEmail({ caller_type: "other", flags: ["silent"] }, ctx({ assetOrigin: "https://hub.example.test", match: { call: { ...call, caller_attestation: attestation, caller_attestation_validated: validated }, how: "id" } })).html;
    expect(shielded("A", 1)).toMatch(/icon-verified-gray\.png" width="14"[^>]*><\/td><td valign="top" style="[^"]*">Number verified by carrier<\/td>/);
    expect(shielded("B", 1)).toMatch(/icon-shield-gray\.png"[^>]*><\/td><td [^>]*>Partly verified</);
    expect(shielded("A", 0)).toMatch(/icon-unverified-gray\.png"[^>]*><\/td><td [^>]*>Not verified</);
    expect(shielded(null, null)).toMatch(/icon-unverified-gray\.png"[^>]*><\/td><td [^>]*>No verification sent</);
    expect(silent.text).toContain("(555) 555-0142\nNumber verified by carrier\n");
  });

  it("shows whose contact the number is, what the caller said, and a mild note when they differ", () => {
    const same = composeSummaryEmail({ ...recruiter, caller_name: "Alex" }, ctx({ contactName: "Alex Example" }));
    expect(same.html).toContain("<div>Number matches your contact: Alex Example</div><div>Caller said: Alex</div>");
    expect(same.html).not.toContain(NAME_DIFFERS);
    // With the Worker's origin, a muted person icon leads in its own cell, so every line (and a long
    // name that wraps) lines up after it, never under it.
    const iconed = composeSummaryEmail({ ...recruiter, caller_name: "Alex" }, ctx({ contactName: "Alex Example", assetOrigin: "https://hub.example.test" }));
    expect(iconed.html).toMatch(/<td valign="top" width="22" style="width:22px;padding-top:3px"><img src="https:\/\/hub\.example\.test\/brand\/icon-contact-gray\.png" width="16" height="16"[^>]*><\/td><td valign="top" style="[^"]*"><div>Number matches your contact: Alex Example<\/div><div>Caller said: Alex<\/div><\/td>/);
    const differ = composeSummaryEmail({ ...recruiter, caller_name: "Casey Smith" }, ctx({ contactName: "Jordan Sample" }));
    expect(differ.html).toMatch(/border:1px solid #aab2c0;[^"]*">Name differs from your contact<\/span>/);
    expect(differ.html).not.toMatch(/background:#b42318[^>]*>Name differs/);
    expect(differ.text).toContain("Number matches your contact: Jordan Sample\nCaller said: Casey Smith\n(Name differs from your contact)\n");
    // Without a name from the caller, the contact's name is the heading and nothing is compared.
    const quiet = composeSummaryEmail({ ...recruiter, caller_name: "not given" }, ctx({ contactName: "Jordan Sample" }));
    expect(quiet.html).toContain(">Jordan Sample</div>");
    expect(quiet.html).not.toContain("Caller said");
    // A number that is not in the contacts shows none of it.
    expect(composeSummaryEmail(recruiter, ctx()).html).not.toContain("Number matches your contact");
    expect([namesAgree("Sam", "Sam Example"), namesAgree("sam example", "Sam Example"), namesAgree("Dr. Sam Example", "Sam Example"), namesAgree("Casey", "Sam Example")]).toEqual([true, true, true, false]);
  });

  it("reads phone numbers out of free text, and adds nothing for words without a number", () => {
    expect(phonesIn("call (555) 555-0188 or +1 555 555 0177, not 12345")).toEqual(["+15555550188", "+15555550177"]);
    expect(phonesIn("+15555550142")).toEqual(["+15555550142"]);
    expect(phonesIn("+442071838750")).toEqual(["+442071838750"]);
    expect(phonesIn("this number")).toEqual([]);
    const f = normalizeSummary({ callback: "this number", email_given: "a@example.test" });
    expect(contactDetails(f, "+15555550142").map((c) => [c.label, c.value, c.tel])).toEqual([
      ["Callback", "(555) 555-0142", "+15555550142"],
      ["Email", "a@example.test", null],
    ]);
    expect(contactDetails(null, "not a number")).toEqual([]);
    // An address said as part of the callback is the email.
    const both = normalizeSummary({ callback: "alex@example.test or (555) 555-0188" });
    expect(contactDetails(both, "+15555550142").map((c) => `${c.label}: ${c.value}`)).toEqual(["Callback: (555) 555-0188", "Called from: (555) 555-0142", "Email: alex@example.test"]);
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
    expect(mail.html).toContain("A quote for a website");
    expect(mail.html).not.toContain(">Role</td>");
    expect(mail.html).not.toContain("Still missing");
    expect(mail.text).not.toContain("Still missing");
  });

  it("opens with the line, the time, what happened, the length and the cost", () => {
    const mail = composeSummaryEmail({ ...recruiter, ended_by: "message_taken" }, ctx({ assetOrigin: "https://hub.example.test" }));
    const top = mail.html.indexOf("n8builds.dev");
    expect(top).toBeGreaterThan(-1);
    expect(top).toBeLessThan(mail.html.indexOf("Alex Example</div>"));
    // The time may break only between the day and the clock.
    expect(mail.html).toContain('<span style="white-space:nowrap">Tue, Dec 1,</span> <span style="white-space:nowrap">2:14 PM PST</span>');
    expect(mail.html).toContain("Message&nbsp;taken");
    expect(mail.html).toContain('<span style="white-space:nowrap">2 min 5 s call</span> &middot; <span style="white-space:nowrap">about $0.17</span>');
    // The brand icon is the tile, which reads on white and on Gmail's dark recoloring alike.
    expect(mail.html).toContain('src="https://hub.example.test/brand/n8-tile-72.png" width="24" height="24" alt=""');
    expect(mail.text.split("\n").slice(0, 4)).toEqual(["n8builds.dev, Tue, Dec 1, 2:14 PM PST", "Message taken", "2 min 5 s call. Estimated cost: $0.17 (3 billed minutes)", ""]);
    expect(mail.html).not.toMatch(/\d cents/);
    expect(mail.text).not.toMatch(/\d cents/);
  });

  it("writes money as dollars and cents everywhere", () => {
    expect([dollars(0), dollars(1), dollars(6), dollars(17.1), dollars(100), dollars(285)]).toEqual(["$0.00", "$0.01", "$0.06", "$0.17", "$1.00", "$2.85"]);
  });

  it("names the line from the called number, and shows the brand as text without an origin", () => {
    const mail = composeSummaryEmail(recruiter, ctx());
    expect(mail.html).toContain(">n8builds.dev</td>");
    expect(mail.html).not.toContain("<img");
    const tfp = composeSummaryEmail(recruiter, ctx({ line: TFP, assetOrigin: "https://hub.example.test" }));
    expect(tfp.html).toContain(">techforpros.com</td>");
    expect(tfp.html).not.toContain("brand/n8-");
    expect(tfp.text.startsWith("techforpros.com, ")).toBe(true);
    const lines = [BUILTIN_DEFAULT_LINE, TFP];
    expect(lineForNumber(lines, "+15555550123").name).toBe("techforpros.com");
    expect(lineForNumber(lines, "+15555550999").name).toBe("n8builds.dev");
    expect(lineForNumber(lines, null).name).toBe("n8builds.dev");
    // The stored line wins over the called number.
    expect(lineOfCall(lines, { line_id: "techforpros", to_number: "+15555550999" }).name).toBe("techforpros.com");
    // A call on a line since removed reads as the default line.
    expect(lineOfCall(lines, { line_id: "gone", to_number: null }).name).toBe("n8builds.dev");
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
    // Always the same outlined pair: the only filled button on an email is a decision such as Confirm.
    // Each label stays on one line; on the narrowest phones the pair stacks (each block at least 160 px).
    expect(both.html).toMatch(/<div style="display:inline-block;width:48\.5%;min-width:160px;[^"]*"><a [^>]*background:#ffffff;color:#0b5cc9;border:2px solid #b9c6da;[^"]*white-space:nowrap">Listen</);
    expect(both.html).toMatch(/<div style="display:inline-block;width:48\.5%;min-width:160px;[^"]*"><a [^>]*background:#ffffff;color:#0b5cc9;border:2px solid #b9c6da;[^"]*white-space:nowrap">Read transcript</);
    expect(both.html).not.toMatch(/background:#0b5cc9/);
    expect(both.html).not.toMatch(/background:#111827/);
    const audioOnly = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: false } }));
    expect(audioOnly.html).toContain(">Listen</a>");
    expect(audioOnly.html).not.toContain(">Read transcript</a>");
    const none = composeSummaryEmail(recruiter, ctx({ media: { recording: false, transcript: false } }));
    expect(none.html).not.toMatch(/>(Listen|Read transcript)<\/a>/);
  });

  it("puts Block and Send to voicemail inside Next step as quiet links on an ordinary call", () => {
    const mail = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: true } }));
    const next = mail.html.indexOf(">Next step<");
    const block = mail.html.indexOf(`href="${BLOCK_HREF.replace(/&/g, "&amp;")}"`);
    expect(block).toBeGreaterThan(next);
    expect(mail.html.slice(next, block)).not.toContain("</table>");
    expect(mail.html).toMatch(/color:#b42318;text-decoration:underline">Block<\/a>/);
    expect(mail.html).toMatch(/color:#0b5cc9;text-decoration:underline">Send to voicemail<\/a>/);
    // With the Worker's origin each link has its icon, outside the underline.
    const iconed = composeSummaryEmail(recruiter, ctx({ assetOrigin: "https://hub.example.test" }));
    expect(iconed.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-block-red\.png" width="18" height="18"[^>]*><a href="[^"]*action=block[^"]*"[^>]*>Block<\/a>/);
    expect(iconed.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-voicemail-blue\.png" width="18" height="18"[^>]*><a href="[^"]*action=voicemail[^"]*"[^>]*>Send to voicemail<\/a>/);
    expect(mail.html).not.toContain("border:2px solid #e8b4ae");
    expect(mail.html).toContain("Block: never answered, no cost. Voicemail: skips Hazel, about $0.01 a&nbsp;call.");
    // The plain text keeps the full sentences.
    expect(mail.text).toContain(`Block: ${BLOCK_HREF}\n(${BLOCK_EXPLAIN})`);
  });

  it("makes them buttons, in the same place, on a flagged call or a number already on a list", () => {
    const mail = composeSummaryEmail({ ...recruiter, flags: ["sales_pitch"] }, ctx({ media: { recording: true, transcript: true } }));
    const next = mail.html.indexOf(">Next step<");
    const block = mail.html.indexOf(`href="${BLOCK_HREF.replace(/&/g, "&amp;")}"`);
    const voicemail = mail.html.indexOf(`href="${VOICEMAIL_HREF.replace(/&/g, "&amp;")}"`);
    expect(next).toBeGreaterThan(-1);
    expect(block).toBeGreaterThan(next);
    expect(voicemail).toBeGreaterThan(block);
    // Inside the same panel, before Listen and Read transcript.
    expect(mail.html.slice(next, voicemail)).not.toContain("</table>");
    expect(voicemail).toBeLessThan(mail.html.indexOf(">Listen</a>"));
    expect(mail.html).toMatch(/border:2px solid #e8b4ae;[^"]*"[^>]*>Block<\/a>/);
    expect(mail.html).toMatch(/border:2px solid #b9c6da;[^"]*"[^>]*>Send to voicemail<\/a>/);
    expect(mail.html).toContain("rejects calls before anyone answers: no voicemail, no&nbsp;cost.");
    expect(mail.html).toContain("skips Hazel from now on, about $0.01 a&nbsp;call.");
    expect(mail.text).toContain(`Block: ${BLOCK_HREF}\n(${BLOCK_EXPLAIN})\nSend to voicemail: ${VOICEMAIL_HREF}`);
    // A number on the voicemail list gets the buttons and its undo even on an ordinary call.
    const listed = composeSummaryEmail(recruiter, ctx({ actions: [actions[0]!, { kind: "unvoicemail", label: "Let Hazel answer", href: VOICEMAIL_HREF, explain: "Let Hazel answer takes this number off your voicemail list." }] }));
    expect(listed.html).toMatch(/border:2px solid #b9c6da;[^"]*"[^>]*>Let Hazel answer<\/a>/);
    const listedIcons = composeSummaryEmail(recruiter, ctx({ assetOrigin: "https://hub.example.test", actions: [actions[0]!, { kind: "unvoicemail", label: "Let Hazel answer", href: VOICEMAIL_HREF, explain: "x" }] }));
    expect(listedIcons.html).toMatch(/border:2px solid #e8b4ae;[^"]*"><img src="https:\/\/hub\.example\.test\/brand\/icon-block-red\.png"[^>]*>Block<\/a>/);
    expect(listedIcons.html).toMatch(/"><img src="https:\/\/hub\.example\.test\/brand\/icon-answer-blue\.png"[^>]*>Let Hazel answer<\/a>/);
    // Only the bare block link: one action, still in the same place.
    const old = composeSummaryEmail(recruiter, { ...ctx(), actions: undefined, blockUrl: BLOCK_HREF });
    expect(old.html).toContain(">Block</a>");
    expect(old.html).not.toContain(">Send to voicemail</a>");
    expect(costLine(0, 5.7)).toBe("Estimated cost: $0.06 (1 billed minute)");
    expect(costLine(60, 5.7)).toBe("Estimated cost: $0.06 (1 billed minute)");
    expect(costLine(61, 5.7)).toBe("Estimated cost: $0.11 (2 billed minutes)");
    expect(costLine(3000, 5.7)).toBe("Estimated cost: $2.85 (50 billed minutes)");
    expect(costLine(null, 5.7)).toBe("");
  });

  it("calls the panel This number when there is no next step to suggest", () => {
    const mail = composeSummaryEmail({ ...recruiter, suggested_next_step: "not given" }, ctx());
    expect(mail.html).not.toContain(">Next step<");
    expect(mail.html).toContain(">This number<");
    expect(mail.html).toContain(">Block</a>");
  });

  it("links Open in call history to the Hub when there is one, else to the call page", () => {
    const page = composeSummaryEmail(recruiter, ctx());
    expect(page.html).toMatch(/href="https:\/\/hub\.example\.test\/calls\/sess-1\/1\/x"[^>]*>Open in call history<\/a>/);
    expect(page.text).toContain("Open in call history: https://hub.example.test/calls/sess-1/1/x");
    const hub = composeSummaryEmail(recruiter, ctx({ historyUrl: "https://calls.example.test/call/sess-1" }));
    expect(hub.html).toMatch(/href="https:\/\/calls\.example\.test\/call\/sess-1"[^>]*>Open in call history<\/a>/);
  });

  it("puts the play and page icons on Listen and Read transcript", () => {
    const mail = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: true }, assetOrigin: "https://hub.example.test" }));
    expect(mail.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-listen-blue\.png" width="18" height="18" alt=""[^>]*>Listen<\/a>/);
    expect(mail.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-transcript-blue\.png" width="18" height="18" alt=""[^>]*>Read transcript<\/a>/);
  });

  it("is table based with inline styles only, and links to nothing outside the Worker", () => {
    const mail = composeSummaryEmail(recruiter, ctx({ media: { recording: true, transcript: true }, assetOrigin: "https://hub.example.test" }));
    expect(mail.html).not.toMatch(/<style|<script|<link|url\(|@import/i);
    // The brand, the verdict shield, the field icons (Callback, Email, Role, Where, Good times), Block
    // and Send to voicemail, Listen and Read transcript: every image a file on this Worker.
    const imgs = [...mail.html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
    expect(imgs).toEqual([
      "https://hub.example.test/brand/n8-tile-72.png",
      "https://hub.example.test/brand/icon-callback-gray.png",
      "https://hub.example.test/brand/icon-unverified-gray.png",
      "https://hub.example.test/brand/icon-email-gray.png",
      "https://hub.example.test/brand/icon-block-red.png",
      "https://hub.example.test/brand/icon-voicemail-blue.png",
      "https://hub.example.test/brand/icon-role-gray.png",
      "https://hub.example.test/brand/icon-where-gray.png",
      "https://hub.example.test/brand/icon-time-gray.png",
      "https://hub.example.test/brand/icon-listen-blue.png",
      "https://hub.example.test/brand/icon-transcript-blue.png",
    ]);
    // Never an SVG or a web font: Gmail strips both.
    expect(mail.html).not.toMatch(/<svg|@font-face|fonts\.googleapis/i);
    expect(mail.html).toContain('width="560"');
    expect(mail.html).toContain("max-width:560px");
    const hrefs = [...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    // The caller's tel: link, Block, Send to voicemail, Listen, Read transcript, call history.
    expect(hrefs).toHaveLength(6);
    for (const h of hrefs) expect(h).toMatch(/^(https:\/\/hub\.example\.test\/|tel:\+15555550142$)/);
  });

  it("lines up field labels: a field without an icon (Type) is indented by an icon's width", () => {
    const mail = composeSummaryEmail(recruiter, ctx({ assetOrigin: "https://hub.example.test" }));
    // A cell's width leaves out its padding, so the indented cell gives the indent back: 106 + 22 = 128,
    // and the values of both tables start at the same place.
    expect(mail.html).toMatch(/width="106" style="width:106px;padding:8px 12px 8px 0;border-top:[^"]*white-space:nowrap;padding-left:22px;">Type<\/td>/);
    expect(mail.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-where-gray\.png" width="16" height="16"[^>]*>Where<\/td>/);
    // Without the origin there are no icons and no indent.
    expect(composeSummaryEmail(recruiter, ctx()).html).toMatch(/width="104" style="width:104px;padding:8px 12px 8px 0;[^"]*white-space:nowrap;">Type<\/td>/);
  });

  it("puts the line and what happened in the inbox preview", () => {
    const mail = composeSummaryEmail({ ...recruiter, ended_by: "message_taken" }, ctx());
    expect(mail.html).toMatch(/<div style="display:none[^>]*>n8builds\.dev\. Message taken\. Next step: Call back tomorrow morning/);
    const flagged = composeSummaryEmail({ ...recruiter, flags: ["sales_pitch"] }, ctx());
    expect(flagged.html).toMatch(/<div style="display:none[^>]*>n8builds\.dev\. Flagged: Sales pitch\. /);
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
    // The callback number, Read transcript, Open in call history, Block and Send to voicemail.
    expect(mail.html.match(/<a /g)).toHaveLength(5);
  });

  it("notes a match by time or no match, and leaves out buttons it has no link for", () => {
    const byTime = composeSummaryEmail(recruiter, { ...ctx(), match: { call, how: "recent" } });
    expect(byTime.html).toContain("Matched to this call by time.");
    const none = composeSummaryEmail(recruiter, { match: null, viewUrl: null, centsPerMinute: 5.7 });
    expect(none.html).toContain("could not be matched to a call record");
    // Only the callback number the caller gave is a link: no call page, no actions.
    expect([...none.html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1])).toEqual(["tel:+15555550142"]);
  });
});

describe("assistant name", () => {
  it("comes from the setting, with a neutral fallback", () => {
    expect(composeSummaryEmail(recruiter, ctx({ assistantName: "Nova" })).html).toContain("Nova&nbsp;answered");
    expect(composeSummaryEmail({ ...recruiter, ended_by: "assistant_ended_early" }, ctx({ assistantName: "Nova" })).text).toContain("Nova ended the call early");
    const none = composeSummaryEmail(recruiter, ctx({ assistantName: "", actions: [] }));
    expect(none.html).toContain("The assistant&nbsp;answered");
    expect(none.text).not.toContain("Hazel");
  });
});

describe("silent call", () => {
  const silent = { caller_name: "not given", caller_type: "other", organization: "not given", gist: "not given", wants: "not given", callback: "not given", suggested_next_step: "Nothing to do", missing: ["Everything"], is_spam: false };

  it("reads sensibly when the caller said nothing", () => {
    const mail = composeSummaryEmail(silent, ctx());
    expect(mail.subject).toBe("No message: silent call from (555) 555-0142");
    expect(mail.html).toContain("No one&nbsp;spoke");
    // Says plainly what happened: Hazel ended it, nothing went wrong.
    expect(mail.html).toContain("Hazel answered and greeted the caller, heard nothing back, and ended the&nbsp;call.");
    expect(mail.text).toContain("Hazel answered and greeted the caller, heard nothing back, and ended the call.");
    expect(composeSummaryEmail({ ...silent, ended_by: "caller_hung_up" }, ctx()).text).toContain("greeted the caller, who hung up without saying anything.");
    // No "Nothing to do": the panel holds only the number actions, as buttons.
    expect(mail.html).not.toContain("Nothing to");
    expect(mail.text).not.toContain("Next step");
    expect(mail.html).not.toContain(">Next step<");
    expect(mail.html).not.toContain("Still missing");
    expect(mail.html).not.toContain("not given");
    expect(mail.text.split("\n")[1]).toBe("No one spoke");
    expect(mail.html).toContain(">Read transcript</a>");
    expect(mail.html).not.toMatch(/background:#0b5cc9/);
    expect(mail.html.indexOf(">Block</a>")).toBeGreaterThan(mail.html.indexOf(">This number<"));
    expect(mail.html).toMatch(/border:2px solid #e8b4ae;[^"]*"[^>]*>Block<\/a>/);
    expect(mail.html).toContain(">Send to voicemail</a>");
    // The number is the heading, and is not repeated as a contact detail.
    expect(mail.html).not.toContain(">Callback</td>");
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
    // The heading is a block of its own: no pill shares its line, and it comes before anything else.
    expect(mail.html).toMatch(/font-size:18px;line-height:24px;font-weight:800;color:#4a2a9e">Flagged<\/div><div style="margin-top:8px;line-height:0;font-size:0"><span/);
    expect(mail.html.indexOf(">Flagged<")).toBeLessThan(mail.html.indexOf("Alex Example</div>"));
    expect(mail.html.indexOf(">Flagged<")).toBeLessThan(mail.html.indexOf("Hazel&nbsp;answered"));
    expect(mail.html.indexOf(">Flagged<")).toBeGreaterThan(mail.html.indexOf("n8builds.dev"));
    expect(mail.text.split("\n").slice(0, 4)).toEqual(["n8builds.dev, Tue, Dec 1, 2:14 PM PST", "", "FLAGGED: Sales pitch, Crisis, Asked about codes", ""]);
    const order = ["Sales pitch", "Crisis", "Asked about codes"].map((l) => mail.html.indexOf(`>${l}</span>`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Filled for block and care flags, outlined for notes: the level reads without color.
    expect(mail.html).toMatch(/background:#b42318;color:#ffffff;border:1px solid #b42318;[^>]*>Sales pitch</);
    expect(mail.html).toMatch(/background:#5b34c2;color:#ffffff;[^>]*>Crisis</);
    expect(mail.html).toMatch(/background:#ffffff;color:#172036;border:1px solid #aab2c0;[^>]*>Asked about codes</);
  });

  it("shows a red Flagged block for a sales pitch, with Block inside Next step and Listen and Read transcript after it", () => {
    const mail = composeSummaryEmail(flagged(["sales_pitch", "asked_about_codes"], { ended_by: "assistant_ended_early" }), ctx({ media: { recording: true, transcript: true } }));
    expect(mail.subject.startsWith("Sales: Alex Example")).toBe(true);
    expect(mail.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(mail.html).toMatch(/background:#fdeeec;[^"]*"><div style="font-size:18px;[^"]*color:#8f1d13">Flagged</);
    expect(mail.html).toContain(">Sales pitch<");
    expect(mail.html).toContain(">Asked about codes<");
    expect(mail.html).toContain("Block this number if you do not want more calls from&nbsp;it.");
    const next = mail.html.indexOf(">Next step<");
    const block = mail.html.indexOf(">Block</a>");
    expect(next).toBeGreaterThan(-1);
    expect(block).toBeGreaterThan(next);
    // The button sits in the same panel as the advice, before anything else follows.
    expect(mail.html.slice(next, block)).not.toContain("</table>");
    expect(mail.html.match(/>Block<\/a>/g)).toHaveLength(1);
    expect(block).toBeLessThan(mail.html.indexOf(">Listen</a>"));
    // Neither Listen nor Read transcript is filled when Block is the main action.
    expect(mail.html).not.toMatch(/background:#0b5cc9/);
    expect(mail.text).toContain("FLAGGED: Sales pitch, Asked about codes");
    expect(mail.text.indexOf("FLAGGED")).toBeLessThan(mail.text.indexOf("Hazel ended the call early"));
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
      // Block is still offered, in its usual place, but never advised.
      expect(mail.html.indexOf(">Block</a>")).toBeGreaterThan(mail.html.indexOf(">Next step<"));
      expect(mail.html).not.toContain("Block this number if you do not");
      // Flagged takes the violet of care, never the red of Block, even beside a block-level flag.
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
