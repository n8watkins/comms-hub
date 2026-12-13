import { env } from "cloudflare:workers";
import { createWorker, type Deps } from "../src/index";
import { createTelnyxClient } from "../src/telnyx";

export interface SentEmail {
  to: string;
  from: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
}

export interface TestKeys {
  publicKeyBase64: string;
  sign: (timestamp: string, body: string) => Promise<string>;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export async function makeKeys(): Promise<TestKeys> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    publicKeyBase64: toBase64(raw),
    sign: async (timestamp, body) =>
      toBase64(
        new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(`${timestamp}|${body}`))),
      ),
  };
}

export function makeEnv(keys: TestKeys, sent: SentEmail[], opts: { failSend?: () => boolean } = {}, vars: Partial<Env> = {}): Env {
  const EMAIL = {
    send: (message: SentEmail) => {
      if (opts.failSend?.()) return Promise.reject(new Error("email down"));
      sent.push(message);
      return Promise.resolve({ messageId: `m${sent.length}` });
    },
  };
  return {
    // The plain vars from wrangler.jsonc (labels, meeting rules and so on); explicit values below win.
    ...(env as unknown as Env),
    DB: env.DB,
    RECORDINGS: env.RECORDINGS,
    APP_BUILDS: env.APP_BUILDS,
    DB_BACKUPS: env.DB_BACKUPS,
    // Off unless a test turns it on: a cron run in a test must never reach api.telnyx.com.
    LOW_BALANCE_DOLLARS: "0",
    ASSETS: env.ASSETS,
    CF_VERSION_METADATA: env.CF_VERSION_METADATA,
    EMAIL: EMAIL as unknown as SendEmail,
    TELNYX_PUBLIC_KEY: keys.publicKeyBase64,
    TELNYX_API_KEY: "test-api-key",
    ASSISTANT_ID: "assistant-test-0000",
    EMAIL_TO: "owner@example.test",
    EMAIL_FROM: "calls@example.test",
    LINK_SECRET: TEST_LINK_SECRET,
    HEALTH_TOKEN: TEST_HEALTH_TOKEN,
    ASSISTANT_NAME: "Hazel",
    ASSISTANT_CENTS_PER_MINUTE: "5.7",
    DAILY_LIMIT_CENTS: "300",
    MONTHLY_LIMIT_CENTS: "2500",
    MAX_OPEN_ASSISTANT_CALLS: "3",
    RING_MODE: "off",
    RING_APP_SECS: "15",
    RING_CELL_SECS: "20",
    QUIET_START: "21:00",
    QUIET_END: "08:00",
    DND: "off",
    CELL_CALLER_ID: "caller",
    RING_PROMPT_VOICE: "",
    // No Hub address unless a test sets one, whatever the live value in wrangler.jsonc is.
    HUB_URL: "",
    // Lets every request through; the sign-in tests pass a counting one.
    AUTH_LIMITER: { limit: () => Promise.resolve({ success: true }) },
    ...vars,
  };
}

export const TEST_LINK_SECRET = "test-link-secret-0123456789";
export const TEST_HEALTH_TOKEN = "test-health-token";

export interface RecordedCommand {
  action: string;
  callControlId: string;
  body: Record<string, unknown>;
  authorization: string | null;
}

/** A fake Telnyx API. `fail` decides per command whether to answer with an error status. */
export class FakeTelnyx {
  readonly commands: RecordedCommand[] = [];
  fail: (command: RecordedCommand) => number | "network" | null = () => null;

  /** Recording downloads and lookups seen, as "GET <url>" with an "(auth)" suffix when a key was sent. */
  readonly downloads: string[] = [];
  /** What downloads answer, by URL; an unknown rec.example.test URL answers 404. */
  files = new Map<string, { status?: number; bytes?: Uint8Array; type?: string }>();
  /** What `GET /v2/recordings/<id>` answers: the download URL, or null for 404. */
  recordingLookup: (id: string) => string | null = () => null;
  /** Recording ids `DELETE /v2/recordings/<id>` was asked for, in order. */
  readonly recordingDeletes: string[] = [];
  /** What `DELETE /v2/recordings/<id>` answers: an HTTP status, or a network failure. */
  recordingDelete: (id: string) => number | "network" = () => 200;
  /** The call control id a Dial answers with: `v3:leg-app` for a SIP address, `v3:leg-cell` otherwise. */
  legFor: (body: Record<string, unknown>) => string = (body) => (String(body.to).startsWith("sip:") ? "v3:leg-app" : "v3:leg-cell");
  /** What `GET /v2/calls/<id>` says about a leg: alive, gone, or a server error. */
  alive: (callControlId: string) => boolean | "error" = () => true;

  readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const auth = new Headers(init?.headers).get("authorization");
    const lookup = /^\/v2\/recordings\/(.+)$/.exec(url.pathname);
    if (lookup && url.origin === "https://api.telnyx.com" && (init?.method ?? "GET").toUpperCase() === "DELETE") {
      const id = decodeURIComponent(lookup[1] ?? "");
      this.recordingDeletes.push(id);
      const status = this.recordingDelete(id);
      if (status === "network") return Promise.reject(new TypeError("network down"));
      return Promise.resolve(new Response(status < 300 ? JSON.stringify({ data: { id } }) : "{}", { status }));
    }
    if (lookup && url.origin === "https://api.telnyx.com") {
      this.downloads.push(`GET ${url.href}${auth ? " (auth)" : ""}`);
      const found = this.recordingLookup(decodeURIComponent(lookup[1] ?? ""));
      return Promise.resolve(
        found ? new Response(JSON.stringify({ data: { download_urls: { mp3: found } } }), { status: 200 }) : new Response("{}", { status: 404 }),
      );
    }
    if (url.hostname.endsWith(".example.test") || url.hostname.endsWith(".telnyx.com")) {
      if (!url.pathname.startsWith("/v2/")) {
        this.downloads.push(`GET ${url.href}${auth ? " (auth)" : ""}`);
        const file = this.files.get(url.href);
        if (!file) return Promise.resolve(new Response("missing", { status: 404 }));
        return Promise.resolve(
          new Response(file.bytes ?? new Uint8Array([1, 2, 3, 4]), { status: file.status ?? 200, headers: { "content-type": file.type ?? "audio/mpeg" } }),
        );
      }
    }
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.origin === "https://api.telnyx.com" && url.pathname === "/v2/calls" && method === "POST") {
      // Dial: answers with the new leg's ids.
      const command: RecordedCommand = {
        action: "dial",
        callControlId: "",
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
        authorization: new Headers(init?.headers).get("authorization"),
      };
      this.commands.push(command);
      const failure = this.fail(command);
      if (failure === "network") return Promise.reject(new TypeError("network down"));
      if (failure) return Promise.resolve(new Response(JSON.stringify({ errors: [{ code: "10015", title: "Bad request" }] }), { status: failure }));
      const id = this.legFor(command.body);
      return Promise.resolve(
        new Response(JSON.stringify({ data: { call_control_id: id, call_leg_id: `${id}-leg`, call_session_id: `${id}-session` } }), { status: 200 }),
      );
    }
    const status = /^\/v2\/calls\/([^/]+)$/.exec(url.pathname);
    if (status && url.origin === "https://api.telnyx.com" && method === "GET") {
      const id = decodeURIComponent(status[1] ?? "");
      this.commands.push({ action: "status", callControlId: id, body: {}, authorization: new Headers(init?.headers).get("authorization") });
      const alive = this.alive(id);
      if (alive === "error") return Promise.resolve(new Response("{}", { status: 503 }));
      return Promise.resolve(new Response(JSON.stringify({ data: { call_control_id: id, is_alive: alive } }), { status: 200 }));
    }
    const match = /^\/v2\/calls\/(.+)\/actions\/([a-z_]+)$/.exec(url.pathname);
    if (!match || url.origin !== "https://api.telnyx.com") return Promise.resolve(new Response("unexpected url", { status: 599 }));
    const command: RecordedCommand = {
      action: match[2] ?? "",
      callControlId: decodeURIComponent(match[1] ?? ""),
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
      authorization: new Headers(init?.headers).get("authorization"),
    };
    this.commands.push(command);
    const failure = this.fail(command);
    if (failure === "network") return Promise.reject(new TypeError("network down"));
    if (failure) {
      return Promise.resolve(
        new Response(JSON.stringify({ errors: [{ code: "90041", title: "Call has already ended" }] }), { status: failure }),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ data: { result: "ok" } }), { status: 200 }));
  };

  actions(): string[] {
    return this.commands.map((c) => c.action);
  }

  last(action: string): RecordedCommand | undefined {
    return [...this.commands].reverse().find((c) => c.action === action);
  }
}

export function makeWorker(telnyx: FakeTelnyx, extra: Omit<Deps, "makeClient"> = {}) {
  return createWorker({
    makeClient: (e) => createTelnyxClient({ apiKey: e.TELNYX_API_KEY, fetch: telnyx.fetch }),
    ...extra,
  });
}

/**
 * Workers AI for tests: records every run and answers with `answer` (text, an error, or a promise the
 * test settles). The real binding is never reached (vitest.config.ts sets remoteBindings: false).
 */
export class FakeAi {
  readonly runs: Array<{ model: string; input: Record<string, unknown> }> = [];
  answer: (input: Record<string, unknown>) => Promise<{ text: string }> = () => Promise.resolve({ text: "Hi, it is Alex. Please call me back." });

  run(model: string, input: Record<string, unknown>): Promise<{ text: string }> {
    this.runs.push({ model, input });
    return this.answer(input);
  }

  asBinding(): Ai {
    return this as unknown as Ai;
  }
}

export async function signedRequest(keys: TestKeys, path: string, body: unknown, opts: { ts?: string; sign?: boolean } = {}): Promise<Request> {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const ts = opts.ts ?? String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.sign !== false) {
    headers["telnyx-timestamp"] = ts;
    headers["telnyx-signature-ed25519"] = await keys.sign(ts, raw);
  }
  return new Request(`https://hub.example.test${path}`, { method: "POST", headers, body: raw });
}

/**
 * The same signed link with a wrong signature (its last path segment). The FIRST character is changed:
 * the last base64 character can carry unused bits, and a link whose signature already ends in the
 * replacement would come back unchanged, so changing the end flakes about once in a thousand runs.
 */
export function tamperSignature(url: string): string {
  const parts = url.split("/");
  const sig = parts.pop() ?? "";
  return [...parts, sig.replace(/^./, (c) => (c === "A" ? "B" : "A"))].join("/");
}

/**
 * Empties every table the migrations created, read from the schema itself, so a table added by a new
 * migration is never left holding rows from an earlier test. The migrations' own bookkeeping stays.
 */
export async function resetDb(): Promise<void> {
  const rows = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'",
  ).all<{ name: string }>();
  // line_settings refers to lines: the foreign keys are checked once, after every table is empty.
  await env.DB.batch([env.DB.prepare("PRAGMA defer_foreign_keys = ON"), ...rows.results.map((r) => env.DB.prepare(`DELETE FROM "${r.name}"`))]);
}

let counter = 0;
export function callEvent(type: string, payload: Record<string, unknown>, id?: string, occurredAt?: string) {
  counter += 1;
  return {
    data: {
      record_type: "event",
      event_type: type,
      id: id ?? `evt-${counter}`,
      occurred_at: occurredAt ?? new Date().toISOString(),
      payload: { call_control_id: "v3:cc-1", call_session_id: "sess-1", call_leg_id: "leg-1", ...payload },
    },
    meta: { attempt: 1, delivered_to: "https://hub.example.test/telnyx/events" },
  };
}

export const INITIATED = {
  direction: "incoming",
  from: "+15555550100",
  to: "+15555550199",
  caller_id_name: "Alex Example",
  state: "parked",
  start_time: "2026-12-01T10:00:00.000Z",
  shaken_stir_attestation: "A",
};
