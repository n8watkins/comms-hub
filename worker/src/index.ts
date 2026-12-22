import { authenticateTelnyx } from "./auth";
import { runBalanceCheck } from "./balance";
import { runDatabaseBackup } from "./backup";
import { handleBlocklistRoute, handleListsRoute } from "./blocklist";
import { handleAudio, handleCallPage } from "./callpage";
import { handleCallEvent, parseCallEvent, type CallEvent } from "./events";
import { decodeFarState, handleOutboundEvent, OUTBOUND_PATH } from "./outbound";
import { businessNumber } from "./api/native";
import { readCallEmails, runDailyDigest } from "./digest";
import { runWeeklySummary } from "./weekly";
import { handleDeepHealth } from "./health";
import { GOOGLE_WEBHOOK_PATHS, defaultGoogle, googleJobs, handleGoogleRoute, handleGoogleWebhook, type GoogleFactory } from "./google/routes";
import { handleInsight } from "./insights";
import { BRAND_PATH, handleBrandAsset } from "./lines";
import { AUDIO_PATH, CALL_PAGE_PATH, GOOGLE_PATH, LINK_PATH, LISTS_PATH } from "./links";
import { readLimitConfig } from "./limits";
import { readRingConfig } from "./ring";
import { runJobs, type ScheduledJob } from "./scheduled";
import { runRetention } from "./retention";
import { parseInsightEvent } from "./summary";
import { createTelnyxClient, type TelnyxClient } from "./telnyx";
import { transcriptionOn, whisper } from "./transcribe";
import { API_PREFIX, handleApi } from "./api/router";
import { serveApp } from "./api/shell";
import { notifyAfterInsight, notifyText, notifyVoicemail, type PushDeps } from "./push/notify";
import { TEXTING_PATH, textingOn } from "./texting/config";
import { handleMessagingEvent, parseMessagingEvent } from "./texting/webhook";
import type { JWTVerifyGetKey } from "jose";

const MAX_BODY_BYTES = 256 * 1024;

export interface Deps {
  /** Builds the Telnyx API client; tests inject one backed by a fake fetch. */
  makeClient: (env: Env) => TelnyxClient;
  /** Builds the Google client (null while Google is not connected); tests inject one backed by a fake fetch. */
  makeGoogle?: GoogleFactory;
  /** The fetch used to exchange the consent code; tests inject a fake. */
  oauthFetch?: typeof fetch;
  /** How long the voicemail email waits for its transcript (default TRANSCRIPT_WAIT_MS); tests shorten it. */
  transcriptWaitMs?: number;
  /** fetch for the owner API's Telnyx request (the calling token); tests inject a fake. */
  fetch?: typeof fetch;
  /** Cloudflare Access signing keys; tests inject their own, the Worker fetches the team's. */
  accessKeys?: JWTVerifyGetKey;
  /** Google's signing keys for the Android app's sign-in; tests inject their own. */
  googleKeys?: JWTVerifyGetKey;
  /** fetch for phone notifications (Google's token endpoint and FCM); tests inject a fake. */
  pushFetch?: typeof fetch;
}

/** What push/notify.ts needs, from the Worker's env. */
function pushDeps(env: Env, deps: Deps): PushDeps {
  return { db: env.DB, serviceAccount: env.FCM_SERVICE_ACCOUNT, fetch: deps.pushFetch ?? ((input, init) => fetch(input, init)), log };
}

/** Every job the cron trigger runs, each on its own (see scheduled.ts). */
export function scheduledJobs(env: Env, makeGoogle: GoogleFactory, now: () => Date = () => new Date(), fetchImpl?: typeof fetch): ScheduledJob[] {
  return [
    ...googleJobs(env, { makeGoogle, log }),
    {
      name: "daily_digest",
      run: () =>
        runDailyDigest(
          {
            db: env.DB,
            send: async (email) => {
              await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text, html: email.html });
            },
            callEmails: env.CALL_EMAILS,
            digestTime: env.DIGEST_TIME,
            linkSecret: env.LINK_SECRET,
            workerUrl: env.WORKER_URL,
            hubUrl: env.HUB_URL,
            assistantName: env.ASSISTANT_NAME,
            centsPerMinute: readLimitConfig(env).centsPerMinute,
            log,
          },
          now(),
        ),
    },
    {
      name: "weekly_summary",
      run: () =>
        runWeeklySummary(
          {
            db: env.DB,
            send: async (email) => {
              await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text, html: email.html });
            },
            weeklySummary: env.WEEKLY_SUMMARY,
            weeklyDay: env.WEEKLY_SUMMARY_DAY,
            digestTime: env.DIGEST_TIME,
            linkSecret: env.LINK_SECRET,
            workerUrl: env.WORKER_URL,
            hubUrl: env.HUB_URL,
            assistantName: env.ASSISTANT_NAME,
            centsPerMinute: readLimitConfig(env).centsPerMinute,
            log,
          },
          now(),
        ),
    },
    {
      name: "db_backup",
      run: () =>
        runDatabaseBackup(
          {
            db: env.DB,
            bucket: env.DB_BACKUPS,
            send: async (email) => {
              await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text, ...(email.html ? { html: email.html } : {}) });
            },
            backupTime: env.BACKUP_TIME,
            keepCopies: env.BACKUP_KEEP_COPIES,
            alertAfterDays: env.BACKUP_ALERT_AFTER_DAYS,
            log,
          },
          now(),
        ),
    },
    {
      name: "retention",
      run: () =>
        runRetention(
          { db: env.DB, bucket: env.RECORDINGS, client: createTelnyxClient({ apiKey: env.TELNYX_API_KEY, fetch: fetchImpl }), log },
          now(),
        ),
    },
    {
      name: "balance_check",
      run: () =>
        runBalanceCheck(
          {
            db: env.DB,
            apiKey: env.TELNYX_API_KEY,
            fetch: fetchImpl,
            send: async (email) => {
              await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text, ...(email.html ? { html: email.html } : {}) });
            },
            lowBalanceDollars: env.LOW_BALANCE_DOLLARS,
            checkTime: env.BALANCE_CHECK_TIME,
            dailyLimitCents: readLimitConfig(env).dailyCents,
            log,
          },
          now(),
        ),
    },
  ];
}

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...data }));
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

async function readBody(request: Request): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return null;
  const bytes = await request.arrayBuffer();
  return bytes.byteLength > MAX_BODY_BYTES ? null : new TextDecoder().decode(bytes);
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The part of the Workers execution context this Worker uses. */
type Background = Pick<ExecutionContext, "waitUntil">;

async function handleEventsRoute(env: Env, deps: Deps, raw: string, origin: string, ctx: Background | undefined): Promise<Response> {
  const event = parseCallEvent(parseJson(raw));
  if (!event) return text(400, "unrecognized payload");
  // A far leg of an outgoing call whose webhook_url was not honored: it belongs to the outbound handler.
  if (decodeFarState(event.payload.client_state)) return handleOutboundRoute(env, deps, event, origin);
  // Work that runs after the answer (the recording copy, the voicemail email). In a Worker it is handed
  // to waitUntil; without a context (tests) it is awaited before the function returns.
  const pending: Promise<unknown>[] = [];
  const background = (work: Promise<unknown>): void => {
    const safe = work.catch((error: unknown) => log("background_error", { type: event.type, message: String(error) }));
    if (ctx) ctx.waitUntil(safe);
    else pending.push(safe);
  };
  try {
    const outcome = await handleCallEvent(
      {
        db: env.DB,
        client: deps.makeClient(env),
        assistantId: env.ASSISTANT_ID,
        limits: readLimitConfig(env),
        sendMail: async (email) => {
          await env.EMAIL.send({
            to: email.to ?? env.EMAIL_TO,
            from: { email: env.EMAIL_FROM, name: "Comms Hub" },
            subject: email.subject,
            text: email.text,
            ...(email.html ? { html: email.html } : {}),
          });
        },
        bucket: env.RECORDINGS,
        origin,
        linkSecret: env.LINK_SECRET,
        assistantName: env.ASSISTANT_NAME,
        ownerName: env.OWNER_NAME,
        hubUrl: env.HUB_URL,
        callEmails: readCallEmails(env.CALL_EMAILS),
        ring: readRingConfig(env, log),
        // Voicemail transcripts cost money past the free allowance, so they run only when switched on.
        transcription: transcriptionOn(env.VOICEMAIL_TRANSCRIPTION) && env.AI ? { speechToText: whisper(env.AI), waitMs: deps.transcriptWaitMs } : null,
        notifyVoicemail: (callId, recordingSecs) => notifyVoicemail(pushDeps(env, deps), callId, recordingSecs),
        background,
        log,
      },
      event,
    );
    log("event", { type: event.type, id: event.id, outcome });
    await Promise.all(pending);
    return text(200, outcome);
  } catch (error) {
    // 5xx makes Telnyx redeliver the event; command_id keeps the retry from repeating a command.
    log("event_error", { type: event.type, id: event.id, message: String(error) });
    return text(500, "try again");
  }
}

/**
 * Outgoing calls (outbound.ts): the app's credential connection sends its events here, and so does every far
 * leg the Worker dials for it. Same answers as /telnyx/events: 5xx makes Telnyx redeliver.
 */
async function handleOutboundRoute(env: Env, deps: Deps, event: CallEvent, origin: string): Promise<Response> {
  try {
    const outcome = await handleOutboundEvent(
      { db: env.DB, client: deps.makeClient(env), businessNumber: businessNumber(env), origin, log },
      event,
    );
    log("outbound_event", { type: event.type, id: event.id, outcome });
    return text(200, outcome);
  } catch (error) {
    log("event_error", { route: OUTBOUND_PATH, type: event.type, id: event.id, message: String(error) });
    return text(500, "try again");
  }
}

async function handleInsightRoute(env: Env, deps: Deps, raw: string, origin: string, ctx: Background | undefined): Promise<Response> {
  const body = parseJson(raw);
  if (body === undefined) return text(400, "invalid json");
  const event = parseInsightEvent(body);
  if (event === "ignore") return text(200, "ignored");
  if (event === null) return text(400, "unrecognized payload");
  let response: Response;
  try {
    const outcome = await handleInsight(env, event, origin);
    log("insight", { conversationId: event.conversationId, outcome });
    response = text(200, outcome);
  } catch (error) {
    // 5xx makes Telnyx redeliver; the email claim is released so the retry can send it.
    log("insight_error", { conversationId: event.conversationId, message: String(error) });
    response = text(500, "try again");
  }
  // The phone is told whatever happened to the email (the insight is stored before the email is tried);
  // its own claim keeps a redelivery from notifying twice. It never throws.
  const push = notifyAfterInsight(pushDeps(env, deps), event.conversationId);
  if (ctx) ctx.waitUntil(push);
  else await push;
  return response;
}

/**
 * Texts (texting/webhook.ts), signed like every Telnyx webhook. While TEXTING is off the event is
 * acknowledged and nothing is stored. 5xx makes Telnyx redeliver; the message id keeps a text stored once.
 */
async function handleMessagingRoute(env: Env, deps: Deps, raw: string, ctx: Background | undefined): Promise<Response> {
  if (!textingOn(env)) return text(200, "texting_off");
  const event = parseMessagingEvent(parseJson(raw));
  if (!event) return text(400, "unrecognized payload");
  const pending: Promise<unknown>[] = [];
  try {
    const outcome = await handleMessagingEvent(
      {
        db: env.DB,
        businessNumber: businessNumber(env),
        notify: (textId) => notifyText(pushDeps(env, deps), textId),
        background: (work) => {
          const safe = work.catch((error: unknown) => log("background_error", { route: TEXTING_PATH, message: String(error) }));
          if (ctx) ctx.waitUntil(safe);
          else pending.push(safe);
        },
        log,
      },
      event,
    );
    log("text_event", { type: event.type, id: event.eventId, outcome });
    await Promise.all(pending);
    return text(outcome === "unrecognized" ? 400 : 200, outcome);
  } catch (error) {
    log("event_error", { route: TEXTING_PATH, type: event.type, id: event.eventId, message: String(error) });
    return text(500, "try again");
  }
}

export function createWorker(deps: Deps): {
  fetch: (request: Request, env: Env, ctx?: Background) => Promise<Response>;
  scheduled: (controller: unknown, env: Env, ctx?: Background) => Promise<void>;
} {
  const makeGoogle = deps.makeGoogle ?? defaultGoogle;
  return {
    // Cron trigger: every scheduled job runs, each on its own (see scheduled.ts).
    async scheduled(_controller: unknown, env: Env): Promise<void> {
      await runJobs(scheduledJobs(env, makeGoogle, undefined, deps.fetch), log);
    },
    async fetch(request: Request, env: Env, ctx?: Background): Promise<Response> {
      const { pathname, origin } = new URL(request.url);

      if (pathname === "/health") {
        return request.method === "GET" || request.method === "HEAD" ? text(200, "ok") : text(405, "method not allowed");
      }
      if (pathname === "/health/deep") return handleDeepHealth(request, env);
      if (pathname === LINK_PATH) return handleBlocklistRoute(request, env);
      if (pathname.startsWith(`${LISTS_PATH}/`)) return handleListsRoute(request, env);
      if (pathname.startsWith(`${BRAND_PATH}/`)) return handleBrandAsset(request, env.ASSETS);
      if (pathname.startsWith(`${CALL_PAGE_PATH}/`) || pathname.startsWith(`${AUDIO_PATH}/`)) {
        const pending: Promise<unknown>[] = [];
        const pageDeps = {
          db: env.DB,
          bucket: env.RECORDINGS,
          client: deps.makeClient(env),
          linkSecret: env.LINK_SECRET,
          assistantName: env.ASSISTANT_NAME,
        ownerName: env.OWNER_NAME,
          hubUrl: env.HUB_URL,
          centsPerMinute: readLimitConfig(env).centsPerMinute,
          background: (work: Promise<unknown>) => {
            if (ctx) ctx.waitUntil(work);
            else pending.push(work);
          },
          log,
        };
        const response = pathname.startsWith(`${CALL_PAGE_PATH}/`) ? await handleCallPage(request, pageDeps) : await handleAudio(request, pageDeps);
        await Promise.all(pending);
        return response;
      }
      if (pathname.startsWith(`${GOOGLE_PATH}/`)) return handleGoogleRoute(request, env, makeGoogle, log, deps.oauthFetch);
      // The owner API and the Hub web app (see src/api). The Worker's own routes above keep priority.
      if (pathname.startsWith(API_PREFIX) || pathname === "/api") {
        const pending: Promise<unknown>[] = [];
        const response = await handleApi(request, env, {
          makeClient: deps.makeClient,
          fetch: deps.fetch ?? ((input, init) => fetch(input, init)),
          accessKeys: deps.accessKeys,
          googleKeys: deps.googleKeys,
          background: (work) => {
            const safe = work.catch((error: unknown) => log("background_error", { route: "api", message: String(error) }));
            if (ctx) ctx.waitUntil(safe);
            else pending.push(safe);
          },
          makeGoogle,
          log,
        });
        await Promise.all(pending);
        return response;
      }
      const isGoogleWebhook = GOOGLE_WEBHOOK_PATHS.includes(pathname);
      if (pathname !== "/telnyx/events" && pathname !== "/telnyx/insight" && pathname !== OUTBOUND_PATH && pathname !== TEXTING_PATH && !isGoogleWebhook) {
        return env.ASSETS ? serveApp(request, env.ASSETS) : text(404, "not found");
      }
      if (request.method !== "POST") return text(405, "method not allowed");

      const raw = await readBody(request);
      if (raw === null) return text(413, "payload too large");

      const auth = await authenticateTelnyx(request, raw, env);
      if (!auth.ok) {
        log("auth_failed", { route: pathname, reason: auth.reason });
        return text(401, "unauthorized");
      }
      if (isGoogleWebhook) {
        const pending: Promise<unknown>[] = [];
        const response = await handleGoogleWebhook(pathname, raw, env, makeGoogle, log, (work) => {
          if (ctx) ctx.waitUntil(work);
          else pending.push(work);
        });
        await Promise.all(pending);
        return response;
      }
      if (pathname === TEXTING_PATH) return handleMessagingRoute(env, deps, raw, ctx);
      if (pathname === OUTBOUND_PATH) {
        const event = parseCallEvent(parseJson(raw));
        return event ? handleOutboundRoute(env, deps, event, origin) : text(400, "unrecognized payload");
      }
      return pathname === "/telnyx/events" ? handleEventsRoute(env, deps, raw, origin, ctx) : handleInsightRoute(env, deps, raw, origin, ctx);
    },
  };
}

export default createWorker({
  makeClient: (env) => createTelnyxClient({ apiKey: env.TELNYX_API_KEY }),
});
