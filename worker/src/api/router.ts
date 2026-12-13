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
import { decideBooking } from "../google/bookings";
import { readContactSettings, readMeetingRules } from "../google/config";
import { contactLabelFor, lineById, lineOfCall, loadLines } from "../lines";
import { parseLineParam, readLineView, type LineView } from "./lineview";
import { handleLines, ringingCalls } from "./lines";
import { runSuggestion, suggestionForCall } from "../google/contactactions";
import { lookupContact } from "../google/contacts";
import type { GoogleFactory } from "../google/routes";
import { handleAppBuilds } from "./appbuilds";
import { block, cleanNote, listBlocked, listVoicemail, normalizeNumber, sendToVoicemail, unblock, unsendToVoicemail } from "./blocks";
import type { ContactInfo } from "./history";
import { callIdFor, handleBookingChange, toApiBooking, upcomingBookings } from "./meetings";
import { handleCallingToken, handleOutgoingResult } from "./calling";
import { DEFAULT_CONTACT_LIMIT, MAX_CONTACT_LIMIT, getContact, isContactId, listContacts, parseNewContact, saveNewContact } from "./contacts";
import { cleanDeviceName, createDevice, listDevices, revokeDevice } from "./devices";
import { CALL_FILTERS, DEFAULT_PAGE, decodeCursor, getCallDetail, isCallFilter, listCalls } from "./history";
import { API_SECURITY_HEADERS, apiError, json, methodNotAllowed, readJsonObject } from "./http";
import { handleSearch } from "./search";
import { businessNumber, handleNativeSignIn, NATIVE_SIGN_IN_PATH, type NativeEnv } from "./native";
import { handleSettings } from "./settings";
import { handleCounts, handlePushToken } from "./push";
import { callingConfigured, readStatus, type StatusEnv } from "./status";
import { handlePeople, handlePersonDelete } from "./people";
import { BACKUP_WARN_SHARE, MAX_DB_BYTES } from "../backup";
import { readStorage } from "../retention";
import { handleTexts, textingOff } from "./texts";
import { textingOn, type TextingEnv } from "../texting/config";
import { searchTexts } from "../texting/search";
import type { JWTVerifyGetKey } from "jose";

export const API_PREFIX = "/api/";

export type ApiEnv = Env & AccessSettings & StatusEnv & NativeEnv & TextingEnv;

export interface ApiDeps {
  /** Builds the Telnyx client for recording recovery; tests inject a fake. */
  makeClient: (env: Env) => TelnyxClient;
  /** fetch for the calling token request; tests inject a fake. */
  fetch: typeof fetch;
  /** Access signing keys; tests inject their own, the Worker fetches the team's. */
  accessKeys?: JWTVerifyGetKey;
  /** Google's signing keys for the app's sign-in; tests inject their own, the Worker fetches Google's. */
  googleKeys?: JWTVerifyGetKey;
  /** Builds the Google client (null while Google is not connected); tests inject one backed by a fake fetch. */
  makeGoogle: GoogleFactory;
  background: (work: Promise<unknown>) => void;
  log: (event: string, data?: Record<string, unknown>) => void;
}

const notFound = (): Response => apiError(404, "not_found", "There is nothing here.");

/** The lines, read once for this request, to put `line` on every item (lineview.ts). */
export function lineViewFor(request: Request, env: ApiEnv, deps: Pick<ApiDeps, "log">): Promise<LineView> {
  return readLineView(env.DB, new URL(request.url).origin, businessNumber(env), deps.log);
}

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
    const view = await lineViewFor(request, env, deps);
    // ?line=<id> keeps only that line's calls; absent or "all" lists every line.
    const line = parseLineParam(view, url.searchParams.get("line"));
    if (!line.ok) return apiError(400, "bad_line", "The line must be the id of one of your lines, or all.");
    return json(200, await listCalls(env.DB, { filter, cursor, limit, lineId: line.lineId }, view));
  }
  // /api/calls/ringing: incoming calls ringing right now, with their line (api/lines.ts)
  if (parts.length === 1 && parts[0] === "ringing") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return json(200, { calls: await ringingCalls(env.DB, await lineViewFor(request, env, deps)) });
  }
  const id = decodeURIComponent(parts[0] ?? "");
  if (!isSessionId(id)) return notFound();
  // /api/calls/:id
  if (parts.length === 1) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const call = await getCallDetail(env.DB, id, await lineViewFor(request, env, deps));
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
  // /api/calls/:id/seen
  if (parts.length === 2 && parts[1] === "seen") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    // Only the first opening counts; a second one changes nothing.
    const result = await env.DB.prepare("UPDATE calls SET seen_at = COALESCE(seen_at, ?2) WHERE call_session_id = ?1").bind(id, new Date().toISOString()).run();
    return result.meta.changes === 1 ? noContent() : notFound();
  }
  // /api/calls/:id/contact
  if (parts.length === 2 && parts[1] === "contact") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return saveContact(env, deps, id);
  }
  return notFound();
}

const noContent = (): Response => new Response(null, { status: 204, headers: API_SECURITY_HEADERS });

/** Saves the caller of a call to Google Contacts from that call's suggestion, as "Save contact" in the email does. */
async function saveContact(env: ApiEnv, deps: ApiDeps, id: string): Promise<Response> {
  const call = await env.DB.prepare("SELECT * FROM calls WHERE call_session_id = ?1")
    .bind(id)
    .first<{ from_number: string | null; received_at: string; to_number: string | null; line_id?: string | null }>();
  if (!call) return notFound();
  const suggestion = await suggestionForCall(env.DB, call.from_number, call.received_at);
  if (!suggestion) return apiError(409, "no_suggestion", "There is nothing to save for this call. Nothing was changed.");
  // The contact gets the label of the line the call came in on (the suggestion's own line, else the call's).
  const labels = readContactSettings(env);
  const lines = await loadLines(env.DB, deps.log);
  const labelName = contactLabelFor(suggestion.line_id ? lineById(lines, suggestion.line_id) : lineOfCall(lines, call), labels);
  const outcome = await runSuggestion({ db: env.DB, google: deps.makeGoogle(env), labelName, log: deps.log }, suggestion);
  switch (outcome) {
    case "no_google":
      return apiError(503, "google_not_connected", "Google is not connected, so nothing was saved. Connect it first (Settings, Contacts and calendar).");
    case "in_progress":
      return apiError(409, "in_progress", "This contact is already being saved. Check your contacts in a minute.");
    case "failed":
      return apiError(502, "google_refused", "Google did not accept the change, so nothing was saved. Try again in a minute.");
    case "done":
    case "already": {
      const cached = call.from_number ? await lookupContact(env.DB, call.from_number) : null;
      const contact: ContactInfo = cached
        ? { name: cached.display_name, organization: cached.organization || null, personal: cached.is_personal === 1 }
        : { name: suggestion.name, organization: suggestion.organization, personal: false };
      return json(200, { contact });
    }
  }
}

/** /api/bookings?upcoming=1 and /api/bookings/:id/confirm or /decline. */
async function handleBookings(request: Request, env: ApiEnv, deps: ApiDeps, parts: string[]): Promise<Response> {
  if (parts.length === 0) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    if (new URL(request.url).searchParams.get("upcoming") !== "1") return apiError(400, "bad_query", "Ask for upcoming meetings with upcoming=1.");
    return json(200, { bookings: await upcomingBookings(env.DB, await lineViewFor(request, env, deps)) });
  }
  const id = decodeURIComponent(parts[0] ?? "");
  const action = parts[1];
  if (parts.length !== 2 || (action !== "confirm" && action !== "decline" && action !== "cancel" && action !== "reschedule") || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return notFound();
  if (request.method !== "POST") return methodNotAllowed("POST");
  const bookingDeps = { db: env.DB, google: deps.makeGoogle(env), rules: readMeetingRules(env), linkSecret: env.LINK_SECRET, log: deps.log };
  const view = await lineViewFor(request, env, deps);
  if (action === "cancel" || action === "reschedule") return handleBookingChange(request, bookingDeps, env.DB, view, action, id);
  const decision = await decideBooking(bookingDeps, action, id);
  switch (decision.outcome) {
    case "not_found":
      return apiError(404, "no_booking", "This meeting does not exist. Nothing was changed.");
    case "no_google":
      return apiError(503, "google_not_connected", "Google is not connected, so nothing was changed. Connect it first (Settings, Contacts and calendar).");
    case "cannot_confirm":
      return apiError(409, "cannot_confirm", "This hold has no email address or calendar event, so no invitation can be sent. Nothing was changed.");
    case "google_failed":
      return apiError(502, "google_refused", "Google did not accept the confirmation, so it is still a hold and no invitation was sent. Try again in a minute.");
    case "hold_not_deleted":
      return apiError(502, "hold_not_deleted", `Declined, but Google did not delete the hold. Delete the event called "HOLD: ${decision.booking.guest_name}" from your calendar yourself.`);
    case "already": {
      // Asking again for what already happened is not an error; anything else is a conflict.
      const status = decision.booking.status;
      if ((action === "confirm" && status === "confirmed") || (action === "decline" && status === "declined")) {
        return json(200, { booking: toApiBooking(decision.booking, await callIdFor(env.DB, decision.booking.call_control_id), view) });
      }
      const words: Partial<Record<string, string>> = {
        confirmed: "It was already confirmed and the invitation was sent. Nothing was changed.",
        declined: "It was already declined. Nothing was changed.",
        cancelled: "It was cancelled. Nothing was changed.",
        expired: "It was not decided in time, so the hold was removed. Nothing was changed.",
        confirming: "This is being confirmed right now. Check your calendar in a minute.",
      };
      return apiError(409, "already_decided", words[status] ?? "Nothing was changed.");
    }
    case "done":
      return json(200, { booking: toApiBooking(decision.booking, await callIdFor(env.DB, decision.booking.call_control_id), view) });
  }
}

/** /api/voicemail-list: numbers sent straight to voicemail. Adding one takes it off the block list. */
async function handleVoicemailList(request: Request, env: ApiEnv, parts: string[]): Promise<Response> {
  if (parts.length === 0) {
    if (request.method === "GET") return json(200, { numbers: await listVoicemail(env.DB) });
    if (request.method !== "POST") return methodNotAllowed("GET, POST");
    const body = await readJsonObject(request);
    if (!body) return apiError(400, "bad_body", "Send a JSON object with the number to send to voicemail.");
    const number = normalizeNumber(body.number);
    if (!number) return apiError(400, "bad_number", "Enter the number in international form, such as +1 555 555 0100.");
    const { created } = await sendToVoicemail(env.DB, number, cleanNote(body.note));
    const entry = (await listVoicemail(env.DB)).find((b) => b.number === number) ?? null;
    return json(created ? 201 : 200, { number: entry, created });
  }
  if (parts.length === 1) {
    if (request.method !== "DELETE") return methodNotAllowed("DELETE");
    const number = normalizeNumber(decodeURIComponent(parts[0] ?? ""));
    if (!number) return apiError(400, "bad_number", "That is not a phone number in international form.");
    // Taking a number off a list it is not on leaves the same result, so it is not an error here.
    await unsendToVoicemail(env.DB, number);
    return noContent();
  }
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

/** POST /api/contacts: saves {name, number, company?} to Google Contacts, once per number. */
async function createOwnerContact(request: Request, env: ApiEnv, deps: ApiDeps): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) return apiError(400, "bad_body", "Send a JSON object with the name and number.");
  const parsed = parseNewContact(body);
  if (!parsed.ok) return apiError(400, parsed.code, parsed.message);
  // An optional `line` (a line id) labels the contact with that line; without it, the default line's label.
  if (body.line !== undefined && (typeof body.line !== "string" || !/^[a-z0-9-]{1,32}$/.test(body.line))) return apiError(400, "bad_line", "line must be a line id.");
  const lines = await loadLines(env.DB, deps.log);
  if (typeof body.line === "string" && !lines.some((l) => l.id === body.line)) return apiError(400, "unknown_line", "There is no line with that id. Nothing was saved.");
  const labelName = contactLabelFor(lineById(lines, typeof body.line === "string" ? body.line : null), readContactSettings(env));
  const result = await saveNewContact({ db: env.DB, google: deps.makeGoogle(env), labelName, log: deps.log }, parsed.value);
  if (result.ok) return json(result.created ? 201 : 200, { contact: result.contact, created: result.created });
  switch (result.reason) {
    case "no_google":
      return apiError(503, "google_not_connected", "Google is not connected, so nothing was saved. Connect it first (Settings, Contacts and calendar).");
    case "needs_write_permission":
      return apiError(403, "needs_contacts_write", "Google has not allowed this app to change contacts. Needs contacts write permission: nothing was saved.");
    case "failed":
      return apiError(502, "google_refused", "Google did not accept the change, so nothing was saved. Try again in a minute.");
  }
}

/** /api/contacts?q=&limit= and /api/contacts/:id: the owner's Google contacts; POST /api/contacts saves a new one. */
async function handleContacts(request: Request, env: ApiEnv, deps: ApiDeps, parts: string[]): Promise<Response> {
  if (request.method === "POST" && parts.length === 0) return createOwnerContact(request, env, deps);
  if (request.method !== "GET") return methodNotAllowed(parts.length === 0 ? "GET, POST" : "GET");
  if (parts.length === 0) {
    const url = new URL(request.url);
    const limitText = url.searchParams.get("limit");
    const limit = limitText === null ? DEFAULT_CONTACT_LIMIT : Number(limitText);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CONTACT_LIMIT) {
      return apiError(400, "bad_limit", `The limit must be a whole number from 1 to ${MAX_CONTACT_LIMIT}.`);
    }
    return json(200, await listContacts(env.DB, { query: url.searchParams.get("q") ?? "", limit }));
  }
  const id = decodeURIComponent(parts[0] ?? "");
  if (parts.length !== 1 || !isContactId(id)) return notFound();
  const contact = await getContact(env.DB, id);
  return contact ? json(200, { contact }) : notFound();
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
      case "lines":
        return await handleLines(request, env, await lineViewFor(request, env, deps), deps.log, rest);
      case "search":
        return rest.length > 0 ? notFound() : await handleSearch(request, env.DB, () => lineViewFor(request, env, deps), textingOn(env) ? searchTexts : undefined);
      case "texts":
        return textingOn(env) ? await handleTexts(request, env, { fetch: deps.fetch, log: deps.log }, rest) : textingOff();
      case "people":
        if (rest.length === 2 && rest[1] === "delete") {
          return await handlePersonDelete(request, { db: env.DB, bucket: env.RECORDINGS, log: deps.log }, rest[0] ?? "", textingOn(env));
        }
        return await handlePeople(request, env.DB, rest, textingOn(env), () => lineViewFor(request, env, deps));
      case "storage":
        if (rest.length > 0) return notFound();
        if (request.method !== "GET") return methodNotAllowed("GET");
        return json(200, { storage: await readStorage(env.DB, MAX_DB_BYTES, BACKUP_WARN_SHARE) });
      case "blocked":
        return await handleBlocked(request, env, rest);
      case "voicemail-list":
        return await handleVoicemailList(request, env, rest);
      case "contacts":
        return await handleContacts(request, env, deps, rest);
      case "bookings":
        return await handleBookings(request, env, deps, rest);
      case "settings":
        return await handleSettings(request, env, deps.log, rest);
      case "devices":
        return await handleDevices(request, env, caller, rest);
      case "app":
        return await handleAppBuilds(request, env, rest);
      case "push":
        return await handlePushToken(request, env.DB, caller, rest);
      case "counts":
        return await handleCounts(request, env.DB, rest, textingOn(env));
      case "calling":
        if (rest.length === 1 && rest[0] === "outgoing") {
          return request.method === "GET" ? await handleOutgoingResult(url, env.DB) : methodNotAllowed("GET");
        }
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
