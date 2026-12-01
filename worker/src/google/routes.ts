// Routing for the Google integration: the owner's signed links, the assistant's webhooks and the cron job.
// index.ts hands requests here; the signature check of Telnyx webhooks happens there, before these run.

import { GOOGLE_PATH, isGoogleAction, verifyGoogleLink } from "../links";
import { handleBookingLink, expireHolds, proposedBox, bookingsForCall, type BookingDeps } from "./bookings";
import { createGoogleClient, type GoogleClient } from "./client";
import { readContactSettings, readGoogleSecrets, readMeetingRules } from "./config";
import { handleContactLink, contactButtons } from "./contactactions";
import { cacheIsStale, refreshContacts } from "./contacts";
import { CALLBACK_PATH, finishConsent, startConsent } from "./oauth";
import { simplePage } from "./pages";
import { findTimes, holdTime } from "./tools";
import { parseInitialization, variablesForCall } from "./variables";
import { normalizeSummary } from "../summaryfields";
import type { CallMatch } from "./../calls";
import type { Email } from "../summaryemail";

export const VARIABLES_PATH = "/telnyx/variables";
export const FIND_TIMES_PATH = "/telnyx/tools/find-times";
export const HOLD_TIME_PATH = "/telnyx/tools/hold-time";
export const GOOGLE_WEBHOOK_PATHS: readonly string[] = [VARIABLES_PATH, FIND_TIMES_PATH, HOLD_TIME_PATH];

type Log = (event: string, data?: Record<string, unknown>) => void;

export type GoogleFactory = (env: Env) => GoogleClient | null;

/** The real client: built from the three secrets, or null while Google is not connected. */
export const defaultGoogle: GoogleFactory = (env) => {
  const secrets = readGoogleSecrets(env);
  return secrets ? createGoogleClient(secrets) : null;
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function bookingDeps(env: Env, google: GoogleClient | null, log: Log): BookingDeps {
  return { db: env.DB, google, rules: readMeetingRules(env), linkSecret: env.LINK_SECRET, log };
}

/** /google/connect/... , /google/callback and the signed booking and contact links. */
export async function handleGoogleRoute(
  request: Request,
  env: Env,
  makeGoogle: GoogleFactory,
  log: Log,
  fetchForOAuth?: typeof fetch,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === CALLBACK_PATH) {
    if (request.method !== "GET") return simplePage(405, "Not allowed", "Nothing was changed.");
    return finishConsent(request, env, url.origin, fetchForOAuth);
  }
  const m = new RegExp(`^${GOOGLE_PATH}/([a-z-]+)/([A-Za-z0-9_-]{1,64})/(\\d{1,12})/([A-Za-z0-9_-]+)$`).exec(url.pathname);
  const action = m?.[1] ?? "";
  if (!m || !isGoogleAction(action)) return simplePage(404, "Not found", "This link is not valid. Nothing was changed.");
  const id = m[2] as string;
  const exp = Number(m[3]);
  const sig = m[4] as string;
  if (request.method !== "GET" && request.method !== "POST") {
    const res = simplePage(405, "Not allowed", "Nothing was changed.");
    res.headers.set("allow", "GET, POST");
    return res;
  }
  if (action === "connect") {
    return request.method === "GET" ? startConsent(env, url.origin, id, exp, sig) : simplePage(405, "Not allowed", "Open the link instead. Nothing was changed.");
  }
  const check = await verifyGoogleLink(env.LINK_SECRET, action, id, exp, sig);
  if (check !== "ok") {
    return simplePage(400, "Link not valid", check === "expired" ? "This link has expired. Use the link in a newer call email. Nothing was changed." : "This link is not valid. Nothing was changed.");
  }
  const google = makeGoogle(env);
  try {
    if (action === "confirm" || action === "decline") return await handleBookingLink(request, bookingDeps(env, google, log), action, id);
    return await handleContactLink(request, { db: env.DB, google, labelName: readContactSettings(env).labelN8Builds, log }, action, id);
  } catch (error) {
    log("google_link_error", { action, message: String(error) });
    return simplePage(500, "Something went wrong", "Nothing was confirmed. Try the link again in a minute.");
  }
}

/** POST /telnyx/variables and the two tools. The request is already authenticated. */
export async function handleGoogleWebhook(
  pathname: string,
  raw: string,
  env: Env,
  makeGoogle: GoogleFactory,
  log: Log,
  background: (work: Promise<unknown>) => void,
): Promise<Response> {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "invalid json" });
  }
  const google = makeGoogle(env);
  if (pathname === VARIABLES_PATH) {
    const init = parseInitialization(body);
    // Always a 200 with variables: a failed lookup must not delay or break the call.
    const vars = await variablesForCall(
      { db: env.DB, google, settings: readContactSettings(env), background, log },
      init?.number,
      init?.controlId ?? null,
    );
    return json(200, { dynamic_variables: vars });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { error: "invalid body" });
  const deps = { db: env.DB, google, rules: readMeetingRules(env), log };
  const answer = pathname === FIND_TIMES_PATH ? await findTimes(deps, body as Record<string, unknown>) : await holdTime(deps, body as Record<string, unknown>);
  return json(answer.status, answer.body);
}

// -- Cron -----------------------------------------------------------------------------------------------

export interface ScheduledDeps {
  makeGoogle: GoogleFactory;
  log: Log;
}

/** Every run: expire old holds. When the cache is older than the refresh age, refresh the contacts. */
export async function runScheduled(env: Env, deps: ScheduledDeps): Promise<void> {
  const google = deps.makeGoogle(env);
  const settings = readContactSettings(env);
  if (google) {
    try {
      if (await cacheIsStale(env.DB, settings.refreshMs)) {
        const outcome = await refreshContacts(env.DB, google, settings);
        deps.log("contacts_refresh", outcome);
      }
    } catch (error) {
      deps.log("contacts_refresh_error", { message: String(error) });
    }
  }
  try {
    const count = await expireHolds(
      {
        ...bookingDeps(env, google, deps.log),
        sendMail: async (email) => {
          await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text });
        },
      },
    );
    if (count > 0) deps.log("holds_expired", { count });
  } catch (error) {
    deps.log("hold_expiry_error", { message: String(error) });
  }
}

// -- Summary email additions ----------------------------------------------------------------------------

export interface SummaryExtras {
  boxHtml: string;
  boxText: string;
  buttons: Array<{ label: string; href: string; tone: "primary" | "danger" }>;
}

/**
 * What the summary email gains: the "Proposed time" box with Confirm and Decline for a pending booking
 * (or the interview flag), and the Save contact / Add email buttons. Failures here never stop the email.
 */
export async function summaryExtras(
  env: Pick<Env, "DB" | "LINK_SECRET"> & Parameters<typeof readMeetingRules>[0] & Parameters<typeof readContactSettings>[0],
  origin: string,
  match: CallMatch,
  summary: Record<string, unknown>,
): Promise<SummaryExtras> {
  const out: SummaryExtras = { boxHtml: "", boxText: "", buttons: [] };
  try {
    const call = match?.call ?? null;
    const rules = readMeetingRules(env);
    const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const bookings = await bookingsForCall(env.DB, call?.call_control_id ?? null, call?.from_number ?? null, since);
    for (const b of bookings) {
      const box = await proposedBox(b, origin, env.LINK_SECRET, rules.ownerFirstName);
      if (!box) continue;
      out.boxHtml += box.html;
      out.boxText += `${out.boxText ? "\n\n" : ""}${box.text}`;
      out.buttons.push(...box.links);
    }
    out.buttons.push(
      ...(await contactButtons(env.DB, origin, env.LINK_SECRET, call?.from_number ?? null, normalizeSummary(summary), readContactSettings(env).labelN8Builds)),
    );
  } catch {
    // The summary email matters more than the extras.
  }
  return out;
}

export type { Email };
