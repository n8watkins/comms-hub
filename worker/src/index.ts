import { authenticateSignedOnly, authenticateTelnyx } from "./auth";
import {
  applyEndReason,
  applyRecording,
  applyStatus,
  recordInboundCall,
  type Route,
} from "./calls";
import { handleInsight } from "./insights";
import { detectSpamFlag, paramNames } from "./screening";
import { parseInsightEvent } from "./summary";
import { assistantTexml, hangupTexml, texmlResponse, voicemailTexml } from "./texml";

const MAX_BODY_BYTES = 256 * 1024;

type RouteEnv = Env;

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event, ...data }));
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

async function readBody(request: Request): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) return null;
  // Read bytes and decode as UTF-8 (form bodies are not "text" to the runtime's content sniffing).
  const bytes = await request.arrayBuffer();
  return bytes.byteLength > MAX_BODY_BYTES ? null : new TextDecoder().decode(bytes);
}

function intOrNull(value: string | null): number | null {
  if (value === null || !/^\d{1,9}$/.test(value)) return null;
  return Number(value);
}

function callbackUrl(request: Request, env: RouteEnv, path: string): string {
  const url = new URL(path, request.url);
  url.search = `?k=${encodeURIComponent(env.WEBHOOK_TOKEN)}`;
  return url.toString();
}

async function handleVoice(request: Request, env: RouteEnv, params: URLSearchParams, authMethod: string): Promise<Response> {
  const screening = detectSpamFlag(params);
  const names = paramNames(params);
  let route: Route = screening.flagged ? "voicemail" : "assistant";
  // Never send a caller to nowhere: without an assistant id, take a message instead.
  if (route === "assistant" && !env.ASSISTANT_ID) {
    log("config_error", { missing: "ASSISTANT_ID" });
    route = "voicemail";
  }

  const callSid = params.get("CallSid");
  if (callSid) {
    try {
      route = await recordInboundCall(env.DB, {
        callSid,
        from: params.get("From") ?? "",
        to: params.get("To") ?? "",
        screening: screening.flagged ? "flagged" : "clear",
        route,
        authMethod,
        paramNames: names,
      });
    } catch (error) {
      // The call matters more than the history: answer it even when the database is down.
      log("db_error", { op: "recordInboundCall", message: String(error) });
    }
  }
  log("voice", { callSid, route, flagged: screening.flagged, signal: screening.signal, authMethod, paramNames: names });

  return texmlResponse(
    route === "voicemail"
      ? voicemailTexml(callbackUrl(request, env, "/telnyx/recording"))
      : assistantTexml(env.ASSISTANT_ID, callbackUrl(request, env, "/telnyx/after-assistant")),
  );
}

async function handleStatus(env: RouteEnv, params: URLSearchParams): Promise<Response> {
  const callSid = params.get("CallSid");
  if (!callSid) return text(400, "missing CallSid");
  const found = await applyStatus(env.DB, {
    callSid,
    status: params.get("CallStatus"),
    durationSecs: intOrNull(params.get("CallDuration")),
    callSessionId: params.get("CallSessionId"),
  });
  log("status", { callSid, status: params.get("CallStatus"), found });
  return text(200, "ok");
}

async function handleRecording(env: RouteEnv, params: URLSearchParams): Promise<Response> {
  const callSid = params.get("CallSid");
  if (!callSid) return text(400, "missing CallSid");
  const found = await applyRecording(env.DB, {
    callSid,
    recordingSid: params.get("RecordingSid"),
    recordingUrl: params.get("RecordingUrl"),
    recordingSecs: intOrNull(params.get("RecordingDuration")),
  });
  log("recording", { callSid, found });
  return text(200, "ok");
}

async function handleAfterAssistant(env: RouteEnv, params: URLSearchParams): Promise<Response> {
  const callSid = params.get("CallSid");
  if (callSid) await applyEndReason(env.DB, callSid, params.get("Reason"));
  log("after_assistant", { callSid, reason: params.get("Reason") });
  return texmlResponse(hangupTexml());
}

async function handleInsightRoute(request: Request, env: RouteEnv, raw: string): Promise<Response> {
  const auth = await authenticateSignedOnly(request, raw, env);
  if (!auth.ok) {
    log("auth_failed", { route: "insight", reason: auth.reason });
    return text(401, "unauthorized");
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return text(400, "invalid json");
  }
  const event = parseInsightEvent(body);
  if (event === "ignore") return text(200, "ignored");
  if (event === null) return text(400, "unrecognised payload");
  try {
    const outcome = await handleInsight(env, event);
    log("insight", { conversationId: event.conversationId, outcome });
    return text(200, outcome);
  } catch (error) {
    // 5xx makes Telnyx redeliver; the email claim is released so the retry can send it.
    log("insight_error", { conversationId: event.conversationId, message: String(error) });
    return text(500, "try again");
  }
}

export default {
  async fetch(request: Request, env: RouteEnv): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/health") {
      return request.method === "GET" || request.method === "HEAD" ? text(200, "ok") : text(405, "method not allowed");
    }

    const known = ["/telnyx/voice", "/telnyx/status", "/telnyx/recording", "/telnyx/after-assistant", "/telnyx/insight"];
    if (!known.includes(pathname)) return text(404, "not found");
    if (request.method !== "POST") return text(405, "method not allowed");

    const raw = await readBody(request);
    if (raw === null) return text(413, "payload too large");

    if (pathname === "/telnyx/insight") return handleInsightRoute(request, env, raw);

    const auth = await authenticateTelnyx(request, raw, env);
    if (!auth.ok) {
      log("auth_failed", { route: pathname, reason: auth.reason });
      return text(401, "unauthorized");
    }
    const params = new URLSearchParams(raw);
    try {
      switch (pathname) {
        case "/telnyx/voice":
          return await handleVoice(request, env, params, auth.method);
        case "/telnyx/status":
          return await handleStatus(env, params);
        case "/telnyx/recording":
          return await handleRecording(env, params);
        default:
          return await handleAfterAssistant(env, params);
      }
    } catch (error) {
      log("error", { route: pathname, message: String(error) });
      // The after-assistant route must still return TeXML so the caller is not left hanging.
      return pathname === "/telnyx/after-assistant" ? texmlResponse(hangupTexml()) : text(500, "try again");
    }
  },
} satisfies ExportedHandler<Env>;
