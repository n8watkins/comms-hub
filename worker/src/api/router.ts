// The owner API: one JSON API under /api for every client (the Hub web app and the Android app), so they
// always show the same calls, voicemails and block list. The history lives on the server, never in a
// client. Routes and shapes are listed in worker/README.md ("Owner API").
//
// Every request is authenticated first (auth.ts) and nothing is read before that succeeds.

import { readAccessConfig, type AccessSettings } from "../access";
import { parseRange } from "../callpage";
import { assistantName } from "../assistant";
import { isSessionId } from "../links";
import { copyRecording, getRecording, needsRetry } from "../recordings";
import type { TelnyxClient } from "../telnyx";
import { authenticate, type Caller } from "./auth";
import { block, cleanNote, listBlocked, normalizeNumber, unblock } from "./blocks";
import { handleCallingToken } from "./calling";
import { cleanDeviceName, createDevice, listDevices, revokeDevice } from "./devices";
import { CALL_FILTERS, DEFAULT_PAGE, decodeCursor, getCallDetail, isCallFilter, listCalls } from "./history";
import { API_SECURITY_HEADERS, apiError, json, methodNotAllowed, readJsonObject } from "./http";
import { businessNumber, handleNativeSignIn, NATIVE_SIGN_IN_PATH, type NativeEnv } from "./native";
import { callingConfigured, readStatus, type StatusEnv } from "./status";
import type { JWTVerifyGetKey } from "jose";

export const API_PREFIX = "/api/";

export type ApiEnv = Env & AccessSettings & StatusEnv & NativeEnv;

export interface ApiDeps {
  /** Builds the Telnyx client for recording recovery; tests inject a fake. */
  makeClient: (env: Env) => TelnyxClient;
  /** fetch for the calling token request; tests inject a fake. */
  fetch: typeof fetch;
  /** Access signing keys; tests inject their own, the Worker fetches the team's. */
  accessKeys?: JWTVerifyGetKey;
  /** Google's signing keys for the app's sign-in; tests inject their own, the Worker fetches Google's. */
  googleKeys?: JWTVerifyGetKey;
  background: (work: Promise<unknown>) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
}

const notFound = (): Response => apiError(404, "not_found", "There is nothing here.");

function sessionBody(env: ApiEnv, caller: Caller): unknown {
  return {
    signedInAs: caller.kind === "access" ? { kind: "access", email: caller.email } : { kind: "device", id: caller.device.id, name: caller.device.name },
    assistantName: assistantName(env.ASSISTANT_NAME),
    calling: { configured: callingConfigured(env) },
    // The number the app shows on outgoing calls (BUSINESS_NUMBER), or null when it is not set.
    businessNumber: businessNumber(env),
  };
}

async function handleCalls(request: Request, env: ApiEnv, deps: ApiDeps, parts: string[]): Promise<Response> {
  const url = new URL(request.url);
  // /api/calls
  if (parts.length === 0) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const filter = url.searchParams.get("filter") ?? "all";
    if (!isCallFilter(filter)) return apiError(400, "bad_filter", `The filter must be one of: ${CALL_FILTERS.join(", ")}.`);
    const rawCursor = url.searchParams.get("cursor");
    const cursor = decodeCursor(rawCursor);
    if (rawCursor !== null && !cursor) return apiError(400, "bad_cursor", "The cursor is not valid.");
    const limitText = url.searchParams.get("limit");
    const limit = limitText === null ? DEFAULT_PAGE : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1) return apiError(400, "bad_limit", "The limit must be a whole number from 1 to 100.");
    return json(200, await listCalls(env.DB, { filter, cursor, limit }));
  }
  const id = decodeURIComponent(parts[0] ?? "");
  if (!isSessionId(id)) return notFound();
  // /api/calls/:id
  if (parts.length === 1) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const call = await getCallDetail(env.DB, id);
    if (!call) return notFound();
    // A recording copy that failed earlier is tried again in the background, as the call page does.
    const recording = call.audio === "saving" ? await getRecording(env.DB, id).catch(() => null) : null;
    if (needsRetry(recording)) {
      deps.background(copyRecording({ db: env.DB, bucket: env.RECORDINGS, client: deps.makeClient(env), log: deps.log }, id, [], recording?.recording_id ?? null));
    }
    return json(200, { call });
  }
  // /api/calls/:id/audio
  if (parts.length === 2 && parts[1] === "audio") return serveAudio(request, env, id);
  return notFound();
}

async function serveAudio(request: Request, env: ApiEnv, id: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
  const recording = await getRecording(env.DB, id);
  if (!recording?.stored_at || !recording.r2_key) return apiError(404, "no_audio", "There is no recording for this call.");
  const head = await env.RECORDINGS.head(recording.r2_key);
  if (!head) return apiError(404, "no_audio", "There is no recording for this call.");
  const headers = new Headers({
    ...API_SECURITY_HEADERS,
    "content-type": recording.content_type ?? head.httpMetadata?.contentType ?? "audio/mpeg",
    "accept-ranges": "bytes",
    etag: head.httpEtag,
    // The browser may keep the audio for this tab only; the Worker never lets a shared cache keep it.
    "cache-control": "private, no-store",
  });
  const range = parseRange(request.headers.get("range"), head.size);
  if (range === "bad") {
    headers.set("content-range", `bytes */${head.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (range === "none") {
    headers.set("content-length", String(head.size));
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    const object = await env.RECORDINGS.get(recording.r2_key);
    return object ? new Response(object.body, { status: 200, headers }) : apiError(404, "no_audio", "There is no recording for this call.");
  }
  headers.set("content-length", String(range.length));
  headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
  if (request.method === "HEAD") return new Response(null, { status: 206, headers });
  const object = await env.RECORDINGS.get(recording.r2_key, { range });
  return object ? new Response(object.body, { status: 206, headers }) : apiError(404, "no_audio", "There is no recording for this call.");
}

async function handleBlocked(request: Request, env: ApiEnv, parts: string[]): Promise<Response> {
  if (parts.length === 0) {
    if (request.method === "GET") return json(200, { blocked: await listBlocked(env.DB) });
    if (request.method !== "POST") return methodNotAllowed("GET, POST");
    const body = await readJsonObject(request);
    if (!body) return apiError(400, "bad_body", "Send a JSON object with the number to block.");
    const number = normalizeNumber(body.number);
    if (!number) return apiError(400, "bad_number", "Enter the number in international form, such as +1 555 555 0100.");
    const { created } = await block(env.DB, number, cleanNote(body.note));
    const entry = (await listBlocked(env.DB)).find((b) => b.number === number) ?? null;
    return json(created ? 201 : 200, { blocked: entry, created });
  }
  if (parts.length === 1) {
    if (request.method !== "DELETE") return methodNotAllowed("DELETE");
    const number = normalizeNumber(decodeURIComponent(parts[0] ?? ""));
    if (!number) return apiError(400, "bad_number", "That is not a phone number in international form.");
    return (await unblock(env.DB, number)) ? new Response(null, { status: 204, headers: API_SECURITY_HEADERS }) : notFound();
  }
  return notFound();
}

async function handleDevices(request: Request, env: ApiEnv, caller: Caller, parts: string[]): Promise<Response> {
  if (parts.length === 0) {
    if (request.method === "GET") {
      const devices = await listDevices(env.DB);
      const current = caller.kind === "device" ? caller.device.id : null;
      return json(200, { devices: devices.map((d) => ({ ...d, current: d.id === current })) });
    }
    if (request.method !== "POST") return methodNotAllowed("GET, POST");
    // A device token can never mint another one: only a signed-in browser session can.
    if (caller.kind !== "access") return apiError(403, "web_session_required", "Create device tokens from the Hub in a browser.");
    const body = await readJsonObject(request);
    const name = cleanDeviceName(body?.name);
    if (name === "") return apiError(400, "bad_name", "Give the device a name, such as Pixel 9.");
    const result = await createDevice(env.DB, name);
    if (!result.ok) return apiError(409, "too_many_devices", "There are already 20 device tokens. Revoke one first.");
    return json(201, { device: { ...result.device, current: false }, token: result.token });
  }
  if (parts.length === 1) {
    if (request.method !== "DELETE") return methodNotAllowed("DELETE");
    const id = decodeURIComponent(parts[0] ?? "");
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) return notFound();
    // A device may revoke itself (signing out of the app); only the browser session may revoke others.
    if (caller.kind === "device" && caller.device.id !== id) return apiError(403, "web_session_required", "Revoke other devices from the Hub in a browser.");
    return (await revokeDevice(env.DB, id)) ? new Response(null, { status: 204, headers: API_SECURITY_HEADERS }) : notFound();
  }
  return notFound();
}

export async function handleApi(request: Request, env: ApiEnv, deps: ApiDeps): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname.slice(API_PREFIX.length).split("/").filter((p) => p !== "");

  // The app's sign-in is the one route before authentication: it is how the app gets a session.
  if (url.pathname === NATIVE_SIGN_IN_PATH) {
    try {
      return await handleNativeSignIn(request, env, { googleKeys: deps.googleKeys, log: deps.log });
    } catch (error) {
      deps.log("api_error", { path: url.pathname, method: request.method, message: String(error) });
      return apiError(500, "server_error", "Something went wrong on the server. Try again in a minute.");
    }
  }

  const auth = await authenticate(request, { db: env.DB, access: readAccessConfig(env, deps.accessKeys), log: deps.log });
  if (!auth.ok) return auth.response;
  const caller = auth.caller;

  try {
    const [head, ...rest] = parts;
    switch (head) {
      case "session":
        if (rest.length > 0) return notFound();
        return request.method === "GET" ? json(200, sessionBody(env, caller)) : methodNotAllowed("GET");
      case "status":
        if (rest.length > 0) return notFound();
        return request.method === "GET" ? json(200, { status: await readStatus(env) }) : methodNotAllowed("GET");
      case "calls":
        return await handleCalls(request, env, deps, rest);
      case "blocked":
        return await handleBlocked(request, env, rest);
      case "devices":
        return await handleDevices(request, env, caller, rest);
      case "calling":
        if (rest.length !== 1 || rest[0] !== "token") return notFound();
        if (request.method !== "POST") return methodNotAllowed("POST");
        return await handleCallingToken(env, { fetch: deps.fetch, log: deps.log });
      default:
        return notFound();
    }
  } catch (error) {
    deps.log("api_error", { path: url.pathname, method: request.method, message: String(error) });
    return apiError(500, "server_error", "Something went wrong on the server. Try again in a minute.");
  }
}
