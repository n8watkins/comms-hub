import { beforeEach, describe, expect, it } from "vitest";
import { FakeTelnyx, makeEnv, makeKeys, makeWorker, TEST_HEALTH_TOKEN } from "./helpers";

let testEnv: Env;
const worker = makeWorker(new FakeTelnyx());

beforeEach(async () => {
  testEnv = makeEnv(await makeKeys(), []);
});

const deep = (token: string | null, e: Env = testEnv, method = "GET") =>
  worker.fetch(new Request("https://hub.example.test/health/deep", { method, headers: token === null ? {} : { authorization: `Bearer ${token}` } }), e);

describe("GET /health/deep", () => {
  it("answers 200 with one boolean per check and no secret values", async () => {
    const res = await deep(TEST_HEALTH_TOKEN);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    const body = JSON.parse(text) as { ok: boolean; checks: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(Object.keys(body.checks)).toEqual(
      expect.arrayContaining(["d1", "migrations", "email_binding", "limits_config", "TELNYX_API_KEY", "TELNYX_PUBLIC_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM", "LINK_SECRET", "HEALTH_TOKEN"]),
    );
    // Every check passes except the optional phone notifications, which are not set up in the test env.
    const { push_config: pushConfig, ...rest } = body.checks;
    expect(pushConfig).toBe(false);
    expect(Object.values(rest).every((v) => v === true)).toBe(true);
    for (const secret of ["test-api-key", "assistant-test-0000", "owner@example.test", TEST_HEALTH_TOKEN]) expect(text).not.toContain(secret);
  });

  it("reports how many calendars count as busy, as a count and never an id", async () => {
    const one = await deep(TEST_HEALTH_TOKEN);
    expect((await one.json<{ busy_calendars: number }>()).busy_calendars).toBe(1);
    const many = await deep(TEST_HEALTH_TOKEN, { ...testEnv, GOOGLE_CALENDAR_ID: "biz-id-fake", GOOGLE_BUSY_CALENDAR_IDS: "a-id-fake, b-id-fake,biz-id-fake" });
    const text = await many.text();
    expect((JSON.parse(text) as { busy_calendars: number }).busy_calendars).toBe(3);
    expect(text).not.toMatch(/id-fake/);
  });

  it("requires the bearer token", async () => {
    expect((await deep(null)).status).toBe(401);
    expect((await deep("wrong")).status).toBe(401);
    expect((await deep("")).status).toBe(401);
    expect((await deep(TEST_HEALTH_TOKEN, testEnv, "POST")).status).toBe(405);
  });

  it("never accepts a token when none is configured", async () => {
    expect((await deep("", { ...testEnv, HEALTH_TOKEN: "" })).status).toBe(401);
    expect((await deep("x", { ...testEnv, HEALTH_TOKEN: "" })).status).toBe(401);
  });

  it("answers 503 and names the failing check when a secret is missing or D1 is down", async () => {
    const missing = await deep(TEST_HEALTH_TOKEN, { ...testEnv, ASSISTANT_ID: "" });
    expect(missing.status).toBe(503);
    expect(((await missing.json<{ checks: Record<string, boolean> }>())).checks).toMatchObject({ ASSISTANT_ID: false, d1: true });

    const broken = { ...testEnv, DB: { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database };
    const down = await deep(TEST_HEALTH_TOKEN, broken);
    expect(down.status).toBe(503);
    expect(((await down.json<{ checks: Record<string, boolean> }>())).checks).toMatchObject({ d1: false, migrations: false });
  });

  it("fails ring_config when the ring mode names a phone without its secret, or a ring value is unusable", async () => {
    const checks = async (e: Env) => (await (await deep(TEST_HEALTH_TOKEN, e)).json<{ checks: Record<string, boolean> }>()).checks;
    expect((await checks(testEnv)).ring_config).toBe(true);
    expect((await checks({ ...testEnv, RING_MODE: "app_then_cell" })).ring_config).toBe(false);
    const both = { ...testEnv, RING_MODE: "app_then_cell", APP_SIP_URI: "sip:gencredtestuser@sip.telnyx.com", OWNER_CELL: "+15555550123" } as Env;
    expect((await checks(both)).ring_config).toBe(true);
    expect((await checks({ ...both, OWNER_CELL: "555-0123" })).ring_config).toBe(false);
    expect((await checks({ ...testEnv, RING_MODE: "cell", OWNER_CELL: "+15555550123" })).ring_config).toBe(true);
    expect((await checks({ ...testEnv, QUIET_START: "9pm" })).ring_config).toBe(false);
    expect((await deep(TEST_HEALTH_TOKEN, { ...testEnv, RING_MODE: "app" })).status).toBe(503);
  });

  it("keeps GET /health public and plain", async () => {
    const res = await worker.fetch(new Request("https://hub.example.test/health"), testEnv);
    expect(await res.text()).toBe("ok");
  });
});
