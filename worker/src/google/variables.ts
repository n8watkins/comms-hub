// The assistant's dynamic-variables webhook: POST /telnyx/variables.
//
// Telnyx calls it at the start of a call (event_type "assistant.initialization", the caller in
// payload.telnyx_end_user_target) and wants `{"dynamic_variables": {...}}` back within the assistant's
// timeout (default 1.5 s, at most 10 s). The request is signed like every other Telnyx webhook.
//
// Privacy rules, enforced here and tested. Caller ID can be faked, so the assistant is only given what
// it may safely say to whoever is on the line:
//  - the only values that leave are the fixed keys built in buildVariables; no other contact field
//    (above all the email address) can reach the assistant;
//  - nothing from earlier calls is returned (no summary, no topic): only whether the number called before
//    and the date of the last call;
//  - a caller ID match means "probably this person"; nothing here authorizes an action, and the variables
//    say so by name (caller_id_match_is_probable).

import { TIME_ZONE } from "../limits";
import type { GoogleClient } from "./client";
import type { ContactSettings } from "./config";
import { cacheIsStale, lookupContact, normalizePhone, refreshContacts, type CachedContact } from "./contacts";

export const UNKNOWN = "unknown";

const DATE = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short", month: "short", day: "numeric" });

export interface CallerVariables {
  [name: string]: string;
}

const flat = (value: string, max: number): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/[\u0000-\u001f\u007f{}]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export function buildVariables(contact: CachedContact | null, lastCallAt: string | null): CallerVariables {
  const ms = lastCallAt ? Date.parse(lastCallAt) : NaN;
  const history = {
    has_called_before: lastCallAt !== null ? "true" : "false",
    last_call_date: Number.isNaN(ms) ? UNKNOWN : DATE.format(new Date(ms)),
  };
  if (!contact) {
    return {
      caller_known: "false",
      first_name: UNKNOWN,
      full_name: UNKNOWN,
      organization: UNKNOWN,
      email_on_file: "false",
      is_personal: "false",
      ...history,
      caller_id_match_is_probable: "true",
    };
  }
  return {
    caller_known: "true",
    first_name: flat(contact.first_name, 60) || UNKNOWN,
    full_name: flat(contact.display_name, 100) || UNKNOWN,
    organization: flat(contact.organization, 100) || UNKNOWN,
    // Only whether one exists; the address itself is never returned.
    email_on_file: contact.email ? "true" : "false",
    is_personal: contact.is_personal === 1 ? "true" : "false",
    ...history,
    caller_id_match_is_probable: "true",
  };
}

/** When this number last called before (the call in progress is skipped), or null. Only a time, never content. */
export async function lastCallTime(db: D1Database, phone: string, excludeControlId: string | null): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT COALESCE(started_at, received_at) AS at FROM calls
       WHERE from_number = ?1 AND (?2 IS NULL OR call_control_id IS NULL OR call_control_id != ?2)
       ORDER BY received_at DESC LIMIT 1`,
    )
    .bind(phone, excludeControlId)
    .first<{ at: string }>();
  return row?.at ?? null;
}

export interface VariablesDeps {
  db: D1Database;
  google: GoogleClient | null;
  settings: ContactSettings;
  /** Runs work after the answer (waitUntil in the Worker, awaited in tests). */
  background: (work: Promise<unknown>) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

/** Looks the caller up. The cache answers first; Google is asked only when the cache is stale, and only for as long as the budget allows. */
export async function variablesForCall(deps: VariablesDeps, rawNumber: unknown, controlId: string | null): Promise<CallerVariables> {
  const phone = typeof rawNumber === "string" ? normalizePhone(rawNumber) : null;
  if (!phone) return buildVariables(null, null);
  const now = deps.now?.() ?? Date.now();
  try {
    if (deps.google && (await cacheIsStale(deps.db, deps.settings.staleMs, now))) {
      const refresh = refreshContacts(deps.db, deps.google, deps.settings, now).then((outcome) => {
        if (!outcome.ok && outcome.reason === "error") deps.log("contacts_refresh_failed", { message: outcome.message });
        return outcome;
      });
      // The refresh keeps going after the answer; the call waits only for the budget.
      deps.background(refresh);
      await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, deps.settings.lookupBudgetMs))]);
    }
    const [contact, last] = await Promise.all([lookupContact(deps.db, phone), lastCallTime(deps.db, phone, controlId)]);
    return buildVariables(contact, last);
  } catch (error) {
    deps.log("variables_lookup_failed", { message: String(error) });
    return buildVariables(null, null);
  }
}

/** What the request carries, or null when it is not an initialization event. */
export function parseInitialization(body: unknown): { number: unknown; controlId: string | null } | null {
  if (!body || typeof body !== "object") return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== "object") return null;
  const payload = (data as { payload?: unknown }).payload;
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  return { number: p.telnyx_end_user_target, controlId: typeof p.call_control_id === "string" ? p.call_control_id : null };
}
