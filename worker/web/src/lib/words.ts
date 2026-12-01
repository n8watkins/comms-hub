// The app's words for the call history, in one place so they read the same everywhere.

import type { CallDetail, CallKind, CallListItem } from "../api/types";
import { formatPhone } from "./format";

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
  }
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

/** Who called, as the list shows it: the name they gave or their caller id, else the number. */
export function callerTitle(call: Pick<CallListItem, "name" | "from">): string {
  return call.name ? tidyName(call.name) : formatPhone(call.from) || "Unknown caller";
}

/** The line under the name: organization (unless it is the name itself) and the number when a name is shown. */
export function callerSubtitle(call: Pick<CallListItem, "name" | "organization" | "from">): string {
  const org = call.organization && call.organization.toLowerCase() !== (call.name ?? "").toLowerCase() ? call.organization : null;
  const parts = [org, call.name ? formatPhone(call.from) : null].filter((p): p is string => typeof p === "string" && p !== "");
  return parts.join(", ");
}

/** Why the call went where it did, in plain words; "" when there is nothing to explain. */
export function whyWords(call: Pick<CallDetail, "fallbackReason" | "route" | "screening" | "endedBy" | "kind">, assistant: string): string {
  const reasons: string[] = [];
  const name = capitalize(assistant);
  if (call.fallbackReason === "daily_limit") reasons.push(`The daily spending limit was reached, so ${assistant} did not answer.`);
  else if (call.fallbackReason === "monthly_limit") reasons.push(`The monthly spending limit was reached, so ${assistant} did not answer.`);
  else if (call.fallbackReason) reasons.push(`${name} could not start on this call.`);
  else if (call.route === "voicemail" && call.screening === "flagged") reasons.push("Telnyx flagged the call as suspected spam.");
  if (call.kind === "blocked") reasons.push("The number is on your block list, so the call was declined without being answered.");
  if (call.endedBy === "assistant_ended_early") reasons.push(`${name} ended the call early.`);
  if (call.kind === "missed") reasons.push("The caller hung up without leaving a message.");
  return reasons.join(" ");
}
