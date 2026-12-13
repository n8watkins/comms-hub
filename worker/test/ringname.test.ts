// The caller's name on the owner's phone app when the Worker rings it (src/ringname.ts, ring.ts).
// Fake data only: 555 numbers and made-up names.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { carrierSaysUnverified, NOT_VERIFIED, RING_NAME_BUDGET_MS, RING_NAME_MAX, ringDisplayName, sanitizeDisplayName } from "../src/ringname";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, resetDb, signedRequest, type TestKeys } from "./helpers";

const APP_SIP_URI = "sip:gencredtestuser@sip.telnyx.com";
const OWNER_CELL = "+15555550123";
const CALL = { ...INITIATED, connection_id: "conn-test-1", caller_id_name: "", shaken_stir_attestation: "A", shaken_stir_validated: true };

let keys: TestKeys;
let telnyx: FakeTelnyx;
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  await resetDb();
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  worker = makeWorker(telnyx);
});

function ringEnv(mode = "app_then_cell", db: D1Database = env.DB): Env {
  return { ...makeEnv(keys, [], {}, { RING_MODE: mode, QUIET_START: "00:00", QUIET_END: "00:00" }), APP_SIP_URI, OWNER_CELL, DB: db };
}

async function send(event: unknown, e: Env): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), e);
}

async function seedContact(phone: string, name: string, organization = ""): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO contacts_cache (phone, resource_name, display_name, first_name, organization, email, is_personal, refreshed_at) VALUES (?1, 'people/c1', ?2, '', ?3, NULL, 0, '2026-12-01T00:00:00.000Z')",
  )
    .bind(phone, name, organization)
    .run();
}

/** D1 as it is, except the contacts cache, which fails or answers late. */
function contactsDb(behavior: "fail" | { delayMs: number }): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare") {
        return (sql: string) => {
          if (!sql.includes("FROM contacts_cache")) return target.prepare(sql);
          if (behavior === "fail") throw new Error("D1_ERROR: simulated");
          const real = target.prepare(sql);
          return {
            bind: (...args: unknown[]) => ({
              first: async () => {
                await new Promise((resolve) => setTimeout(resolve, behavior.delayMs));
                return real.bind(...args).first();
              },
            }),
          };
        };
      }
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

const appDial = () => telnyx.commands.find((c) => c.action === "dial" && c.body.to === APP_SIP_URI);
const cellDial = () => telnyx.commands.find((c) => c.action === "dial" && c.body.to === OWNER_CELL);

describe("the name on the app's ring", () => {
  it("is the owner's contact for the number, with the caller's own number kept as the caller id", async () => {
    await seedContact("+15555550100", "Jordan Sample");
    await send(callEvent("call.initiated", { ...CALL, caller_id_name: "SAMPLE CARRIER NAME" }), ringEnv());
    expect(appDial()?.body).toMatchObject({ from: "+15555550100", from_display_name: "Jordan Sample", to: APP_SIP_URI });
  });

  it("is the contact's organization when the contact has no name", async () => {
    await seedContact("+15555550100", "", "Sample Plumbing Co");
    await send(callEvent("call.initiated", CALL), ringEnv());
    expect(appDial()?.body.from_display_name).toBe("Sample Plumbing Co");
  });

  it("is the carrier's caller name when the number is not a contact", async () => {
    await seedContact("+15555550142", "Someone Else");
    await send(callEvent("call.initiated", { ...CALL, caller_id_name: "Avery Example" }), ringEnv());
    expect(appDial()?.body.from_display_name).toBe("Avery Example");
  });

  it("is left out when nothing better than the number is known", async () => {
    for (const [n, carrier] of [["1", ""], ["2", "+15555550100"], ["3", "15555550100"], ["4", "WIRELESS CALLER"], ["5", "Unavailable"]] as const) {
      telnyx.commands.length = 0;
      await send(callEvent("call.initiated", { ...CALL, call_session_id: `s-${n}`, call_control_id: `cc-${n}`, caller_id_name: carrier }, `e-${n}`), ringEnv());
      expect(appDial()?.body).not.toHaveProperty("from_display_name");
    }
  });

  it("rings with no name, at once, when the contacts lookup fails", async () => {
    const res = await send(callEvent("call.initiated", { ...CALL, caller_id_name: "Avery Example" }), ringEnv("app_then_cell", contactsDb("fail")));
    expect(res.status).toBe(200);
    // A failed lookup falls back to the carrier's name; the ring itself goes ahead.
    expect(appDial()?.body.from_display_name).toBe("Avery Example");
  });

  it("does not wait past its budget for a slow lookup: the app rings with the carrier's name, or none", async () => {
    await seedContact("+15555550100", "Jordan Sample");
    const started = Date.now();
    await send(callEvent("call.initiated", CALL), ringEnv("app_then_cell", contactsDb({ delayMs: RING_NAME_BUDGET_MS + 700 })));
    const waited = Date.now() - started;
    expect(appDial()).toBeDefined();
    expect(appDial()?.body).not.toHaveProperty("from_display_name");
    expect(waited).toBeLessThan(RING_NAME_BUDGET_MS + 600);
  });

  it("is dropped, and the app rung again without it, if Telnyx refuses the request", async () => {
    await seedContact("+15555550100", "Jordan Sample");
    telnyx.fail = (c) => (c.action === "dial" && c.body.from_display_name !== undefined ? 422 : null);
    await send(callEvent("call.initiated", CALL), ringEnv());
    const dials = telnyx.commands.filter((c) => c.action === "dial");
    expect(dials.map((d) => [d.body.from_display_name ?? null, d.body.command_id])).toEqual([
      ["Jordan Sample", "ring-app-sess-1"],
      [null, "ring-app-sess-1-noname"],
    ]);
    expect(telnyx.actions()).not.toContain("answer");
  });

  it("is never put on the cell leg, and the cell's Dial is unchanged", async () => {
    await seedContact("+15555550100", "Jordan Sample");
    await send(callEvent("call.initiated", CALL), ringEnv("cell"));
    expect(appDial()).toBeUndefined();
    expect(cellDial()?.body).not.toHaveProperty("from_display_name");
    expect(cellDial()?.body).toMatchObject({ to: OWNER_CELL, from: "+15555550100", diversion: "+15555550199", command_id: "ring-cell-sess-1" });
  });

  it("never reaches the receptionist path: no ringing, no name, the assistant answers as before", async () => {
    await seedContact("+15555550100", "Jordan Sample");
    await send(callEvent("call.initiated", CALL), ringEnv("off"));
    expect(telnyx.actions()).toEqual(["answer"]);
    const answer = telnyx.last("answer")?.body;
    expect(Object.keys(answer ?? {}).sort()).toEqual(["assistant", "client_state", "command_id"]);
    expect(answer).toMatchObject({ assistant: { id: "assistant-test-0000" }, command_id: "answer-sess-1" });
  });
});

describe("the not verified marker", () => {
  it("is added only when the carrier says the number is not verified", async () => {
    await seedContact("+15555550100", "Jordan Sample");
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ shaken_stir_attestation: "A", shaken_stir_validated: true }, "Jordan Sample"],
      [{ shaken_stir_attestation: "B", shaken_stir_validated: true }, "Jordan Sample"],
      // Nothing sent at all, as on many real calls: no marker.
      [{ shaken_stir_attestation: undefined, shaken_stir_validated: undefined }, "Jordan Sample"],
      [{ shaken_stir_attestation: "C", shaken_stir_validated: true }, `Jordan Sample${NOT_VERIFIED}`],
      [{ shaken_stir_attestation: "A", shaken_stir_validated: false }, `Jordan Sample${NOT_VERIFIED}`],
    ];
    for (const [n, [fields, expected]] of cases.entries()) {
      telnyx.commands.length = 0;
      await send(callEvent("call.initiated", { ...CALL, ...fields, call_session_id: `m-${n}`, call_control_id: `cc-m-${n}` }, `em-${n}`), ringEnv());
      expect([n, appDial()?.body.from_display_name]).toEqual([n, expected]);
    }
  });

  it("follows the rule in carrierSaysUnverified", () => {
    expect(carrierSaysUnverified("A", true)).toBe(false);
    expect(carrierSaysUnverified("A", null)).toBe(false);
    expect(carrierSaysUnverified("B", null)).toBe(false);
    expect(carrierSaysUnverified(null, null)).toBe(false);
    expect(carrierSaysUnverified("C", null)).toBe(true);
    expect(carrierSaysUnverified(null, false)).toBe(true);
  });

  it("always fits, with a long name shortened first", async () => {
    const name = await ringDisplayName(
      { db: env.DB, log: () => {} },
      { from: "+15555550100", carrierName: "Maximilian Bartholomew Featherstonehaugh Example", attestation: "C", attestationValidated: null },
    );
    expect(name).toMatch(/ - not verified$/);
    expect(name?.length).toBeLessThanOrEqual(RING_NAME_MAX);
  });
});

describe("sanitizeDisplayName", () => {
  it("keeps only what Telnyx allows: letters, numbers, spaces and -_~!.+", () => {
    expect(sanitizeDisplayName("Jordan Sample")).toBe("Jordan Sample");
    expect(sanitizeDisplayName("José Müller-Ñúñez")).toBe("Jose Muller-Nunez");
    expect(sanitizeDisplayName("Pat O'Brien")).toBe("Pat OBrien");
    expect(sanitizeDisplayName("Pat O’Brien")).toBe("Pat OBrien");
    expect(sanitizeDisplayName('"The Boss" Example')).toBe("The Boss Example");
    expect(sanitizeDisplayName("Sample, Jordan (work) & Co.")).toBe("Sample Jordan work Co");
    expect(sanitizeDisplayName("Jordan\u0000\nSample\u007f\t")).toBe("Jordan Sample");
    expect(sanitizeDisplayName("Dr. A.B. Sample")).toBe("Dr. A.B. Sample");
  });

  it("cuts to the length a ring screen can show, never past 128", () => {
    const long = "A".repeat(300);
    expect(sanitizeDisplayName(long)).toHaveLength(RING_NAME_MAX);
    expect(RING_NAME_MAX).toBeLessThanOrEqual(128);
    expect(sanitizeDisplayName("Jordan Sample Example", 14)).toBe("Jordan Sample");
  });

  it("gives null when no letter is left", () => {
    expect(sanitizeDisplayName("")).toBeNull();
    expect(sanitizeDisplayName("   ")).toBeNull();
    expect(sanitizeDisplayName("+1 555 555 0100")).toBeNull();
    expect(sanitizeDisplayName("山田太郎")).toBeNull();
    expect(sanitizeDisplayName(null)).toBeNull();
  });
});
