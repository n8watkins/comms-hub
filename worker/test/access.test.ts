import { describe, expect, it } from "vitest";
import { normalizeTeamDomain, readAccessConfig, verifyAccess } from "../src/access";
import { AUD, OWNER, TEAM, makeAccessKeys } from "./api-helpers";

const settings = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, OWNER_EMAIL: OWNER };

function req(token?: string): Request {
  return new Request("https://hub.example.test/api/session", token ? { headers: { "cf-access-jwt-assertion": token } } : {});
}

describe("team domain", () => {
  it("accepts https origins and bare host names, and only loopback over http", () => {
    expect(normalizeTeamDomain("https://team.cloudflareaccess.com")).toBe("https://team.cloudflareaccess.com");
    expect(normalizeTeamDomain("team.cloudflareaccess.com")).toBe("https://team.cloudflareaccess.com");
    expect(normalizeTeamDomain("https://team.cloudflareaccess.com/")).toBe("https://team.cloudflareaccess.com");
    expect(normalizeTeamDomain("http://team.cloudflareaccess.com")).toBeNull();
    expect(normalizeTeamDomain("http://127.0.0.1:8871")).toBe("http://127.0.0.1:8871");
    expect(normalizeTeamDomain("https://team.cloudflareaccess.com/cdn-cgi/access/certs")).toBeNull();
    expect(normalizeTeamDomain("https://user@team.cloudflareaccess.com")).toBeNull();
    expect(normalizeTeamDomain("")).toBeNull();
    expect(normalizeTeamDomain(undefined)).toBeNull();
  });

  it("needs all three settings", () => {
    expect(readAccessConfig({ ...settings, ACCESS_AUD: "" })).toBeNull();
    expect(readAccessConfig({ ...settings, OWNER_EMAIL: "" })).toBeNull();
    expect(readAccessConfig({ ...settings, ACCESS_TEAM_DOMAIN: "" })).toBeNull();
    expect(readAccessConfig({})).toBeNull();
  });
});

describe("verifyAccess", () => {
  it("accepts the owner's token", async () => {
    const access = await makeAccessKeys();
    const result = await verifyAccess(req(await access.sign()), readAccessConfig(settings, access.keys));
    expect(result).toEqual({ ok: true, email: OWNER });
  });

  it("compares the email without case", async () => {
    const access = await makeAccessKeys();
    const config = readAccessConfig({ ...settings, OWNER_EMAIL: "Owner@Example.TEST" }, access.keys);
    expect((await verifyAccess(req(await access.sign({ email: "OWNER@example.test" })), config)).ok).toBe(true);
  });

  it("refuses everything when not configured, even a valid token", async () => {
    const access = await makeAccessKeys();
    expect(await verifyAccess(req(await access.sign()), readAccessConfig({}, access.keys))).toEqual({ ok: false, reason: "not_configured" });
  });

  it("refuses a missing token", async () => {
    const access = await makeAccessKeys();
    expect(await verifyAccess(req(), readAccessConfig(settings, access.keys))).toEqual({ ok: false, reason: "missing" });
  });

  it("refuses another user, another audience, another issuer, an expired token and another key", async () => {
    const access = await makeAccessKeys();
    const config = readAccessConfig(settings, access.keys);
    expect(await verifyAccess(req(await access.sign({ email: "someone@example.test" })), config)).toEqual({ ok: false, reason: "wrong_user" });
    expect(await verifyAccess(req(await access.sign({ email: undefined })), config)).toEqual({ ok: false, reason: "wrong_user" });
    expect((await verifyAccess(req(await access.sign({}, { audience: "other-aud" })), config)).ok).toBe(false);
    expect((await verifyAccess(req(await access.sign({}, { issuer: "https://evil.cloudflareaccess.com" })), config)).ok).toBe(false);
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect(await verifyAccess(req(await access.sign({}, { expiresIn: past })), config)).toEqual({ ok: false, reason: "expired" });
    const stranger = await makeAccessKeys();
    expect(await verifyAccess(req(await stranger.sign()), config)).toEqual({ ok: false, reason: "invalid" });
    expect(await verifyAccess(req(await stranger.sign({}, { kid: "unknown" })), config)).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses an unsigned token and garbage", async () => {
    const access = await makeAccessKeys();
    const config = readAccessConfig(settings, access.keys);
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const now = Math.floor(Date.now() / 1000);
    const none = `${b64({ alg: "none" })}.${b64({ email: OWNER, aud: AUD, iss: TEAM, iat: now, exp: now + 60 })}.`;
    expect((await verifyAccess(req(none), config)).ok).toBe(false);
    expect((await verifyAccess(req("not-a-token"), config)).ok).toBe(false);
    expect((await verifyAccess(req("x".repeat(9000)), config)).ok).toBe(false);
  });
});
