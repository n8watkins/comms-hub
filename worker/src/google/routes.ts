// Routing for the Google integration: the owner's signed links, the assistant's webhooks and the cron job.
// index.ts hands requests here; the signature check of Telnyx webhooks happens there, before these run.

import { contactLabelFor, defaultLine, labelResolver, lineOfCall, loadLines, storedLineId } from "../lines";
import { meetingRulesForLine } from "../linesettings";
import { GOOGLE_PATH, isGoogleAction, verifyGoogleLink } from "../links";
import type { ScheduledJob } from "../scheduled";
import type { SummaryExtras } from "../summaryemail";
import { handleBookingLink, expireHolds, proposedPanel, bookingsForCall, type BookingDeps } from "./bookings";
import { createGoogleClient, type GoogleClient } from "./client";
import { readContactSettings, readGoogleSecrets, readMeetingRules } from "./config";
import { handleContactLink, contactActions } from "./contactactions";
import { cacheIsStale, refreshContacts } from "./contacts";
import { CALLBACK_PATH, finishConsent, startConsent } from "./oauth";
import { simplePage } from "./pages";
import { findTimes, holdTime } from "./tools";
import { parseInitialization, variablesForCall } from "./variables";
import { normalizeSummary } from "../summaryfields";
import type { CallMatch } from "./../calls";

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
  // Every page names a line: its booking's or suggestion's own, or the default line when there is none.
  const lines = await loadLines(env.DB, log);
  const line = defaultLine(lines);
  if (url.pathname === CALLBACK_PATH) {
    if (request.method !== "GET") return simplePage(line, 405, "Not allowed", "Nothing was changed.");
    return finishConsent(request, env, line, url.origin, fetchForOAuth);
  }
  const m = new RegExp(`^${GOOGLE_PATH}/([a-z-]+)/([A-Za-z0-9_-]{1,64})/(\\d{1,12})/([A-Za-z0-9_-]+)$`).exec(url.pathname);
  const action = m?.[1] ?? "";
  if (!m || !isGoogleAction(action)) return simplePage(line, 404, "Not found", "This link is not valid. Nothing was changed.");
  const id = m[2] as string;
  const exp = Number(m[3]);
  const sig = m[4] as string;
  if (request.method !== "GET" && request.method !== "POST") {
    const res = simplePage(line, 405, "Not allowed", "Nothing was changed.");
    res.headers.set("allow", "GET, POST");
    return res;
  }
  if (action === "connect") {
    return request.method === "GET" ? startConsent(env, line, url.origin, id, exp, sig) : simplePage(line, 405, "Not allowed", "Open the link instead. Nothing was changed.");
  }
  const check = await verifyGoogleLink(env.LINK_SECRET, action, id, exp, sig);
  if (check !== "ok") {
    return simplePage(line, 400, "Link not valid", check === "expired" ? "This link has expired. Use the link in a newer call email. Nothing was changed." : "This link is not valid. Nothing was changed.");
  }
  const google = makeGoogle(env);
  try {
    if (action === "confirm" || action === "decline") return await handleBookingLink(request, bookingDeps(env, google, log), lines, action, id);
    const labels = readContactSettings(env);
    const labelFor = labelResolver(lines, labels);
    return await handleContactLink(request, { db: env.DB, google, labelName: labels.labelDefault || "Comms Hub", labelFor, log }, lines, action, id);
  } catch (error) {
    log("google_link_error", { action, message: String(error) });
    return simplePage(line, 500, "Something went wrong", "Nothing was confirmed. Try the link again in a minute.");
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
  const shared = readMeetingRules(env);
  const deps = { db: env.DB, google, rules: shared, rulesForLine: (lineId: string | null) => meetingRulesForLine(env.DB, shared, lineId, log), log };
  const answer = pathname === FIND_TIMES_PATH ? await findTimes(deps, body as Record<string, unknown>) : await holdTime(deps, body as Record<string, unknown>);
  return json(answer.status, answer.body);
}

// -- Cron -----------------------------------------------------------------------------------------------

export interface ScheduledDeps {
  makeGoogle: GoogleFactory;
  log: Log;
}

/**
 * The Google jobs for the cron trigger (run by scheduled.ts, each on its own): refresh the contacts when
 * the cache is older than the refresh age, and expire holds nobody decided on in time.
 */
export function googleJobs(env: Env, deps: ScheduledDeps): ScheduledJob[] {
  return [
    {
      name: "contacts_refresh",
      run: async () => {
        const google = deps.makeGoogle(env);
        if (!google) return;
        const settings = readContactSettings(env);
        if (!(await cacheIsStale(env.DB, settings.refreshMs))) return;
        deps.log("contacts_refresh", await refreshContacts(env.DB, google, settings));
      },
    },
    {
      name: "hold_expiry",
      run: async () => {
        // Holds expire in D1 even while Google is not connected; their events are then left for the owner.
        const count = await expireHolds({
          ...bookingDeps(env, deps.makeGoogle(env), deps.log),
          workerUrl: env.WORKER_URL,
          hubUrl: env.HUB_URL,
          sendMail: async (email) => {
            await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text, html: email.html });
          },
        });
        if (count > 0) deps.log("holds_expired", { count });
      },
    },
  ];
}

// -- Summary email additions ----------------------------------------------------------------------------

/**
 * What the summary email gains: the "Proposed time" panel with Confirm and Decline for a pending booking
 * (or the interview request), and the quiet Save contact / Add this email actions. Failures here never
 * stop the email: whatever could not be built is left out.
 */
export async function summaryExtras(
  env: Pick<Env, "DB" | "LINK_SECRET"> & Parameters<typeof readContactSettings>[0],
  origin: string,
  match: CallMatch,
  summary: Record<string, unknown>,
): Promise<SummaryExtras> {
  const out: SummaryExtras = { panels: [], quiet: [] };
  // Only an assistant call can have a proposed time or a caller who gave details.
  const call = match?.call ?? null;
  if (call && call.route !== null && call.route !== "assistant") return out;
  try {
    const since = new Date(Date.now() - 3 * 3_600_000).toISOString();
    const bookings = await bookingsForCall(env.DB, call?.call_control_id ?? null, call?.from_number ?? null, since);
    for (const b of bookings) {
      const panel = await proposedPanel(b, origin, env.LINK_SECRET);
      if (panel) out.panels.push(panel);
    }
  } catch {
    // The summary email matters more than the extras.
  }
  try {
    // The contact is labeled with the line the call came in on, and keeps the call's own line id when that line
    // cannot be read just now.
    const line = lineOfCall(await loadLines(env.DB), call);
    const label = contactLabelFor(line, readContactSettings(env));
    const lineId = call?.line_id ?? storedLineId(line);
    out.quiet.push(...(await contactActions(env.DB, origin, env.LINK_SECRET, call?.from_number ?? null, normalizeSummary(summary), label, lineId)));
  } catch {
    // As above.
  }
  return out;
}
