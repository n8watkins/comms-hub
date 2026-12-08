import { describe, expect, it } from "vitest";
import { createTelnyxClient, TelnyxCommandError } from "../src/telnyx";

describe("createTelnyxClient", () => {
  it("posts the command with the command_id, the bearer key and a signal", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const client = createTelnyxClient({
      apiKey: "k",
      fetch: (input, init) => {
        seen = { url: typeof input === "string" ? input : "unexpected", init: init ?? {} };
        return Promise.resolve(new Response("{}", { status: 200 }));
      },
    });
    await client.command("v3:abc", "answer", { client_state: "x" }, "cmd-1");
    expect(seen).not.toBeNull();
    const { url, init } = seen as unknown as { url: string; init: RequestInit };
    expect(url).toBe("https://api.telnyx.com/v2/calls/v3%3Aabc/actions/answer");
    expect(JSON.parse(typeof init.body === "string" ? init.body : "")).toEqual({ client_state: "x", command_id: "cmd-1" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("classifies errors as retryable or not and never leaks the key", async () => {
    const respond = (status: number) =>
      createTelnyxClient({ apiKey: "secret-key", fetch: () => Promise.resolve(new Response('{"errors":[{"code":"1","title":"nope"}]}', { status })) });
    for (const [status, retryable] of [[422, false], [404, false], [429, true], [500, true], [503, true]] as const) {
      const error = await respond(status).command("c", "answer", {}, "id").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TelnyxCommandError);
      expect((error as TelnyxCommandError).retryable).toBe(retryable);
      expect((error as TelnyxCommandError).status).toBe(status);
      expect((error as TelnyxCommandError).message).not.toContain("secret-key");
    }
  });

  it("times out a hanging request and reports it as retryable", async () => {
    const client = createTelnyxClient({
      apiKey: "k",
      timeoutMs: 20,
      fetch: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
        }),
    });
    const error = await client.command("c", "answer", {}, "id").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelnyxCommandError);
    expect((error as TelnyxCommandError).retryable).toBe(true);
    expect((error as TelnyxCommandError).status).toBeNull();
  });

  it("dials with the command_id and returns the new leg's ids", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const client = createTelnyxClient({
      apiKey: "k",
      fetch: (input, init) => {
        calls.push({ url: typeof input === "string" ? input : "unexpected", method: init?.method ?? "GET", body: JSON.parse(typeof init?.body === "string" ? init.body : "null") });
        return Promise.resolve(new Response(JSON.stringify({ data: { call_control_id: "v3:new", call_leg_id: "leg", call_session_id: "sess" } }), { status: 200 }));
      },
    });
    expect(await client.dial({ to: "+15555550123" }, "ring-cell-1")).toEqual({ callControlId: "v3:new", callLegId: "leg", callSessionId: "sess" });
    expect(calls).toEqual([{ url: "https://api.telnyx.com/v2/calls", method: "POST", body: { to: "+15555550123", command_id: "ring-cell-1" } }]);
  });

  it("counts a dial answer without a call control id as a failure", async () => {
    const client = createTelnyxClient({ apiKey: "k", fetch: () => Promise.resolve(new Response('{"data":{}}', { status: 200 })) });
    const error = await client.dial({}, "id").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelnyxCommandError);
    expect((error as TelnyxCommandError).retryable).toBe(false);
  });

  it("updates client_state with PUT, and reads whether a call is alive (404 means gone)", async () => {
    const seen: string[] = [];
    const answer = (status: number, body: string) =>
      createTelnyxClient({
        apiKey: "k",
        fetch: (input, init) => {
          seen.push(`${init?.method ?? "GET"} ${typeof input === "string" ? input : "unexpected"}`);
          return Promise.resolve(new Response(body, { status }));
        },
      });
    await answer(200, "{}").updateClientState("v3:a", "c3RhdGU=");
    expect(seen).toEqual(["PUT https://api.telnyx.com/v2/calls/v3%3Aa/actions/client_state_update"]);
    expect(await answer(200, '{"data":{"is_alive":true}}').isAlive("v3:a")).toBe(true);
    expect(await answer(200, '{"data":{"is_alive":false}}').isAlive("v3:a")).toBe(false);
    expect(await answer(404, "{}").isAlive("v3:a")).toBe(false);
    await expect(answer(503, "{}").isAlive("v3:a")).rejects.toBeInstanceOf(TelnyxCommandError);
  });
});
