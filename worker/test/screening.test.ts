import { describe, expect, it } from "vitest";
import { detectSpamFlag, payloadKeys } from "../src/screening";

describe("detectSpamFlag", () => {
  it("is clear for a normal call and when the field is missing", () => {
    expect(detectSpamFlag({ from: "+15555550100", caller_id_name: "Alex Example" })).toEqual({ flagged: false, signal: null });
    expect(detectSpamFlag({})).toEqual({ flagged: false, signal: null });
  });

  it("flags the documented call_screening_result string", () => {
    expect(detectSpamFlag({ call_screening_result: "spam_likely" })).toEqual({ flagged: true, signal: "call_screening_result" });
  });

  it("flags the object form of the result", () => {
    const result = { action: "flag", reputation: "spam_likely", shaken_stir_attestation: "C" };
    expect(detectSpamFlag({ call_screening_result: result }).flagged).toBe(true);
  });

  it("does not flag clean results", () => {
    expect(detectSpamFlag({ call_screening_result: "not_spam" }).flagged).toBe(false);
    expect(detectSpamFlag({ call_screening_result: null }).flagged).toBe(false);
    expect(detectSpamFlag({ call_screening_result: { action: "none", reputation: "clean" } }).flagged).toBe(false);
    expect(detectSpamFlag({ caller_id_name: "Spamela Smith" }).flagged).toBe(false);
  });

  it("uses the SPAM LIKELY caller name as a secondary signal", () => {
    expect(detectSpamFlag({ caller_id_name: "SPAM LIKELY" })).toEqual({ flagged: true, signal: "caller_id_name" });
  });
});

describe("payloadKeys", () => {
  it("returns sorted field names and no values", () => {
    expect(payloadKeys({ b: "secret", a: 1 })).toEqual(["a", "b"]);
  });
});
