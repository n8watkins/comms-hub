import { beforeEach, describe, expect, it } from "vitest";
import { APOLOGY, decodeState, encodeState } from "../src/failover";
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

async function send(event: unknown, e: Env = testEnv): Promise<Response> {
  return worker.fetch(await signedRequest(keys, "/telnyx/events", event), e);
}

describe("POST /telnyx/events", () => {
  it("rejects unsigned, stale and tampered deliveries without issuing any command", async () => {
    const body = JSON.stringify(callEvent("call.initiated", INITIATED));
    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events", body, { sign: false }), testEnv)).status).toBe(401);
    expect((await worker.fetch(await signedRequest(keys, "/telnyx/events", body, { ts: String(Math.floor(Date.now() / 1000) - 600) }), testEnv)).status).toBe(401);
    const signed = await signedRequest(keys, "/telnyx/events", body);
    const tampered = new Request(signed.url, { method: "POST", headers: signed.headers, body: body.replace("+15555550100", "+15555550111") });
    expect((await worker.fetch(tampered, testEnv)).status).toBe(401);
    const other = await makeKeys();
    expect((await worker.fetch(await signedRequest(other, "/telnyx/events", body), testEnv)).status).toBe(401);
    expect(telnyx.commands).toHaveLength(0);
  });

  it("answers an incoming call with the assistant attached, with a command_id", async () => {
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("answered_with_assistant");
    expect(telnyx.actions()).toEqual(["answer"]);
    const answer = telnyx.last("answer");
    expect(answer?.callControlId).toBe("v3:cc-1");
    expect(answer?.body.assistant).toEqual({ id: "assistant-test-0000" });
    expect(answer?.body.command_id).toBe("failover-answer-sess-1");
    // The main Worker reads this state too, so it must keep the same shape.
    expect(decodeState(answer?.body.client_state)).toEqual({ c: "v3:cc-1", s: "ai" });
  });

  it("answers plainly and speaks an apology when the assistant answer fails", async () => {
    telnyx.fail = (c) => (c.action === "answer" && c.body.assistant ? 422 : null);
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("apologised");
    expect(telnyx.actions()).toEqual(["answer", "answer", "speak"]);
    const plain = telnyx.commands[1]!;
    expect(plain.body.assistant).toBeUndefined();
    expect(plain.body.command_id).toBe("failover-answer-plain-sess-1");
    const speak = telnyx.last("speak");
    expect(speak?.body.payload).toBe(APOLOGY);
    expect(speak?.body.command_id).toBe("failover-speak-sess-1");
    expect(decodeState(speak?.body.client_state)).toEqual({ c: "v3:cc-1", s: "apology" });
  });

  it("apologises straight away when no assistant id is configured", async () => {
    await send(callEvent("call.initiated", INITIATED), { ...testEnv, ASSISTANT_ID: "" });
    expect(telnyx.actions()).toEqual(["answer", "speak"]);
    expect(telnyx.commands[0]?.body.assistant).toBeUndefined();
  });

  it("does not speak when even the plain answer fails (the call is gone or already answered)", async () => {
    telnyx.fail = () => 422;
    const res = await send(callEvent("call.initiated", INITIATED));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("gave_up");
    expect(telnyx.actions()).toEqual(["answer", "answer"]);
  });

  it("asks Telnyx to deliver again when the plain answer fails in a retryable way", async () => {
    telnyx.fail = () => 503;
    expect((await send(callEvent("call.initiated", INITIATED))).status).toBe(500);
  });

  it("retries the speak once, then hangs up rather than leave silence", async () => {
    telnyx.fail = (c) => (c.action === "answer" && c.body.assistant ? 422 : c.action === "speak" ? 422 : null);
    await send(callEvent("call.initiated", INITIATED));
    expect(telnyx.actions()).toEqual(["answer", "answer", "speak", "speak", "hangup"]);
  });

  it("recovers when the first speak is too early but the retry works", async () => {
    let speaks = 0;
    telnyx.fail = (c) => (c.action === "answer" && c.body.assistant ? 422 : c.action === "speak" && ++speaks === 1 ? 422 : null);
    expect(await (await send(callEvent("call.initiated", INITIATED))).text()).toBe("apologised");
    expect(telnyx.actions()).toEqual(["answer", "answer", "speak", "speak"]);
  });

  it("hangs up when the apology has been spoken", async () => {
    const res = await send(callEvent("call.speak.ended", { client_state: encodeState({ c: "v3:cc-1", s: "apology" }), status: "completed" }));
    expect(await res.text()).toBe("hung_up");
    expect(telnyx.actions()).toEqual(["hangup"]);
    expect(telnyx.last("hangup")?.body.command_id).toBe("failover-hangup-sess-1");
  });

  it("hangs up when the assistant stops, so the caller is not left on an open line", async () => {
    const res = await send(callEvent("call.conversation.ended", { reason: "timeout" }));
    expect(await res.text()).toBe("hung_up");
    expect(telnyx.actions()).toEqual(["hangup"]);
  });

  it("ignores a speak that is not the apology, and every other event, with 200", async () => {
    const events = [
      callEvent("call.speak.ended", { client_state: encodeState({ c: "v3:cc-1", s: "ai" }) }),
      callEvent("call.answered", {}),
      callEvent("call.hangup", {}),
      callEvent("call.recording.saved", {}),
      callEvent("call.conversation.ended", { reason: "transfer" }),
      callEvent("call.initiated", { ...INITIATED, direction: "outgoing" }),
      callEvent("call.initiated", { ...INITIATED, call_control_id: "" }),
    ];
    for (const event of events) expect((await send(event)).status).toBe(200);
    expect(telnyx.commands).toHaveLength(0);
  });

  it("answers 400 for a signed body that is not an event", async () => {
    expect((await send({ hello: "world" })).status).toBe(400);
  });
});

describe("other routes", () => {
  it("serves /health, 404 elsewhere, and only POST on /telnyx/events", async () => {
    expect(await (await worker.fetch(new Request("https://failover.example.test/health"), testEnv)).text()).toBe("ok");
    expect((await worker.fetch(new Request("https://failover.example.test/nope"), testEnv)).status).toBe(404);
    expect((await worker.fetch(new Request("https://failover.example.test/telnyx/events"), testEnv)).status).toBe(405);
  });
});
