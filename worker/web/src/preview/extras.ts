// What the preview adds to the recorded Worker data: the planned Google contacts and calendar fields
// (which callers are in the contacts, the meetings Hazel held, which calls are new, the Google
// connection), the voicemail list, two calls the recording has none of (a silent call and a voicemail
// from a contact), and full-length conversations (conversations.ts). Every person, number and time
// here is made up, and the shapes match src/api/types.ts, so the screens are built against the real
// data's form.

import type { BlockedNumber, Booking, CallDetail, CallFilter, CallListItem, ContactInfo, ContactSuggestion, GoogleStatus } from "../api/types";
import { EXTRA_RECORDINGS } from "../../scripts/preview-extra-calls.mjs";
import { CLIENT, RECRUITER, SALES, SILENT, VOICEMAIL_WORDS, type Turn } from "./conversations";

/** Callers in the owner's Google contacts, by number. */
export const CONTACTS: Record<string, ContactInfo> = {
  "+19495550121": { name: "Marco Example", organization: "Fabrikam Dental", personal: false },
  "+17605550145": { name: "Alex Sampleton", organization: null, personal: true },
  "+14155550166": { name: "Sam Testwell", organization: null, personal: false },
};

/** "Save contact" suggestions for callers who gave a name and are not in the contacts. */
export const SUGGESTIONS: Record<string, ContactSuggestion> = {
  "demo-0001-recruiter": { kind: "new", name: "Priya Sample", organization: "Contoso Talent", hasEmail: true, status: "open" },
  "demo-0008-meetup": { kind: "new", name: "Jordan Placeholder", organization: null, hasEmail: false, status: "open" },
  "demo-0016-long-name": { kind: "new", name: "Maximiliana Featherstonehaugh-Example", organization: "Northwind Traders International Recruiting Partners", hasEmail: true, status: "open" },
};

/** The carrier's verdict on each caller's number: A verified, B partly, C not; missing means none was sent. */
export const ATTESTATION: Record<string, "A" | "B" | "C"> = {
  "demo-0001-recruiter": "A",
  "demo-h001-answered": "A",
  "demo-0006-client": "A",
  "demo-0018-voicemail-contact": "A",
  "demo-0002-voicemail": "B",
  "demo-0016-long-name": "B",
  "demo-0003-sales": "C",
  "demo-0013-robocall": "C",
  "demo-0011-collab": "A",
  "demo-h002-answered": "A",
  "demo-0014-personal": "A",
  "demo-0008-meetup": "B",
  "demo-0009-official": "C",
};

/** Calls the owner has not opened yet. */
export const UNSEEN = new Set(["demo-0001-recruiter", "demo-0002-voicemail", "demo-0012-voicemail", "demo-0004-missed", "demo-0018-voicemail-contact"]);

const HOUR = 3_600_000;
const at = (iso: string, secs: number): string => new Date(Date.parse(iso) + secs * 1000).toISOString();

/** A weekday at least `days` ahead, at `hour` Pacific time (the preview assumes standard time, UTC-8). */
function weekdayAt(now: number, days: number, hour: number, minute = 0): Date {
  const d = new Date(now + days * 24 * HOUR);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(hour + 8, minute, 0, 0);
  return d;
}

const weekday = (d: Date | string): string => new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "long" }).format(new Date(d));

/**
 * The meetings, one in each state the Worker has (google/bookings.ts): two holds waiting (one with an
 * email address to invite, one without), one confirmed, and one that expired.
 */
export function makeBookings(now: number): Booking[] {
  const call = weekdayAt(now, 2, 14);
  const coffee = weekdayAt(now, 3, 11);
  const client = weekdayAt(now, 1, 10);
  const collab = weekdayAt(now, 4, 15);
  return [
    {
      id: "bk-demo-1",
      status: "pending",
      kind: "call",
      startsAt: call.toISOString(),
      endsAt: new Date(call.getTime() + HOUR / 2).toISOString(),
      guestName: "Priya Sample",
      hasGuestEmail: true,
      emailIsNew: true,
      reason: "Screening call about a contract role",
      expiresAt: new Date(now + 20 * HOUR).toISOString(),
      callId: "demo-0001-recruiter",
      callerNumber: "+12135550142",
    },
    {
      id: "bk-demo-2",
      status: "pending",
      kind: "in_person",
      startsAt: coffee.toISOString(),
      endsAt: new Date(coffee.getTime() + HOUR).toISOString(),
      guestName: "Jordan Placeholder",
      hasGuestEmail: false,
      emailIsNew: false,
      reason: "Coffee about a meetup talk",
      expiresAt: new Date(now + 22 * HOUR).toISOString(),
      callId: "demo-0008-meetup",
      callerNumber: "+17145550176",
    },
    {
      id: "bk-demo-3",
      status: "confirmed",
      kind: "call",
      startsAt: client.toISOString(),
      endsAt: new Date(client.getTime() + HOUR / 2).toISOString(),
      guestName: "Marco Example",
      hasGuestEmail: true,
      emailIsNew: false,
      reason: "Discovery call about the clinic website",
      expiresAt: null,
      callId: "demo-0006-client",
      callerNumber: "+19495550121",
    },
    {
      id: "bk-demo-4",
      status: "expired",
      kind: "call",
      startsAt: collab.toISOString(),
      endsAt: new Date(collab.getTime() + HOUR / 2).toISOString(),
      guestName: "Sam Testwell",
      hasGuestEmail: true,
      emailIsNew: false,
      reason: "Co-maintaining the webhook library",
      expiresAt: new Date(now - 2 * HOUR).toISOString(),
      callId: "demo-0011-collab",
      callerNumber: "+14155550166",
    },
  ];
}

/** The list row of a call: its detail without the detail-only fields. */
function rowOf(call: CallDetail): CallListItem {
  return {
    id: call.id,
    from: call.from,
    callerIdName: call.callerIdName,
    name: call.name,
    organization: call.organization,
    callerType: call.callerType,
    callerTypeLabel: call.callerTypeLabel,
    gist: call.gist,
    startedAt: call.startedAt,
    durationSecs: call.durationSecs,
    route: call.route,
    kind: call.kind,
    fallbackReason: call.fallbackReason,
    flags: call.flags,
    isSpam: call.isSpam,
    audio: call.audio,
    recordingSecs: call.recordingSecs,
  };
}

function insert(calls: Record<CallFilter, CallListItem[]>, lists: CallFilter[], item: CallListItem): void {
  for (const f of lists) {
    const list = calls[f];
    const i = list.findIndex((c) => Date.parse(c.startedAt) < Date.parse(item.startedAt));
    list.splice(i === -1 ? list.length : i, 0, item);
  }
}

function transcriptOf(turns: readonly Turn[], answeredAt: string, words: Record<string, string>): CallDetail["transcript"] {
  return turns.map(([role, text, secs]) => ({ role, text: text.replace(/\{(\w+)\}/g, (_, k: string) => words[k] ?? k), at: at(answeredAt, secs) }));
}

/**
 * Prepares the recorded calls for the preview: adds the silent call and the voicemail from a contact,
 * and gives the recruiter, client, sales and silent calls their full conversations, with the days of
 * the meetings Hazel held in them.
 */
export function prepareCalls(calls: Record<CallFilter, CallListItem[]>, details: Record<string, CallDetail>, bookings: Booking[]): void {
  const wrong = details["demo-0010-wrong"];
  const dana = details["demo-0002-voicemail"];
  if (wrong) {
    const startedAt = at(wrong.startedAt, -30 * 60);
    const silent: CallDetail = {
      ...wrong,
      id: "demo-0017-silent",
      from: "+13235550127",
      callerIdName: null,
      name: null,
      organization: null,
      callerType: "other",
      callerTypeLabel: "Call",
      gist: "Nobody spoke; the line stayed quiet until Hazel ended the call.",
      startedAt,
      answeredAt: at(startedAt, 3),
      durationSecs: 27,
      flags: [{ code: "silent", label: "Silent" }],
      isSpam: false,
      endedBy: "assistant_ended_early",
      summary: wrong.summary ? { ...wrong.summary, gist: "Nobody spoke; the line stayed quiet until Hazel ended the call.", nextStep: "Nothing to do.", facts: [], missing: [] } : null,
      transcript: [],
    };
    details[silent.id] = silent;
    insert(calls, ["all", "assistant", "flagged"], rowOf(silent));
  }
  if (dana) {
    // A voicemail from someone in the contacts, two hours before Dana's.
    const startedAt = at(dana.startedAt, -2 * 60 * 60);
    const recordingSecs = EXTRA_RECORDINGS.find((r) => r.id === "demo-0018-voicemail-contact")?.recordingSecs ?? 46;
    const marco: CallDetail = {
      ...dana,
      id: "demo-0018-voicemail-contact",
      from: "+19495550121",
      callerIdName: "FABRIKAM DENTAL",
      name: "Marco Example",
      organization: "Fabrikam Dental",
      startedAt,
      answeredAt: at(startedAt, 18),
      durationSecs: 18 + 6 + recordingSecs,
      recordingSecs,
      // Dana's reason too: the daily spending limit was reached that morning.
      flags: [],
      isSpam: false,
    };
    details[marco.id] = marco;
    insert(calls, ["all", "missed", "voicemail"], rowOf(marco));
  }

  const dayOf = (callId: string): Record<string, string> => {
    const b = bookings.find((x) => x.callId === callId);
    const start = b?.startsAt ? new Date(b.startsAt) : null;
    return start ? { day: weekday(start), next: weekday(new Date(start.getTime() + 24 * HOUR)) } : {};
  };
  const conversations: Array<[string, readonly Turn[], number]> = [
    ["demo-0001-recruiter", RECRUITER, 214],
    ["demo-0006-client", CLIENT, 198],
    ["demo-0003-sales", SALES, 41],
    ["demo-0017-silent", SILENT, 27],
  ];
  for (const [id, turns, secs] of conversations) {
    const call = details[id];
    if (!call?.answeredAt) continue;
    call.transcript = transcriptOf(turns, call.answeredAt, dayOf(id));
    call.durationSecs = secs;
    for (const list of Object.values(calls)) for (const row of list) if (row.id === id) row.durationSecs = secs;
  }
  const recruiter = details["demo-0001-recruiter"];
  const b = bookings.find((x) => x.callId === "demo-0001-recruiter");
  if (recruiter?.summary && b?.startsAt) {
    recruiter.summary = {
      ...recruiter.summary,
      gist: "Recruiter with a six-month senior full-stack contract at Northwind Health; a screening call is held for " + weekday(b.startsAt) + ".",
      nextStep: `Confirm or decline the ${weekday(b.startsAt)} 2 PM hold; the job description is coming by email.`,
    };
  }
  const client = details["demo-0006-client"];
  if (client?.summary) {
    client.summary = {
      ...client.summary,
      facts: [
        { label: "Wants", value: "The clinic website rebuilt with online booking, in English and Spanish" },
        { label: "When", value: "Before the second office opens in February" },
        { label: "Good times", value: "Tuesday or Wednesday mornings, 8 to 10" },
        { label: "Reach them", value: "(949) 555-0121" },
      ],
    };
  }
}

/** The voicemail list: a caller who leaves spam messages, and a number added from a call email. */
export function makeVoicemailList(now: number): BlockedNumber[] {
  return [
    { number: "+17025550188", note: "Leaves the same message every week", createdAt: new Date(now - 3 * 24 * HOUR).toISOString(), lastCallAt: new Date(now - 26 * HOUR).toISOString(), calls: 2 },
    { number: "+18665550199", note: null, createdAt: new Date(now - 9 * 24 * HOUR).toISOString(), lastCallAt: null, calls: 0 },
  ];
}

export function makeGoogle(now: number, connected: boolean): GoogleStatus {
  if (!connected) return { connected: false, contacts: null, calendar: null, meetings: null };
  return {
    connected: true,
    contacts: { count: 214, refreshedAt: new Date(now - 38 * 60_000).toISOString() },
    calendar: { name: "Primary calendar" },
    meetings: { timeZone: "America/Los_Angeles", days: [1, 2, 3, 4, 5], callWindow: ["09:00", "17:00"], inPersonWindow: ["10:00", "16:00"], holdExpiryHours: 24 },
  };
}

/** A call with the planned fields filled in from the tables above. */
export function withExtras<T extends CallListItem | CallDetail>(
  call: T,
  ctx: { bookings: Booking[]; seen: ReadonlySet<string>; contacts: Readonly<Record<string, ContactInfo>> },
): T {
  const booking = ctx.bookings.find((b) => b.callId === call.id) ?? null;
  const out: T = {
    ...call,
    contact: call.from ? (ctx.contacts[call.from] ?? null) : null,
    booking,
    seen: !UNSEEN.has(call.id) || ctx.seen.has(call.id),
    callerAttestation: ATTESTATION[call.id] ?? null,
    callerAttestationValidated: ATTESTATION[call.id] ? true : null,
    voicemailTranscript: call.kind === "voicemail" ? (VOICEMAIL_WORDS[call.id] ?? null) : null,
    // The carrier labeled this caller "SPAM LIKELY"; the recording predates the spam field for voicemail.
    isSpam: call.id === "demo-0007-voicemail-spam" ? true : call.isSpam,
  };
  if ("transcript" in out) {
    const suggestion = SUGGESTIONS[call.id];
    out.contactSuggestion = suggestion && !out.contact ? suggestion : null;
  }
  return out;
}
