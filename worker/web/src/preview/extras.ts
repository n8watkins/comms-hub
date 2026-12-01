// What the preview shows of the planned Google contacts and calendar data, which the recorded Worker
// does not send yet: which callers are in the contacts, the meetings Hazel proposed, which calls are new,
// the Google connection, and the voicemail list. Every person, number and time here is made up, and the shapes match
// src/api/types.ts, so the screens are built against the real data's form.

import type { BlockedNumber, Booking, CallDetail, CallFilter, CallListItem, ContactInfo, ContactSuggestion, GoogleStatus } from "../api/types";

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

/** What the voicemail messages say (made up). A message without text has not been transcribed yet. */
export const VOICEMAIL_TEXT: Record<string, string> = {
  "demo-0002-voicemail":
    "Hi, this is Dana. I'm calling about the quote you sent last week for the booking site. Could you call me back this afternoon? Thanks so much.",
  "demo-0007-voicemail-spam": "This is an important message about your business listing. Press one now to speak with a listing specialist.",
};

/**
 * A silent call, which the recording has none of: the assistant answered and nobody spoke. Made from the
 * wrong-number call's shape, half an hour before it, and put in every list it belongs to.
 */
export function addSilentCall(calls: Record<CallFilter, CallListItem[]>, details: Record<string, CallDetail>): void {
  const base = details["demo-0010-wrong"];
  if (!base) return;
  const startedAt = new Date(Date.parse(base.startedAt) - 30 * 60_000).toISOString();
  const answeredAt = new Date(Date.parse(startedAt) + 3000).toISOString();
  const call: CallDetail = {
    ...base,
    id: "demo-0017-silent",
    from: "+13235550127",
    callerIdName: null,
    name: null,
    organization: null,
    callerType: "other",
    callerTypeLabel: "Call",
    gist: "Nobody spoke; the line stayed quiet until Hazel ended the call.",
    startedAt,
    answeredAt,
    durationSecs: 24,
    flags: [{ code: "silent", label: "Silent" }],
    isSpam: false,
    endedBy: "assistant_ended_early",
    summary: base.summary ? { ...base.summary, gist: "Nobody spoke; the line stayed quiet until Hazel ended the call.", nextStep: "Nothing to do.", facts: [], missing: [] } : null,
    transcript: [
      { role: "assistant", text: "Hi, you've reached N8 Builds. This is Hazel. Who's calling?", at: answeredAt },
      { role: "assistant", text: "I can't hear anything on the line. I'll end the call now; feel free to call back.", at: new Date(Date.parse(answeredAt) + 18000).toISOString() },
    ],
  };
  details[call.id] = call;
  // The list row: the detail without its detail-only fields.
  const item: CallListItem = {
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
  for (const f of ["all", "assistant", "flagged"] as const) {
    const list = calls[f];
    const at = list.findIndex((c) => Date.parse(c.startedAt) < Date.parse(startedAt));
    list.splice(at === -1 ? list.length : at, 0, item);
  }
}

/** Calls the owner has not opened yet. */
export const UNSEEN = new Set(["demo-0001-recruiter", "demo-0002-voicemail", "demo-0012-voicemail", "demo-0004-missed"]);

const HOUR = 3_600_000;

/** A weekday at least `days` ahead, at `hour` Pacific time (the preview assumes standard time, UTC-8). */
function weekdayAt(now: number, days: number, hour: number, minute = 0): Date {
  const d = new Date(now + days * 24 * HOUR);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(hour + 8, minute, 0, 0);
  return d;
}

export function makeBookings(now: number): Booking[] {
  const call = weekdayAt(now, 2, 14);
  const coffee = weekdayAt(now, 3, 11);
  const client = weekdayAt(now, 1, 10);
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
      reason: "Intro call about a contract role",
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
      reason: "Review the booking page changes",
      expiresAt: null,
      callId: "demo-0006-client",
      callerNumber: "+19495550121",
    },
  ];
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
    voicemailTranscript: call.kind === "voicemail" ? (VOICEMAIL_TEXT[call.id] ?? null) : null,
    // The carrier labeled this caller "SPAM LIKELY"; the recording predates the spam field for voicemail.
    isSpam: call.id === "demo-0007-voicemail-spam" ? true : call.isSpam,
  };
  if ("transcript" in out) {
    const suggestion = SUGGESTIONS[call.id];
    out.contactSuggestion = suggestion && !out.contact ? suggestion : null;
  }
  return out;
}
