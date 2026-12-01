import { describe, expect, it } from "vitest";
import { detectSpamFlag, paramNames } from "../src/screening";

const p = (init: Record<string, string>) => new URLSearchParams(init);

describe("detectSpamFlag", () => {
  it("is clear for a normal call", () => {
    expect(detectSpamFlag(p({ From: "+15555550100", To: "+15555550101", CallerName: "Alex Example" }))).toEqual({
      flagged: false,
      signal: null,
    });
  });

  it("flags a SPAM LIKELY caller name under any parameter name", () => {
    expect(detectSpamFlag(p({ From: "+15555550100", CallerName: "SPAM LIKELY" })).flagged).toBe(true);
    expect(detectSpamFlag(p({ FromSipUri: '"SPAM LIKELY" <sip:+15555550100@x>' })).flagged).toBe(true);
    expect(detectSpamFlag(p({ SomethingNew: "spam likely" })).signal).toBe("SomethingNew");
  });

  it("flags the screening result in its documented spellings", () => {
    expect(detectSpamFlag(p({ call_screening_result: "spam_likely" })).flagged).toBe(true);
    expect(detectSpamFlag(p({ CallScreeningResult: "spam_likely" })).flagged).toBe(true);
    expect(detectSpamFlag(p({ "SipHeader_X-Telnyx-Call-Screening": "SPAM LIKELY" })).flagged).toBe(true);
    expect(detectSpamFlag(p({ call_screening_result: '{"action":"flag","reputation":"spam_likely"}' })).flagged).toBe(true);
    expect(detectSpamFlag(p({ CallReputation: "spam" })).flagged).toBe(true);
  });

  it("does not flag a clean screening result", () => {
    expect(detectSpamFlag(p({ call_screening_result: "not_spam" })).flagged).toBe(false);
    expect(detectSpamFlag(p({ CallScreeningResult: "" })).flagged).toBe(false);
    expect(detectSpamFlag(p({ CallerName: "Spamela Smith" })).flagged).toBe(false);
  });
});

describe("paramNames", () => {
  it("returns sorted unique names and no values", () => {
    const names = paramNames(new URLSearchParams("b=2&a=secret&b=3"));
    expect(names).toEqual(["a", "b"]);
  });
});
