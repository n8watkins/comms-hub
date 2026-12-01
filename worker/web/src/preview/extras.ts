// What the preview shows of the planned Google contacts and calendar data, which the recorded Worker
// does not send yet: which callers are in the contacts, the meetings Hazel proposed, which calls are new,
// the Google connection, and the voicemail list. Every person, number and time here is made up, and the shapes match
// src/api/types.ts, so the screens are built against the real data's form.

import type { BlockedNumber, Booking, CallDetail, CallListItem, ContactInfo, ContactSuggestion, GoogleStatus } from "../api/types";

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
  const out: T = { ...call, contact: call.from ? (ctx.contacts[call.from] ?? null) : null, booking, seen: !UNSEEN.has(call.id) || ctx.seen.has(call.id) };
  if ("transcript" in out) {
    const suggestion = SUGGESTIONS[call.id];
    out.contactSuggestion = suggestion && !out.contact ? suggestion : null;
  }
  return out;
}
