import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { FAIL_THRESHOLD, runChecks, runMonitor, STATE_KEY, type MonitorDeps } from "../src/monitor";
import { FakeTelnyx, makeEnv, makeKeys, makeWorker, type SentEmail } from "./helpers";

let sent: SentEmail[];
let testEnv: Env;
let calls: Array<{ url: string; authorization: string | null }>;
let main: { health: () => Response | "throw"; deep: () => Response | "throw" };

const okHealth = () => new Response("ok");
const okDeep = () => Response.json({ ok: true, checks: { d1: true, migrations: true } });
const badDeep = () => Response.json({ ok: false, checks: { d1: true, migrations: false, ASSISTANT_ID: false } }, { status: 503 });

const fetchMain: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
  const result = url.endsWith("/health/deep") ? main.deep() : main.health();
  return result === "throw" ? Promise.reject(new TypeError("network down")) : Promise.resolve(result);
};

const deps = (): MonitorDeps => ({ fetch: fetchMain, now: () => new Date("2026-12-01T10:00:00Z"), log: () => undefined });

beforeEach(async () => {
  await env.STATE.delete(STATE_KEY);
  sent = [];
  calls = [];
  main = { health: okHealth, deep: okDeep };
  testEnv = makeEnv(await makeKeys(), sent);
});

describe("runChecks", () => {
  it("checks /health and the authenticated /health/deep", async () => {
    const results = await runChecks(testEnv, deps());
    expect(results.map((r) => [r.name, r.ok])).toEqual([["health", true], ["deep health", true]]);
    expect(calls).toEqual([
      { url: "https://main.example.test/health", authorization: null },
      { url: "https://main.example.test/health/deep", authorization: "Bearer test-health-token" },
    ]);
  });

  it("reports which deep checks fail, by name only", async () => {
    main.deep = badDeep;
    const results = await runChecks(testEnv, deps());
    expect(results[1]).toEqual({ name: "deep health", ok: false, detail: "HTTP 503, failing: migrations, ASSISTANT_ID" });
  });

  it("treats a network error, a wrong body and a bad base URL as failures", async () => {
    main.health = () => "throw";
    main.deep = () => new Response("<html>oops</html>", { status: 200 });
    expect((await runChecks(testEnv, deps())).map((r) => r.ok)).toEqual([false, false]);
    expect((await runChecks({ ...testEnv, MAIN_URL: "http://main.example.test" }, deps()))[0]?.ok).toBe(false);
    expect((await runChecks({ ...testEnv, MAIN_URL: "https://main.example.test/path" }, deps()))[0]?.name).toBe("configuration");
  });
});

describe("runMonitor", () => {
  it("does nothing and writes nothing while healthy", async () => {
    expect(await runMonitor(testEnv, deps())).toBe("ok");
    expect(sent).toHaveLength(0);
    expect(await env.STATE.get(STATE_KEY)).toBeNull();
  });

  it("emails once after the threshold of failures, not on the first blip, and never again", async () => {
    main.deep = badDeep;
    const outcomes: string[] = [];
    for (let i = 0; i < FAIL_THRESHOLD + 4; i++) outcomes.push(await runMonitor(testEnv, deps()));
    expect(outcomes).toEqual(["failing", "alerted", "failing", "failing", "failing", "failing"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("Comms Hub ALERT: call Worker is failing");
    expect(sent[0]?.text).toContain("deep health: FAILING (HTTP 503, failing: migrations, ASSISTANT_ID)");
    expect(sent[0]?.text).toContain("health: ok");
    expect(sent[0]?.to).toBe("owner@example.test");
  });

  it("forgets a single blip without any email", async () => {
    main.health = () => "throw";
    expect(await runMonitor(testEnv, deps())).toBe("failing");
    main.health = okHealth;
    expect(await runMonitor(testEnv, deps())).toBe("ok");
    expect(await env.STATE.get(STATE_KEY)).toBeNull();
    main.health = () => "throw";
    expect(await runMonitor(testEnv, deps())).toBe("failing");
    expect(sent).toHaveLength(0);
  });

  it("emails once when it recovers, then goes quiet", async () => {
    main.health = () => "throw";
    for (let i = 0; i < FAIL_THRESHOLD; i++) await runMonitor(testEnv, deps());
    main.health = okHealth;
    expect(await runMonitor(testEnv, deps())).toBe("recovered");
    expect(await runMonitor(testEnv, deps())).toBe("ok");
    expect(sent.map((m) => m.subject)).toEqual(["Comms Hub ALERT: call Worker is failing", "Comms Hub: call Worker is healthy again"]);
    expect(sent[1]?.text).toContain("failing since 2026-12-01T10:00:00.000Z");
  });

  it("keeps trying to send the alert when the email fails, and sends it once it works", async () => {
    let fail = true;
    const flaky = makeEnv(await makeKeys(), sent, { failSend: () => fail });
    main.health = () => "throw";
    await runMonitor(flaky, deps());
    await expect(runMonitor(flaky, deps())).rejects.toThrow("email down");
    expect(sent).toHaveLength(0);
    fail = false;
    expect(await runMonitor(flaky, deps())).toBe("alerted");
    expect(await runMonitor(flaky, deps())).toBe("failing");
    expect(sent).toHaveLength(1);
  });
});

describe("scheduled", () => {
  it("runs the monitor and does not throw when the email fails", async () => {
    const worker = makeWorker(new FakeTelnyx(), fetchMain);
    main.health = () => "throw";
    const flaky = makeEnv(await makeKeys(), sent, { failSend: () => true });
    await worker.scheduled({} as ScheduledController, flaky);
    await worker.scheduled({} as ScheduledController, flaky);
    expect(sent).toHaveLength(0);
    await worker.scheduled({} as ScheduledController, testEnv);
    expect(sent).toHaveLength(1);
  });
});
