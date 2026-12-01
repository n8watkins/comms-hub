import { authenticateTelnyx } from "./auth";
import { handleBlocklistRoute } from "./blocklist";
import { handleCallEvent, parseCallEvent } from "./events";
import { handleDeepHealth } from "./health";
import { handleInsight } from "./insights";
import { LINK_PATH } from "./links";
import { readLimitConfig } from "./limits";
import { parseInsightEvent } from "./summary";
import { createTelnyxClient, type TelnyxClient } from "./telnyx";

const MAX_BODY_BYTES = 256 * 1024;

export interface Deps {
  /** Builds the Telnyx API client; tests inject one backed by a fake fetch. */
  makeClient: (env: Env) => TelnyxClient;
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

async function handleEventsRoute(env: Env, deps: Deps, raw: string): Promise<Response> {
  const event = parseCallEvent(parseJson(raw));
  if (!event) return text(400, "unrecognised payload");
  try {
    const outcome = await handleCallEvent(
      {
        db: env.DB,
        client: deps.makeClient(env),
        assistantId: env.ASSISTANT_ID,
        limits: readLimitConfig(env),
        sendMail: async (email) => {
          await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject: email.subject, text: email.text });
        },
        log,
      },
      event,
    );
    log("event", { type: event.type, id: event.id, outcome });
    return text(200, outcome);
  } catch (error) {
    // 5xx makes Telnyx redeliver the event; command_id keeps the retry from repeating a command.
    log("event_error", { type: event.type, id: event.id, message: String(error) });
    return text(500, "try again");
  }
}

async function handleInsightRoute(env: Env, raw: string, origin: string): Promise<Response> {
  const body = parseJson(raw);
  if (body === undefined) return text(400, "invalid json");
  const event = parseInsightEvent(body);
  if (event === "ignore") return text(200, "ignored");
  if (event === null) return text(400, "unrecognised payload");
  try {
    const outcome = await handleInsight(env, event, origin);
    log("insight", { conversationId: event.conversationId, outcome });
    return text(200, outcome);
  } catch (error) {
    // 5xx makes Telnyx redeliver; the email claim is released so the retry can send it.
    log("insight_error", { conversationId: event.conversationId, message: String(error) });
    return text(500, "try again");
  }
}

export function createWorker(deps: Deps): { fetch: (request: Request, env: Env) => Promise<Response> } {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const { pathname, origin } = new URL(request.url);

      if (pathname === "/health") {
        return request.method === "GET" || request.method === "HEAD" ? text(200, "ok") : text(405, "method not allowed");
      }
      if (pathname === "/health/deep") return handleDeepHealth(request, env);
      if (pathname === LINK_PATH) return handleBlocklistRoute(request, env);
      if (pathname !== "/telnyx/events" && pathname !== "/telnyx/insight") return text(404, "not found");
      if (request.method !== "POST") return text(405, "method not allowed");

      const raw = await readBody(request);
      if (raw === null) return text(413, "payload too large");

      const auth = await authenticateTelnyx(request, raw, env);
      if (!auth.ok) {
        log("auth_failed", { route: pathname, reason: auth.reason });
        return text(401, "unauthorized");
      }
      return pathname === "/telnyx/events" ? handleEventsRoute(env, deps, raw) : handleInsightRoute(env, raw, origin);
    },
  };
}

export default createWorker({
  makeClient: (env) => createTelnyxClient({ apiKey: env.TELNYX_API_KEY }),
});
