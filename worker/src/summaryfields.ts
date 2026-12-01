// The model of a stored call summary.
//
// Every field of a summary is untrusted text, said by a caller and written down by a model. It is
// cleaned here (no links, one line, bounded length) and escaped again wherever it is shown. Two shapes
// are accepted: the current one (organization, gist, wants, ...) and the one stored before it
// (company, reason, ...), so calls already in the database still read well.

import { formatPhone } from "./phone";
import { clean } from "./summary";

export const CALLER_TYPES = ["recruiter", "client", "meetup_contact", "collaborator", "personal", "sales", "robocall_or_scam", "other"] as const;
export type CallerType = (typeof CALLER_TYPES)[number];

export const TYPE_LABELS: Record<CallerType, string> = {
  recruiter: "Recruiter",
  client: "Client",
  meetup_contact: "Meetup contact",
  collaborator: "Collaborator",
  personal: "Personal",
  sales: "Sales",
  robocall_or_scam: "Robocall",
  other: "Call",
};

// Calls stored before the richer schema used these caller types.
const OLD_TYPES: Record<string, CallerType> = {
  potential_client: "client",
  vendor_or_sales: "sales",
  colleague_or_friend: "personal",
};

/** What the assistant noticed about the call, set by the insight. Only these values are ever kept. */
export const FLAGS = [
  "sales_pitch",
  "robocall",
  "refused_to_identify",
  "abusive",
  "off_topic",
  "unintelligible",
  "silent",
  "wrong_number",
  "legal_or_official",
  "crisis",
  "possible_ai_caller",
  "recording_objection",
  "deletion_request",
  "asked_for_private_details",
  "claimed_authority_or_urgency",
  "asked_about_codes",
] as const;
export type Flag = (typeof FLAGS)[number];

export const FLAG_LABELS: Record<Flag, string> = {
  sales_pitch: "Sales pitch",
  robocall: "Robocall",
  refused_to_identify: "Would not say who they are",
  abusive: "Abusive",
  off_topic: "Off topic",
  unintelligible: "Could not be understood",
  silent: "Silent",
  wrong_number: "Wrong number",
  legal_or_official: "Legal or official",
  crisis: "Crisis",
  possible_ai_caller: "Possible AI caller",
  recording_objection: "Objected to recording",
  deletion_request: "Asked to delete their data",
  asked_for_private_details: "Asked for private details",
  claimed_authority_or_urgency: "Claimed authority or urgency",
  asked_about_codes: "Asked about codes",
};

export const ENDED_BY = ["message_taken", "assistant_ended_early", "caller_hung_up", "timed_out"] as const;
export type EndedBy = (typeof ENDED_BY)[number];

/** Flags that mean the owner will probably want the number blocked. */
const BLOCK_FIRST: readonly Flag[] = ["sales_pitch", "robocall", "abusive", "refused_to_identify", "possible_ai_caller"];
/** Subject prefix per flag, in the order they win when several are set. */
const SUBJECT_PREFIXES: ReadonlyArray<[Flag, string]> = [
  ["crisis", "Crisis call:"],
  ["legal_or_official", "Legal or official:"],
  ["sales_pitch", "Sales:"],
  ["robocall", "Robocall:"],
  ["abusive", "Abusive caller:"],
  ["refused_to_identify", "Unknown caller would not identify:"],
  ["possible_ai_caller", "Possible AI caller:"],
];

export const BLOCK_NEXT_STEP = "Block this number if you do not want more calls from it.";

const NOT_GIVEN =new Set(["", "not given", "n/a", "na", "none", "unknown", "not specified", "not provided", "not mentioned", "unspecified"]);

/** Every field as short, link-free text; "" means the caller did not give it. */
export interface SummaryFields {
  callerName: string;
  callerType: CallerType;
  organization: string;
  hiringCompany: string;
  role: string;
  workArrangement: string;
  employmentType: string;
  payMentioned: string;
  gist: string;
  wants: string;
  goodTimes: string;
  callback: string;
  emailGiven: string;
  missing: string[];
  nextStep: string;
  isSpam: boolean;
  flags: Flag[];
  endedBy: EndedBy | "";
}

function keyOf(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
}

/** Only known flag values survive; anything else (or a non-array) is dropped. Duplicates go and the order is fixed. */
export function parseFlags(value: unknown): Flag[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set(value.slice(0, 40).map(keyOf));
  return FLAGS.filter((f) => seen.has(f));
}

export function parseEndedBy(value: unknown): EndedBy | "" {
  const key = keyOf(value);
  return (ENDED_BY as readonly string[]).includes(key) ? (key as EndedBy) : "";
}

/** True when the owner is likely to want to block the number, so the Block button goes first. Never for crisis or official calls. */
export function isBlockFirst(f: SummaryFields): boolean {
  if (f.flags.includes("crisis") || f.flags.includes("legal_or_official")) return false;
  return f.flags.some((x) => BLOCK_FIRST.includes(x));
}

/** The subject prefix for the most important flag, or "" when none has one. */
export function flagPrefix(f: SummaryFields): string {
  return SUBJECT_PREFIXES.find(([flag]) => f.flags.includes(flag))?.[1] ?? "";
}

/** The summary's own next step, or the block advice for a block-first call without one. */
export function nextStepFor(f: SummaryFields): string {
  return f.nextStep || (isBlockFirst(f) ? BLOCK_NEXT_STEP : "");
}

function given(value: unknown, max = 300): string {
  const text = clean(value, max);
  return NOT_GIVEN.has(text.toLowerCase().replace(/[.!]+$/, "")) ? "" : text;
}

function callerTypeOf(value: unknown): CallerType {
  const key = typeof value === "string" ? value.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
  if ((CALLER_TYPES as readonly string[]).includes(key)) return key as CallerType;
  return OLD_TYPES[key] ?? "other";
}

/** Reads a stored summary of either shape. Anything missing or odd becomes "", and nothing is trusted. */
export function normalizeSummary(summary: Record<string, unknown>): SummaryFields {
  const missingRaw = Array.isArray(summary.missing) ? summary.missing : [];
  const missing = missingRaw
    .map((m) => given(m, 120))
    .filter((m) => m !== "")
    .slice(0, 8);
  return {
    callerName: given(summary.caller_name, 100),
    callerType: callerTypeOf(summary.caller_type),
    organization: given(summary.organization ?? summary.company, 120),
    hiringCompany: given(summary.hiring_company, 120),
    role: given(summary.role, 150),
    workArrangement: given(summary.work_arrangement, 60),
    employmentType: given(summary.employment_type, 60),
    payMentioned: given(summary.pay_mentioned, 150),
    gist: given(summary.gist ?? summary.reason, 400),
    wants: given(summary.wants, 300),
    goodTimes: given(summary.good_times, 150),
    callback: given(summary.callback, 200),
    emailGiven: given(summary.email_given, 150),
    missing,
    nextStep: given(summary.suggested_next_step, 300),
    isSpam: summary.is_spam === true || String(summary.is_spam).trim().toLowerCase() === "true",
    flags: parseFlags(summary.flags),
    endedBy: parseEndedBy(summary.ended_by),
  };
}

const E164 = /^\+[1-9]\d{6,14}$/;

/** Phone numbers written in free text ("(555) 555-0199, or my cell"), as E.164; US numbers get +1. */
export function phonesIn(text: string): string[] {
  const out: string[] = [];
  const us = /(?<![\d+])(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/g;
  for (const m of text.matchAll(us)) out.push(`+1${m[1]}${m[2]}${m[3]}`);
  for (const m of text.matchAll(/(?<!\d)\+([2-9]\d{6,14})(?!\d)/g)) out.push(`+${m[1]}`);
  return [...new Set(out)];
}

/** One labeled contact detail; `tel` is set when the value is a number that can be dialed. */
export interface ContactDetail {
  label: string;
  value: string;
  tel: string | null;
}

/**
 * The caller's contact details, each once and labeled, for the top of an email or page:
 * - Callback: the number the caller asked to be called back on, or else the number they called from.
 * - Called from: the caller ID number, only when the caller gave a different callback number.
 * - Email: the address the caller gave.
 * A callback that is words without a number ("this number") adds nothing.
 */
export function contactDetails(f: SummaryFields | null, callerNumber: string | null | undefined): ContactDetail[] {
  const callerId = callerNumber && E164.test(callerNumber) ? callerNumber : null;
  const given = f ? (phonesIn(f.callback).find((n) => n !== callerId) ?? null) : null;
  const row = (label: string, number: string): ContactDetail => ({ label, value: formatPhone(number), tel: number });
  const out: ContactDetail[] = [];
  if (given) {
    out.push(row("Callback", given));
    if (callerId) out.push(row("Called from", callerId));
  } else if (callerId) {
    out.push(row("Callback", callerId));
  }
  // An address said as part of the callback ("alex@example.test or this number") counts as given.
  const email = f?.emailGiven || (f ? (/[^\s@,;()<>]+@[^\s@,;()<>]+\.[A-Za-z]{2,}/.exec(f.callback)?.[0] ?? "") : "");
  if (email) out.push({ label: "Email", value: email, tel: null });
  return out;
}

/** The rows of the facts table, which depend on who called. "" means not given. Contact details are separate (contactDetails). */
export function factRows(f: SummaryFields): Array<[string, string]> {
  if (f.callerType === "recruiter") {
    return [
      ["Role", f.role],
      ["Hiring company", f.hiringCompany],
      ["Where", f.workArrangement],
      ["Type", f.employmentType],
      ["Pay", f.payMentioned],
      ["Good times", f.goodTimes],
    ];
  }
  return [
    ["Wants", f.wants],
    ["Good times", f.goodTimes],
  ];
}
