// The parts the integration added to the shared email and page kit: the summary email's extras (a
// proposed time, contact actions), the human route, ring times, caller ID names and the hold email.

import { describe, expect, it } from "vitest";
import type { CallRow } from "../src/calls";
import { outcomeFor, ringMeta } from "../src/emailkit";
import { composeHoldExpiredEmail } from "../src/google/holdemail";
import { formatCallerName } from "../src/phone";
import { composeSummaryEmail, type SummaryExtras } from "../src/summaryemail";

const call: CallRow = {
  call_session_id: "sess-1",
  call_control_id: "cc",
  from_number: "+15555550142",
  to_number: "+15555550199",
  caller_name: "ALEX EXAMPLE",
  received_at: "2026-12-01T22:14:00.000Z",
  started_at: "2026-12-01T22:14:00.000Z",
  answered_at: "2026-12-01T22:14:20.000Z",
  duration_secs: 125,
  recording_secs: null,
  screening: "clear",
  route: "assistant",
  fallback_reason: null,
  status: "completed",
  answered_by: null,
  app_ring_secs: 15,
  cell_ring_secs: null,
  human_leg_control_id: null,
};

const summary = { caller_name: "Alex Example", caller_type: "recruiter", gist: "Has a role.", suggested_next_step: "Confirm the time.", ended_by: "message_taken" };

const extras: SummaryExtras = {
  panels: [
    {
      title: "Proposed time",
      lines: ["Call with Alex Example", "Tue, Dec 8, 9:00 AM PST", "About: A role <b>now</b>"],
      tone: "neutral",
      actions: [
        { label: "Confirm", href: "https://hub.example.test/google/confirm/x/1/s", tone: "primary" },
        { label: "Decline", href: "https://hub.example.test/google/decline/x/1/s", tone: "secondary" },
      ],
    },
  ],
  quiet: [{ label: "Save contact (N8 Builds)", href: "https://hub.example.test/google/save-contact/y/1/s" }],
};

const ctx = (extra: Partial<Parameters<typeof composeSummaryEmail>[1]> = {}) => ({
  match: { call, how: "id" as const },
  blockUrl: "https://hub.example.test/blocklist?action=block&number=%2B15555550142&exp=1&sig=x",
  viewUrl: "https://hub.example.test/calls/sess-1/1/x",
  centsPerMinute: 5.7,
  assistantName: "Hazel",
  media: { recording: true, transcript: true },
  ...extra,
});

/** The filled (primary) buttons in an email: their background is the action blue. */
const filled = (html: string): string[] =>
  [...html.matchAll(/(?:background:#0b5cc9;color:#ffffff;border:2px solid #0b5cc9[^>]*>|bgcolor="#0b5cc9"[^>]*><a [^>]*>)(?:<img[^>]*>)?([^<]+)<\/a>/g)].map((m) => m[1] ?? "");

describe("summary email extras", () => {
  it("puts Confirm and Decline inside the Proposed time panel, with Confirm the only filled button", () => {
    const mail = composeSummaryEmail(summary, ctx({ extras }));
    expect(filled(mail.html)).toEqual(["Confirm"]);
    const panelAt = mail.html.indexOf(">Proposed time<");
    expect(panelAt).toBeGreaterThan(mail.html.indexOf(">Next step<"));
    expect(mail.html.indexOf(">Confirm</a>")).toBeGreaterThan(panelAt);
    expect(mail.html.indexOf(">Decline</a>")).toBeLessThan(mail.html.indexOf(">Listen</a>"));
    // Values are escaped; the headline is bold.
    expect(mail.html).toContain("<strong>Call with Alex&nbsp;Example</strong>");
    // Detail lines wrap where they run out of room: no glued last words that break a line early.
    expect(mail.html).toContain("About: A role &lt;b&gt;now&lt;/b&gt;");
    // The inbox preview leads with the proposal.
    expect(mail.html).toContain("Proposed time: Call with Alex Example, Tue, Dec 8, 9:00 AM PST");
  });

  it("shows Save contact as a quiet blue link after Listen, Read transcript and the call history link", () => {
    const mail = composeSummaryEmail(summary, ctx({ extras: { panels: [], quiet: extras.quiet } }));
    // No decision to make, so nothing is filled.
    expect(filled(mail.html)).toEqual([]);
    expect(mail.html).toMatch(/color:#0b5cc9;text-decoration:underline">Save contact \(N8 Builds\)<\/a>/);
    expect(mail.html.indexOf("Save contact")).toBeGreaterThan(mail.html.indexOf(">Open in call history</a>"));
    // Block stays where it always is, inside the next step.
    expect(mail.html.indexOf(">Block</a>")).toBeLessThan(mail.html.indexOf(">Listen</a>"));
    expect(mail.text).toContain("Save contact (N8 Builds): https://hub.example.test/google/save-contact/y/1/s");
  });

  it("writes the extras into the plain text in the same order", () => {
    const text = composeSummaryEmail(summary, ctx({ extras })).text;
    expect(text).toContain("Proposed time:\nCall with Alex Example\nTue, Dec 8, 9:00 AM PST\nAbout: A role <b>now</b>\nConfirm: https://hub.example.test/google/confirm/x/1/s\nDecline:");
    expect(text.indexOf("Proposed time:")).toBeGreaterThan(text.indexOf("Next step:"));
  });

  it("adds the ring time to the meta line and uses a readable caller ID name", () => {
    const mail = composeSummaryEmail({ caller_type: "other", gist: "Hi." }, ctx());
    expect(mail.text.split("\n")[2]).toBe("2 min 5 s call. Estimated cost: $0.17 (3 billed minutes). App rang 15 s");
    expect(mail.text).toContain("\nAlex Example\n");
  });
});

describe("the human route", () => {
  it("says who answered, in green", () => {
    const base = { endedBy: "", silent: false, durationSecs: 60, fallbackReason: null, screening: "clear", assistantName: "Hazel" };
    expect(outcomeFor({ ...base, route: "human", answeredBy: "app" })).toEqual({ text: "You answered on the app", tone: "ok" });
    expect(outcomeFor({ ...base, route: "human", answeredBy: "cell" })).toEqual({ text: "You answered on your cell", tone: "ok" });
    expect(outcomeFor({ ...base, route: "human" })).toEqual({ text: "You answered", tone: "ok" });
  });

  it("lists only the phones that rang", () => {
    expect(ringMeta(null, null)).toEqual([]);
    expect(ringMeta(15, null)).toEqual(["App rang 15 s"]);
    expect(ringMeta(15, 62)).toEqual(["App rang 15 s", "Cell rang 1 min 2 s"]);
  });
});

describe("formatCallerName", () => {
  it("title-cases a name sent in capitals and leaves everything else alone", () => {
    expect(formatCallerName("JORDAN SAMPLE")).toBe("Jordan Sample");
    expect(formatCallerName("MARY-ANN O'SAMPLE")).toBe("Mary-Ann O'Sample");
    expect(formatCallerName("Jordan McSample")).toBe("Jordan McSample");
    expect(formatCallerName("+15555550100")).toBe("+15555550100");
    expect(formatCallerName("")).toBe("");
  });
});

describe("the hold-expired email", () => {
  const hold = { kind: "call", guestName: "Alex Example", startsAt: "2026-12-08T17:00:00.000Z", reason: "A role", callerNumber: "+15555550142", toNumber: "+15555550199" };

  it("uses the strip, a panel per hold and one Call back button", () => {
    const mail = composeHoldExpiredEmail([hold], new Date("2026-12-07T18:00:00.000Z"));
    expect(mail.subject).toBe("Hold expired: Alex Example");
    expect(mail.html).toContain(">n8builds.dev</td>");
    // Without WORKER_URL the brand is text only.
    expect(mail.html).not.toContain("<img");
    expect(mail.html).toContain("Proposed time expired");
    expect(mail.html).toMatch(/>Callback<\/td><td[^>]*><a href="tel:\+15555550142"[^>]*>\(555\) 555-0142<\/a>/);
    expect(filled(mail.html)).toEqual(["Call Alex back"]);
    expect(mail.html).not.toContain("Open in call history");
    expect(mail.text).toContain("Nobody was told.");
    expect(mail.text).toContain("Call Alex back: tel:+15555550142");
    expect(mail.text.startsWith("n8builds.dev, Mon, Dec 7, 10:00 AM PST\nProposed time expired\n")).toBe(true);
  });

  it("shows the icon with WORKER_URL and links each call to its history", () => {
    const mail = composeHoldExpiredEmail([{ ...hold, historyUrl: "https://calls.example.test/call/sess-1" }], new Date("2026-12-07T18:00:00.000Z"), "https://hub.example.test");
    expect(mail.html).toContain('src="https://hub.example.test/brand/n8-tile-72.png"');
    expect(mail.html).toMatch(/href="https:\/\/calls\.example\.test\/call\/sess-1"[^>]*>Open in call history<\/a>/);
    expect(mail.text).toContain("Open in call history: https://calls.example.test/call/sess-1");
    // Call back carries the phone icon, white on the filled button; a second hold's is blue on an outlined one.
    expect(mail.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-phone-white\.png"[^>]*>Call Alex back<\/a>/);
    const two = composeHoldExpiredEmail([hold, { ...hold, guestName: "Robin Sample" }], new Date("2026-12-07T18:00:00.000Z"), "https://hub.example.test");
    expect(two.html).toMatch(/<img src="https:\/\/hub\.example\.test\/brand\/icon-phone-blue\.png"[^>]*>Call Robin back<\/a>/);
    // No Block or Send to voicemail: these are people the owner chose to meet.
    expect(mail.html).not.toContain(">Block</a>");
  });

  it("covers several holds in one email, each with its own quiet Call back", () => {
    const mail = composeHoldExpiredEmail([hold, { ...hold, guestName: "Robin Sample", toNumber: null, callerNumber: null }]);
    expect(mail.subject).toBe("2 holds expired");
    expect(mail.html).toContain("2 proposed times expired");
    expect(filled(mail.html)).toEqual([]);
    expect(mail.html).toContain(">Call Alex back</a>");
  });
});
