// A fake Google: OAuth token endpoint, People API, free/busy and Calendar events. Nothing here talks to
// the network, and every value is obviously fake.

import { createGoogleClient, type GoogleClient } from "../src/google/client";

export interface FakeEvent {
  id: string;
  /** The calendar the event was made on; unset for an event a test seeds by hand. */
  calendar?: string;
  body: Record<string, unknown>;
  query: URLSearchParams;
}

export interface FakePerson {
  resourceName: string;
  names?: Array<{ displayName?: string; givenName?: string }>;
  phoneNumbers?: Array<{ value?: string; canonicalForm?: string }>;
  emailAddresses?: Array<{ value: string; metadata?: { primary?: boolean } }>;
  organizations?: Array<{ name: string }>;
  memberships?: Array<{ contactGroupMembership: { contactGroupResourceName: string } }>;
  metadata?: { sources: Array<{ type: string; id: string; etag: string }> };
}

export class FakeGoogle {
  /** Every request as "METHOD path", in order. */
  readonly requests: string[] = [];
  tokenRequests = 0;
  refreshFails: number | null = null;
  groups = [
    { resourceName: "contactGroups/personal", name: "Personal", groupType: "USER_CONTACT_GROUP" },
    { resourceName: "contactGroups/n8", name: "N8 Builds", groupType: "USER_CONTACT_GROUP" },
    { resourceName: "contactGroups/myContacts", name: "myContacts", groupType: "SYSTEM_CONTACT_GROUP" },
  ];
  people: FakePerson[] = [];
  /** People per page, to exercise paging. */
  pageSize = 1000;
  busy: Array<{ start: string; end: string }> = [];
  freeBusyFails = false;
  /** Busy ranges of one calendar, by id; a calendar not listed here answers with `busy`. */
  busyByCalendar: Record<string, Array<{ start: string; end: string }>> = {};
  /** Calendars that answer free/busy with an error (not found, no access). */
  readonly freeBusyErrors = new Set<string>();
  /** The calendar ids asked in each free/busy request, in order. */
  readonly freeBusyRequests: string[][] = [];
  /** The calendar of every event request (decoded from the path), as "METHOD calendar". */
  readonly eventCalendars: string[] = [];
  /** Delay (ms) before the connections list answers. */
  connectionsDelayMs = 0;
  readonly events = new Map<string, FakeEvent>();
  readonly deleted: string[] = [];
  readonly patched: FakeEvent[] = [];
  readonly createdContacts: Array<Record<string, unknown>> = [];
  readonly patchedContacts: Array<{ path: string; body: Record<string, unknown> }> = [];
  patchEventFails = false;
  /** The token has only the read-only contacts scope: creating a contact is refused with 403. */
  contactsWriteForbidden = false;
  deleteEventFails = false;
  /** The query of every event delete, in order. */
  readonly deleteQueries: URLSearchParams[] = [];
  eventInsertFails = false;
  private nextEvent = 1;
  /** The last body sent to the token endpoint for an authorization code. */
  lastCodeBody: URLSearchParams | null = null;
  codeResponse: Record<string, unknown> = {
    access_token: "at-code",
    refresh_token: "rt-fake-refresh-token",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/contacts https://www.googleapis.com/auth/calendar.freebusy https://www.googleapis.com/auth/calendar.events.owned",
  };

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    this.requests.push(`${method} ${url.pathname}`);
    const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : "";
    const ok = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

    if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        this.lastCodeBody = form;
        return form.get("code") === "good-code" ? ok(this.codeResponse) : ok({ error: "invalid_grant", error_description: "Bad code" }, 400);
      }
      this.tokenRequests += 1;
      if (this.refreshFails) return ok({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, this.refreshFails);
      return ok({ access_token: `at-${this.tokenRequests}`, expires_in: 3600, token_type: "Bearer" });
    }
    const auth = new Headers(init?.headers).get("authorization");
    if (!auth?.startsWith("Bearer at-")) return ok({ error: { message: "no token", status: "UNAUTHENTICATED" } }, 401);

    if (url.origin === "https://people.googleapis.com") return this.people_(method, url, body, ok);
    if (url.origin === "https://www.googleapis.com" && url.pathname === "/calendar/v3/freeBusy") {
      if (this.freeBusyFails) return ok({ error: { message: "boom", status: "INTERNAL" } }, 500);
      const req = JSON.parse(body) as { items: Array<{ id: string }> };
      const ids = req.items.map((i) => i.id);
      this.freeBusyRequests.push(ids);
      // A calendar with its own busy list answers with it; any other answers with `busy`.
      const calendars: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: Array<{ reason: string }> }> = {};
      for (const id of ids) {
        if (this.freeBusyErrors.has(id)) calendars[id] = { errors: [{ reason: "notFound" }] };
        else calendars[id] = { busy: this.busyByCalendar[id] ?? this.busy };
      }
      return ok({ calendars });
    }
    const ev = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(url.pathname);
    if (url.origin === "https://www.googleapis.com" && ev) {
      const calendar = decodeURIComponent(ev[1] as string);
      this.eventCalendars.push(`${method} ${calendar}`);
      const id = ev[2];
      if (method === "POST") {
        if (this.eventInsertFails) return ok({ error: { message: "boom", status: "INTERNAL" } }, 500);
        const eventId = `ev${this.nextEvent++}`;
        this.events.set(eventId, { id: eventId, calendar, body: JSON.parse(body) as Record<string, unknown>, query: url.searchParams });
        return ok({ id: eventId });
      }
      const existing = id ? this.events.get(id) : undefined;
      // An event is found only on the calendar it was made on (a seeded event with no calendar is found on any).
      if (!id || !existing || (existing.calendar !== undefined && existing.calendar !== calendar)) return ok({ error: { message: "Not Found", status: "NOT_FOUND" } }, 404);
      if (method === "PATCH") {
        if (this.patchEventFails) return ok({ error: { message: "boom", status: "INTERNAL" } }, 500);
        const patch: FakeEvent = { id, body: JSON.parse(body) as Record<string, unknown>, query: url.searchParams };
        this.patched.push(patch);
        this.events.set(id, { ...existing, body: { ...existing.body, ...patch.body } });
        return ok({ id });
      }
      if (method === "DELETE") {
        if (this.deleteEventFails) return ok({ error: { message: "boom", status: "INTERNAL" } }, 500);
        this.events.delete(id);
        this.deleted.push(id);
        this.deleteQueries.push(url.searchParams);
        return new Response(null, { status: 204 });
      }
    }
    return new Response("unexpected url", { status: 599 });
  };

  private people_(method: string, url: URL, body: string, ok: (d: unknown, s?: number) => Response): Response | Promise<Response> {
    if (url.pathname === "/v1/contactGroups" && method === "GET") return ok({ contactGroups: this.groups });
    if (url.pathname === "/v1/contactGroups" && method === "POST") {
      const name = (JSON.parse(body) as { contactGroup: { name: string } }).contactGroup.name;
      const group = { resourceName: `contactGroups/new${this.groups.length}`, name, groupType: "USER_CONTACT_GROUP" };
      this.groups.push(group);
      return ok(group);
    }
    if (url.pathname === "/v1/people/me/connections") {
      const start = Number(url.searchParams.get("pageToken") ?? "0");
      const slice = this.people.slice(start, start + this.pageSize);
      const next = start + this.pageSize < this.people.length ? String(start + this.pageSize) : undefined;
      const answer = (): Response => ok({ connections: slice, ...(next ? { nextPageToken: next } : {}) });
      return this.connectionsDelayMs > 0 ? new Promise((resolve) => setTimeout(() => resolve(answer()), this.connectionsDelayMs)) : answer();
    }
    if (url.pathname === "/v1/people:createContact" && method === "POST") {
      if (this.contactsWriteForbidden) {
        return ok({ error: { code: 403, message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED", errors: [{ reason: "insufficientPermissions" }] } }, 403);
      }
      const person = JSON.parse(body) as Record<string, unknown>;
      this.createdContacts.push(person);
      return ok({ resourceName: `people/c${this.createdContacts.length + 900}` });
    }
    const one = /^\/v1\/(people\/[^:]+)(:updateContact)?$/.exec(url.pathname);
    if (one) {
      const resource = one[1] ?? "";
      if (method === "GET") {
        const found = this.people.find((p) => p.resourceName === resource);
        return found ? ok({ ...found, etag: "etag-1" }) : ok({ error: { message: "Not Found", status: "NOT_FOUND" } }, 404);
      }
      if (method === "PATCH") {
        this.patchedContacts.push({ path: `${url.pathname}?${url.searchParams.toString()}`, body: JSON.parse(body) as Record<string, unknown> });
        return ok({ resourceName: resource });
      }
    }
    return new Response("unexpected url", { status: 599 });
  }

  client(): GoogleClient {
    return createGoogleClient({ clientId: "client-id", clientSecret: "client-secret", refreshToken: "refresh-token", fetch: this.fetch, cache: { current: null } });
  }
}

export function fakePerson(name: string, phone: string, extra: Partial<FakePerson> = {}): FakePerson {
  return {
    resourceName: `people/c${Math.abs(hash(name + phone))}`,
    names: [{ displayName: name, givenName: name.split(" ")[0] ?? name }],
    phoneNumbers: [{ value: phone }],
    ...extra,
  };
}

function hash(s: string): number {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
}
