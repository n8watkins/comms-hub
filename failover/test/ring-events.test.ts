// The safety net must never ring the owner or act on the human-first legs of the main Worker
// (worker/src/ring.ts): if Telnyx sends one of those events here, it is answered 200 and ignored.
import { beforeEach, describe, expect, it } from "vitest";
import { callEvent, FakeTelnyx, INITIATED, makeEnv, makeKeys, makeWorker, signedRequest, type TestKeys } from "./helpers";

let keys: TestKeys;
let telnyx: FakeTelnyx;
let testEnv: Env;
let worker: ReturnType<typeof makeWorker>;

beforeEach(async () => {
  keys = await makeKeys();
  telnyx = new FakeTelnyx();
  testEnv = makeEnv(keys, []);
  worker = makeWorker(telnyx);
});

async function send(event: unknown): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), testEnv);
}

// The same shapes the main Worker puts in client_state (base64 JSON).
const leg = (s: string, w: "app" | "cell") =>
  btoa(JSON.stringify({ s, w, c: "v3:cc-1", k: "sess-1", p: w === "app" ? ["cell"] : [], f: "+15555550100", t: "+15555550199", x: "conn-test-1" }));
const wait = btoa(JSON.stringify({ s: "h_wait", c: "v3:cc-1", l: "v3:leg-app", w: "app" }));
const APP = { call_control_id: "v3:leg-app", call_session_id: "v3:leg-app-session" };
const CELL = { call_control_id: "v3:leg-cell", call_session_id: "v3:leg-cell-session" };

describe("human-first events reaching the failover Worker", () => {
  it("issues no command for any event of the owner's legs or of a caller waiting for them", async () => {
    const events = [
      callEvent("call.initiated", { ...INITIATED, ...APP, direction: "outgoing", client_state: leg("h_ring", "app") }),
      callEvent("call.answered", { ...APP, client_state: leg("h_ring", "app") }),
      callEvent("call.bridged", { ...APP, client_state: leg("h_live", "app") }),
      callEvent("call.hangup", { ...APP, hangup_cause: "timeout", client_state: leg("h_ring", "app") }),
      callEvent("call.hangup", { ...APP, hangup_cause: "normal_clearing", client_state: leg("h_live", "app") }),
      callEvent("call.initiated", { ...INITIATED, ...CELL, direction: "outgoing", client_state: leg("h_ring", "cell") }),
      callEvent("call.answered", { ...CELL, client_state: leg("h_ring", "cell") }),
      callEvent("call.dtmf.received", { ...CELL, digit: "1", client_state: leg("h_gate", "cell") }),
      callEvent("call.gather.ended", { ...CELL, status: "valid", digits: "1", client_state: leg("h_gate", "cell") }),
      callEvent("call.speak.ended", { ...CELL, status: "completed", client_state: leg("h_gate", "cell") }),
      callEvent("call.hangup", { ...CELL, hangup_cause: "normal_clearing", client_state: leg("h_gate", "cell") }),
      callEvent("call.answered", { client_state: wait }),
      callEvent("call.hangup", { hangup_cause: "originator_cancel", client_state: wait }),
    ];
    for (const event of events) {
      const res = await send(event);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ignored");
    }
    expect(telnyx.commands).toHaveLength(0);
  });
});
