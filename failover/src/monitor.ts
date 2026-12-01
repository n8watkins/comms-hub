// The five-minute health check of the main Worker, and the two emails (failing, recovered).
//
// State lives in one KV key. KV is enough here: the cron trigger runs one check at a time, so nothing
// races, and there is no schema, migration or database to keep alive for a monitor that must stay
// simple. The state is written only when it changes, long before KV's daily write limit matters.
//
// An outage is announced after FAIL_THRESHOLD checks in a row failed (about ten minutes), so one slow
// answer does not send an email. After that, nothing more is sent until the Worker recovers, and then
// exactly one recovery email.

export const FAIL_THRESHOLD = 2;
export const STATE_KEY = "main-worker-health";
const CHECK_TIMEOUT_MS = 10_000;

export interface MonitorState {
  failures: number;
  /** True once the failing email went out. */
  alerted: boolean;
  /** UTC time the current outage was first seen. */
  since: string | null;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface MonitorEnv {
  MAIN_URL: string;
  HEALTH_TOKEN: string;
  STATE: KVNamespace;
  EMAIL: SendEmail;
  EMAIL_TO: string;
  EMAIL_FROM: string;
}

export interface MonitorDeps {
  fetch: typeof fetch;
  now: () => Date;
  log: (event: string, data?: Record<string, unknown>) => void;
}

const EMPTY: MonitorState = { failures: 0, alerted: false, since: null };

function baseUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function get(deps: MonitorDeps, url: string, headers: Record<string, string> = {}): Promise<Response> {
  return deps.fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), redirect: "manual" });
}

export async function runChecks(env: Pick<MonitorEnv, "MAIN_URL" | "HEALTH_TOKEN">, deps: MonitorDeps): Promise<CheckResult[]> {
  const base = baseUrl(env.MAIN_URL);
  if (!base) return [{ name: "configuration", ok: false, detail: "MAIN_URL is not a valid https base URL" }];
  const results: CheckResult[] = [];

  try {
    const res = await get(deps, `${base}/health`);
    const body = await res.text();
    results.push({ name: "health", ok: res.status === 200 && body.trim() === "ok", detail: `HTTP ${res.status}` });
  } catch (error) {
    results.push({ name: "health", ok: false, detail: error instanceof Error ? error.name : "request failed" });
  }

  try {
    const res = await get(deps, `${base}/health/deep`, { authorization: `Bearer ${env.HEALTH_TOKEN}` });
    let failing: string[] = [];
    let ok = false;
    try {
      const json = await res.json<{ ok?: unknown; checks?: Record<string, unknown> }>();
      ok = res.status === 200 && json.ok === true;
      // Check names only, never values.
      failing = Object.entries(json.checks ?? {}).filter(([, v]) => v !== true).map(([k]) => k);
    } catch {
      // Not JSON: the status below says enough.
    }
    results.push({
      name: "deep health",
      ok,
      detail: `HTTP ${res.status}${failing.length > 0 ? `, failing: ${failing.join(", ")}` : ""}`,
    });
  } catch (error) {
    results.push({ name: "deep health", ok: false, detail: error instanceof Error ? error.name : "request failed" });
  }
  return results;
}

async function readState(kv: KVNamespace): Promise<MonitorState> {
  const stored = await kv.get<Partial<MonitorState>>(STATE_KEY, "json");
  return { ...EMPTY, ...(stored ?? {}) };
}

async function sendMail(env: MonitorEnv, subject: string, text: string): Promise<void> {
  await env.EMAIL.send({ to: env.EMAIL_TO, from: { email: env.EMAIL_FROM, name: "Comms Hub" }, subject, text });
}

const lines = (results: CheckResult[]): string => results.map((r) => `- ${r.name}: ${r.ok ? "ok" : "FAILING"} (${r.detail})`).join("\n");

export type MonitorOutcome = "ok" | "failing" | "alerted" | "recovered";

/** One scheduled run. Throws if an email cannot be sent, leaving the state so the next run tries again. */
export async function runMonitor(env: MonitorEnv, deps: MonitorDeps): Promise<MonitorOutcome> {
  const results = await runChecks(env, deps);
  const healthy = results.every((r) => r.ok);
  const state = await readState(env.STATE);
  deps.log("monitor", { healthy, checks: results.map((r) => ({ name: r.name, ok: r.ok, detail: r.detail })) });

  if (healthy) {
    if (state.alerted) {
      await sendMail(
        env,
        "Comms Hub: call Worker is healthy again",
        `The main call Worker passes its health checks again.\nIt was failing since ${state.since ?? "an unknown time"} (UTC).\n\n${lines(results)}\n`,
      );
      await env.STATE.delete(STATE_KEY);
      return "recovered";
    }
    if (state.failures > 0) await env.STATE.delete(STATE_KEY);
    return "ok";
  }

  const next: MonitorState = { failures: state.failures + 1, alerted: state.alerted, since: state.since ?? deps.now().toISOString() };
  if (!next.alerted && next.failures >= FAIL_THRESHOLD) {
    await sendMail(
      env,
      "Comms Hub ALERT: call Worker is failing",
      [
        `The main call Worker failed its health check ${next.failures} times in a row (checked every five minutes, first seen ${next.since} UTC).`,
        "",
        lines(results),
        "",
        "If Telnyx cannot reach the main Worker, calls go to the failover Worker, which answers with the assistant or apologises.",
        "A failing deep check with a working /health usually means a missing secret, a database problem or a migration that was not applied.",
        "You get one email now and one when it recovers.",
        "",
      ].join("\n"),
    );
    next.alerted = true;
    await env.STATE.put(STATE_KEY, JSON.stringify(next));
    return "alerted";
  }
  await env.STATE.put(STATE_KEY, JSON.stringify(next));
  return "failing";
}
