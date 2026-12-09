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
  /** The caller's own job title ("Talent partner"), when the summary has one (`caller_title` or `job_title`). */
  callerTitle: string;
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
  /**
   * The language the caller spoke when it was not English ("Spanish"), from `spoken_language`; "" for
   * English, for a summary without the field and for anything unusable. Every other field is in English.
   */
  spokenLanguage: string;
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
    callerTitle: given(summary.caller_title ?? summary.job_title, 100),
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
    spokenLanguage: parseLanguage(summary.spoken_language),
  };
}

/** Words that mean English, in the forms a model may write it. */
const ENGLISH = new Set(["english", "en", "en-us", "en_us", "american english", "us english"]);

/**
 * A language name, as the owner reads it ("Spanish"), or "" for English and anything unusable: only
 * letters, spaces, hyphens, apostrophes, commas and "and", at most 40 characters, so a model's sentence
 * or a link never ends up in "Spoken in ..., translated".
 */
export function parseLanguage(value: unknown): string {
  const text = given(value, 60).replace(/[.!]+$/, "");
  if (text === "" || text.length > 40 || ENGLISH.has(text.toLowerCase())) return "";
  if (!/^[\p{L}][\p{L} ,'-]*$/u.test(text)) return "";
  return text
    .split(" ")
    .map((w) => (w === "and" ? w : sentenceCase(w)))
    .join(" ");
}

/** "Spoken in Spanish, translated" for a call in another language; "" for English. */
export function translationNote(f: Pick<SummaryFields, "spokenLanguage"> | null): string {
  return f?.spokenLanguage ? `Spoken in ${f.spokenLanguage}, translated` : "";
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
  /** A short note under the value: the carrier's verdict, beside the number the call came from. */
  note?: string | null;
}

/**
 * The carrier's STIR/SHAKEN verdict on the caller's number, in plain words. Caller ID can be faked, so
 * this is the only outside signal of whether the number is real; nothing is claimed when Telnyx sent
 * nothing.
 *   A, validated (or not said)   "Number verified by carrier": the carrier knows the caller and the number
 *   B                            "Partly verified": the carrier knows the caller, not that they own the number
 *   C, or a failed validation    "Not verified"
 *   nothing                      "No verification sent"
 */
export function carrierWords(attestation: string | null | undefined, validated: number | boolean | null | undefined): string {
  const a = typeof attestation === "string" ? attestation.trim().toUpperCase() : "";
  if (a !== "A" && a !== "B" && a !== "C") return "No verification sent";
  if (validated === false || validated === 0 || a === "C") return "Not verified";
  return a === "A" ? "Number verified by carrier" : "Partly verified";
}

const nameKey = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((w) => w !== "");

/**
 * Whether the name the caller gave and the owner's contact name for that number agree: the same first
 * name, or every word of one inside the other ("Sam" and "Sam Example"). Only for the owner's eyes.
 */
export function namesAgree(said: string, contact: string): boolean {
  const a = nameKey(said);
  const b = nameKey(contact);
  if (a.length === 0 || b.length === 0) return true;
  if (a[0] === b[0]) return true;
  return a.every((w) => b.includes(w)) || b.every((w) => a.includes(w));
}

/** What the owner sees about a known number: whose contact it is, what the caller said, and whether they differ. */
export interface ContactMatch {
  /** "Number matches your contact: Jordan Sample", or "" when the number is not in the contacts. */
  matches: string;
  /** "Caller said: Jordan", only when the number matches a contact and the caller gave a name. */
  said: string;
  /** True when both names exist and disagree: "Name differs from your contact". */
  differs: boolean;
}

export const NAME_DIFFERS = "Name differs from your contact";

export function contactMatch(contactName: string | null | undefined, saidName: string | null | undefined): ContactMatch {
  const contact = (contactName ?? "").trim();
  const said = (saidName ?? "").trim();
  if (!contact) return { matches: "", said: "", differs: false };
  return {
    matches: `Number matches your contact: ${contact}`,
    said: said ? `Caller said: ${said}` : "",
    differs: said !== "" && !namesAgree(said, contact),
  };
}

/**
 * The caller's contact details, each once and labeled, for the top of an email or page:
 * - Callback: the number the caller asked to be called back on, or else the number they called from.
 * - Called from: the caller ID number, only when the caller gave a different callback number.
 * - Email: the address the caller gave.
 * A callback that is words without a number ("this number") adds nothing.
 */
export function contactDetails(f: SummaryFields | null, callerNumber: string | null | undefined, verification: string | null = null): ContactDetail[] {
  const callerId = callerNumber && E164.test(callerNumber) ? callerNumber : null;
  const given = givenCallback(f, callerId);
  const row = (label: string, number: string, note: string | null = null): ContactDetail => ({ label, value: formatPhone(number), tel: number, note });
  const out: ContactDetail[] = [];
  if (given) {
    out.push(row("Callback", given));
    if (callerId) out.push(row("Called from", callerId, verification));
  } else if (callerId) {
    out.push(row("Callback", callerId, verification));
  }
  const email = givenEmail(f);
  if (email) out.push({ label: "Email", value: email, tel: null });
  return out;
}

/** A callback number the caller gave that differs from the number they called from, or null. */
export function givenCallback(f: SummaryFields | null, callerId: string | null): string | null {
  return f ? (phonesIn(f.callback).find((n) => n !== callerId) ?? null) : null;
}

/** The email the caller gave, or one said as part of the callback ("alex@example.test or this number"). */
export function givenEmail(f: SummaryFields | null): string {
  return f?.emailGiven || (f ? (/[^\s@,;()<>]+@[^\s@,;()<>]+\.[A-Za-z]{2,}/.exec(f.callback)?.[0] ?? "") : "");
}

/** The rows of the facts table, which depend on who called. "" means not given. Contact details are separate (contactDetails). */
export function factRows(f: SummaryFields): Array<[string, string]> {
  return rawFactRows(f).map(([label, value]) => [label, sentenceCase(value)]);
}

/** The first letter in capitals, the rest as given: "hybrid" reads "Hybrid"; "iOS developer" is left alone. */
export function sentenceCase(value: string): string {
  const first = value.charAt(0);
  const second = value.charAt(1);
  // A word that already mixes case after its first letter (iOS, eBay) is a name: left alone.
  if (first === "" || first !== first.toLowerCase() || (second !== "" && second === second.toUpperCase() && second !== second.toLowerCase())) return value;
  return first.toUpperCase() + value.slice(1);
}

function rawFactRows(f: SummaryFields): Array<[string, string]> {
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
