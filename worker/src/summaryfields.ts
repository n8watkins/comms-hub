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

const NOT_GIVEN = new Set(["", "not given", "n/a", "na", "none", "unknown", "not specified", "not provided", "not mentioned", "unspecified"]);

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
  };
}

function reachThem(f: SummaryFields): string {
  const parts = [formatPhone(f.callback)];
  if (f.emailGiven && !f.callback.toLowerCase().includes(f.emailGiven.toLowerCase())) parts.push(f.emailGiven);
  return parts.filter((p) => p !== "").join(" or ");
}

/** The rows of the facts table, which depend on who called. "" means not given. */
export function factRows(f: SummaryFields): Array<[string, string]> {
  if (f.callerType === "recruiter") {
    return [
      ["Role", f.role],
      ["Hiring company", f.hiringCompany],
      ["Where", f.workArrangement],
      ["Type", f.employmentType],
      ["Pay", f.payMentioned],
      ["Good times", f.goodTimes],
      ["Reach them", reachThem(f)],
    ];
  }
  return [
    ["Wants", f.wants],
    ["Good times", f.goodTimes],
    ["Reach them", reachThem(f)],
  ];
}
