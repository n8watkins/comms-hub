// The app's words for the call history, in one place so they read the same everywhere.

import type { CallDetail, CallKind, CallListItem, FlagItem } from "../api/types";
import { formatPhone } from "./format";

/**
 * How a call is drawn: its kind, with a silent call (the assistant answered and nobody spoke) told
 * apart from the calls the assistant took a message on. Each has its own icon and icon color.
 */
export type ShownKind = CallKind | "silent";

export function shownKind(call: Pick<CallListItem, "kind" | "flags">): ShownKind {
  return call.kind === "assistant" && call.flags.some((f) => f.code === "silent") ? "silent" : call.kind;
}

/** The call's flags, with the carrier's spam label added when the assistant did not flag it already. */
export function flagsOf(call: Pick<CallListItem, "flags" | "isSpam">): FlagItem[] {
  return call.isSpam && !call.flags.some((f) => f.code === "robocall" || f.code === "spam") ? [{ code: "spam", label: "Suspected spam" }, ...call.flags] : call.flags;
}

/**
 * The carrier's caller verification (STIR/SHAKEN) in words, as the Worker's emails write it
 * (summaryfields.ts carrierWords); null when the Worker does not send it.
 */
export function carrierWords(call: Pick<CallListItem, "callerAttestation" | "callerAttestationValidated">): string | null {
  if (call.callerAttestation === undefined) return null;
  const a = typeof call.callerAttestation === "string" ? call.callerAttestation.trim().toUpperCase() : "";
  if (a !== "A" && a !== "B" && a !== "C") return "No verification sent";
  if (call.callerAttestationValidated === false || a === "C") return "Not verified";
  return a === "A" ? "Number verified by carrier" : "Partly verified";
}

export function kindLabel(kind: CallKind, assistant: string): string {
  switch (kind) {
    case "assistant":
      return `${capitalize(assistant)} answered`;
    case "human":
      return "You answered";
    case "voicemail":
      return "Voicemail";
    case "missed":
      return "Missed";
    case "blocked":
      return "Blocked";
    case "outgoing":
      return "You called";
  }
}

/**
 * The kind with the caller type, "Hazel answered, recruiter". The catch-all type ("other", labeled
 * "Call") says nothing, so it is left out: "Hazel answered".
 */
export function kindWithType(call: Pick<CallListItem, "kind" | "callerType" | "callerTypeLabel"> & { flags?: FlagItem[] }, assistant: string): string {
  if (call.kind === "assistant" && call.flags?.some((f) => f.code === "silent")) return `${capitalize(assistant)} answered, nobody spoke`;
  const kind = kindLabel(call.kind, assistant);
  if (call.kind !== "assistant" || !call.callerTypeLabel || call.callerType === "other") return kind;
  return `${kind}, ${call.callerTypeLabel.toLowerCase()}`;
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Caller id names arrive in capitals ("DANA FICTIVE"); they read better as "Dana Fictive". Names a caller
 * gave in mixed case are left alone.
 */
export function tidyName(name: string): string {
  if (name !== name.toUpperCase() || !/[A-Z]/.test(name)) return name;
  return name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}

type Who = Pick<CallListItem, "name" | "organization" | "from"> & { contact?: CallListItem["contact"] };

/**
 * Who called, as the list shows it: the name in the owner's contacts first (he chose it), then the name
 * they gave or their caller id, else the number.
 */
export function callerTitle(call: Pick<CallListItem, "name" | "from"> & { contact?: CallListItem["contact"] }): string {
  if (call.contact?.name) return call.contact.name;
  return call.name ? tidyName(call.name) : formatPhone(call.from) || "Unknown caller";
}

/** The line under the name: organization (unless it is the name itself) and the number when a name is shown. */
export function callerSubtitle(call: Who): string {
  const { org, tel } = callerSubParts(call);
  return [org, tel].filter((p): p is string => p !== null).join(", ");
}

/** The two parts of that line, so a list row can keep the number whole and let only the organization shorten. */
export function callerSubParts(call: Who): { org: string | null; tel: string | null } {
  const name = call.contact?.name ?? call.name ?? "";
  const rawOrg = call.contact ? (call.contact.organization ?? call.organization) : call.organization;
  const org = rawOrg && rawOrg.toLowerCase() !== name.toLowerCase() ? rawOrg : null;
  const tel = name ? formatPhone(call.from) || null : null;
  return { org, tel };
}

/** Why the call went where it did, in plain words; "" when there is nothing to explain. */
export function whyWords(call: Pick<CallDetail, "fallbackReason" | "route" | "screening" | "endedBy" | "kind">, assistant: string): string {
  const reasons: string[] = [];
  const name = capitalize(assistant);
  if (call.fallbackReason === "daily_limit") reasons.push(`The daily spending limit was reached, so ${assistant} did not answer.`);
  else if (call.fallbackReason === "monthly_limit") reasons.push(`The monthly spending limit was reached, so ${assistant} did not answer.`);
  else if (call.fallbackReason === "open_calls_limit") reasons.push(`${name} was already on as many calls as allowed at once, so this one went to voicemail.`);
  else if (call.fallbackReason === "limit_unavailable") reasons.push(`The spending limit could not be checked, so ${assistant} did not answer.`);
  else if (call.fallbackReason) reasons.push(`${name} could not start on this call.`);
  else if (call.route === "voicemail" && call.screening === "flagged") reasons.push("Telnyx flagged the call as suspected spam.");
  if (call.kind === "blocked") reasons.push("The number is on your block list, so the call was declined without being answered.");
  if (call.endedBy === "assistant_ended_early") reasons.push(`${name} ended the call early.`);
  if (call.kind === "missed") reasons.push("The caller hung up without leaving a message.");
  if (call.kind === "outgoing") {
    const words = outgoingResultWords((call as { outgoingResult?: string | null }).outgoingResult ?? null);
    if (words) reasons.push(words);
  }
  return reasons.join(" ");
}

/** How a call the owner placed ended, in the same words as the Android app (CallFailureText); "" when it connected. */
export function outgoingResultWords(result: string | null): string {
  switch (result) {
    case "no_answer":
      return "Nobody answered.";
    case "busy":
      return "The line was busy.";
    case "declined":
      return "The call was declined.";
    case "invalid_number":
    case "refused:invalid":
      return "That number is not in service.";
    case "not_allowed":
      return "Telnyx did not allow the call: the number is outside the allowed places, or the daily spending cap was reached.";
    case "no_funds":
      return "The Telnyx balance is too low to place calls. Add funds in the Telnyx portal.";
    case "failed":
      return "The call could not be placed.";
    case "cancelled":
      return "You hung up before it was answered.";
    case "refused:emergency":
      return "Emergency numbers are not called through the business line.";
    case "refused:international":
      return "Calls outside the US and Canada are off.";
    case "refused:outside_us_ca":
      return "That number is in the Caribbean or a US territory, billed like an international call, so it was not called.";
    case "refused:premium":
      return "That is a premium or special-rate number, so it was not called.";
    case "refused:service_code":
      return "Service codes like 411 are not called through the business line.";
    case "refused:unknown_line":
      return "That line is not one of your lines, so the number was not called.";
    default:
      return "";
  }
}
