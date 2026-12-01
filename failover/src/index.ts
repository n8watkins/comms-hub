import { authenticateTelnyx } from "./auth";
import { handleFailoverEvent, parseCallEvent } from "./failover";
import { runMonitor } from "./monitor";
import { createTelnyxClient, type TelnyxClient } from "./telnyx";

const MAX_BODY_BYTES = 256 * 1024;

export interface Deps {
  /** Builds the Telnyx API client; tests inject one backed by a fake fetch. */
  makeClient: (env: Env) => TelnyxClient;
  /** The fetch used for the health checks; tests inject a fake. */
  fetch: typeof fetch;
  /** Pause between two attempts to speak; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
}

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...data }));
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function createWorker(deps: Deps) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (pathname === "/health") {
        return request.method === "GET" || request.method === "HEAD" ? text(200, "ok") : text(405, "method not allowed");
      }
      if (pathname !== "/telnyx/events") return text(404, "not found");
      if (request.method !== "POST") return text(405, "method not allowed");

      const length = Number(request.headers.get("content-length") ?? "0");
      if (length > MAX_BODY_BYTES) return text(413, "payload too large");
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_BODY_BYTES) return text(413, "payload too large");
      const raw = new TextDecoder().decode(bytes);

      const auth = await authenticateTelnyx(request, raw, env);
      if (!auth.ok) {
        log("auth_failed", { reason: auth.reason });
        return text(401, "unauthorized");
      }
      const event = parseCallEvent(parseJson(raw));
      if (!event) return text(400, "unrecognised payload");
      try {
        const outcome = await handleFailoverEvent(
          { client: deps.makeClient(env), assistantId: env.ASSISTANT_ID, log, sleep: deps.sleep },
          event,
        );
        log("event", { type: event.type, id: event.id, outcome });
        return text(200, outcome);
      } catch (error) {
        // 5xx asks Telnyx to deliver again; command_id keeps a repeat from doing the work twice.
        log("event_error", { type: event.type, id: event.id, message: String(error) });
        return text(500, "try again");
      }
    },

    async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
      try {
        const outcome = await runMonitor(env, { fetch: deps.fetch, now: () => new Date(), log });
        log("monitor_run", { outcome });
      } catch (error) {
        // Most likely the email could not be sent; the state is unchanged, so the next run tries again.
        log("monitor_error", { message: String(error) });
      }
    },
  };
}

export default createWorker({
  makeClient: (env) => createTelnyxClient({ apiKey: env.TELNYX_API_KEY }),
  fetch: (input, init) => fetch(input, init),
});
