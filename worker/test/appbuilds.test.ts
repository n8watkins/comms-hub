// The app update routes (GET /api/app/latest, GET /api/app/download/<versionCode>) and the pure logic of
// scripts/publish-app-build.mjs. Every name and number here is made up.

import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createDevice } from "../src/api/devices";
import { appBuildKey } from "../src/api/appbuilds";
import { assertNewer, buildKey, cleanNotes, insertStatement, parseBadging, planRetention } from "../../scripts/lib/app-build.mjs";
import { makeHarness, type ApiHarness } from "./api-helpers";

let h: ApiHarness;

const SHA = "a".repeat(64);

async function publish(code: number, name: string, opts: { bytes?: number; notes?: string; publishedAt?: string; storeObject?: boolean } = {}): Promise<Uint8Array> {
  const bytes = new Uint8Array(opts.bytes ?? 64).map((_, i) => (i + code) % 251);
  if (opts.storeObject !== false) await env.APP_BUILDS.put(appBuildKey(code), bytes);
  await env.DB.prepare("INSERT INTO app_builds (version_code, version_name, size_bytes, sha256, notes, published_at, r2_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(code, name, bytes.byteLength, SHA, opts.notes ?? "", opts.publishedAt ?? "2026-12-09T20:00:00.000Z", appBuildKey(code))
    .run();
  return bytes;
}

beforeEach(async () => {
  h = await makeHarness();
  const listed = await env.APP_BUILDS.list();
  await Promise.all(listed.objects.map((o) => env.APP_BUILDS.delete(o.key)));
});

describe("authentication", () => {
  it("answers 401 on both routes without a session", async () => {
    await publish(3, "0.1.2");
    expect((await h.raw("/api/app/latest")).status).toBe(401);
    expect((await h.raw("/api/app/download/3")).status).toBe(401);
    expect((await h.device("not-a-real-token", "/api/app/latest")).status).toBe(401);
  });

  it("serves the Hub (Access) and the app (device token) the same answer", async () => {
    await publish(3, "0.1.2");
    const created = await createDevice(env.DB, "Test phone");
    if (!created.ok) throw new Error("device not created");
    const fromHub = await (await h.owner("/api/app/latest")).json();
    const fromApp = await (await h.device(created.token, "/api/app/latest")).json();
    expect(fromApp).toEqual(fromHub);
  });
});

describe("GET /api/app/latest", () => {
  it("answers 404 no_build when nothing is published", async () => {
    const res = await h.owner("/api/app/latest");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "no_build" });
  });

  it("answers the contract's shape for the one build", async () => {
    await publish(3, "0.1.2", { bytes: 10, notes: "Faster ringing.", publishedAt: "2026-12-09T20:00:00.000Z" });
    const res = await h.owner("/api/app/latest");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ versionCode: 3, versionName: "0.1.2", sizeBytes: 10, sha256: SHA, notes: "Faster ringing.", publishedAt: "2026-12-09T20:00:00.000Z" });
  });

  it("answers the newest of several by versionCode, whatever order they were added in", async () => {
    await publish(2, "0.1.1");
    await publish(5, "0.2.0");
    await publish(4, "0.1.9");
    const body = await (await h.owner("/api/app/latest")).json<{ versionCode: number; versionName: string }>();
    expect(body.versionCode).toBe(5);
    expect(body.versionName).toBe("0.2.0");
  });

  it("refuses other methods", async () => {
    expect((await h.owner("/api/app/latest", { method: "POST" })).status).toBe(405);
  });
});

describe("GET /api/app/download/<versionCode>", () => {
  it("streams the APK with the contract's headers", async () => {
    const bytes = await publish(3, "0.1.2", { bytes: 5000 });
    const res = await h.owner("/api/app/download/3");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.android.package-archive");
    expect(res.headers.get("content-length")).toBe("5000");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="comms-hub-0.1.2.apk"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("serves an older build by its code, not only the newest", async () => {
    const old = await publish(2, "0.1.1", { bytes: 100 });
    await publish(3, "0.1.2", { bytes: 200 });
    const res = await h.owner("/api/app/download/2");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="comms-hub-0.1.1.apk"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(old);
  });

  it("answers 404 for an unknown version, a malformed one, and a build whose file is gone", async () => {
    await publish(3, "0.1.2");
    await publish(4, "0.1.3", { storeObject: false });
    for (const path of ["/api/app/download/9", "/api/app/download/abc", "/api/app/download/0", "/api/app/download/03", "/api/app/download/3.5", "/api/app/download/4"]) {
      expect((await h.owner(path)).status, path).toBe(404);
    }
  });

  it("keeps an odd version name out of the filename header", async () => {
    await publish(3, 'x"; y=z');
    const res = await h.owner("/api/app/download/3");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="comms-hub-x___y_z.apk"');
  });

  it("supports a range request so an interrupted download can resume", async () => {
    const bytes = await publish(3, "0.1.2", { bytes: 1000 });
    const res = await h.owner("/api/app/download/3", { headers: { range: "bytes=900-" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 900-999/1000");
    expect(res.headers.get("content-length")).toBe("100");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes.slice(900));
    expect((await h.owner("/api/app/download/3", { headers: { range: "bytes=5000-" } })).status).toBe(416);
  });

  it("answers HEAD with the headers and no body", async () => {
    await publish(3, "0.1.2", { bytes: 77 });
    const res = await h.owner("/api/app/download/3", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("77");
    expect(await res.text()).toBe("");
  });
});

describe("the publish script's logic", () => {
  const BADGING = "package: name='dev.example.commshub' versionCode='3' versionName='0.1.2' platformBuildVersionName='15' compileSdkVersion='36'\nsdkVersion:'29'\n";

  it("reads the package, versionCode and versionName from aapt2's output", () => {
    expect(parseBadging(BADGING)).toEqual({ packageName: "dev.example.commshub", versionCode: 3, versionName: "0.1.2" });
  });

  it("does not mistake platformBuildVersionName for versionName", () => {
    expect(() => parseBadging("package: name='a.b' versionCode='3' platformBuildVersionName='15'\n")).toThrow(/versionName/);
  });

  it("fails clearly on text that is not an APK's, or has an unusable version", () => {
    expect(() => parseBadging("")).toThrow(/does not look like an APK/);
    expect(() => parseBadging("package: name='a.b' versionCode='0' versionName='1'\n")).toThrow(/versionCode/);
    expect(() => parseBadging("package: name='a.b' versionCode='99999999999' versionName='1'\n")).toThrow(/versionCode/);
    expect(() => parseBadging("package: name='a.b' versionCode='1' versionName='1 2'\n")).toThrow(/versionName/);
  });

  it("refuses a versionCode that is not higher than the newest published one", () => {
    expect(() => assertNewer(3, 3)).toThrow(/not higher/);
    expect(() => assertNewer(2, 3)).toThrow(/not higher/);
    expect(() => assertNewer(4, 3)).not.toThrow();
    expect(() => assertNewer(1, null)).not.toThrow();
  });

  it("keeps the newest 3 and lists the rest, whatever order they come in", () => {
    expect(planRetention([1, 2, 3], 4)).toEqual({ keep: [4, 3, 2], remove: [1] });
    expect(planRetention([3, 1, 2], 4)).toEqual({ keep: [4, 3, 2], remove: [1] });
    expect(planRetention([1], 2)).toEqual({ keep: [2, 1], remove: [] });
    expect(planRetention([], 1)).toEqual({ keep: [1], remove: [] });
  });

  it("cleans notes and quotes values safely in the INSERT", () => {
    expect(cleanNotes("  line one\r\nline\u0000 two \u0007 ")).toBe("line one\nline two");
    expect(cleanNotes("x".repeat(900))).toHaveLength(500);
    const sql = insertStatement({ versionCode: 3, versionName: "0.1.2", sizeBytes: 10, sha256: SHA, notes: "it's fine'; DROP TABLE app_builds; --", publishedAt: "2026-12-09T20:00:00.000Z" });
    expect(sql).toContain("'it''s fine''; DROP TABLE app_builds; --'");
    expect(sql).toContain(`'${buildKey(3)}'`);
  });

  it("uses the same R2 key as the Worker", () => {
    expect(buildKey(7)).toBe(appBuildKey(7));
  });

  it("writes rows the routes can serve (the INSERT matches the table)", async () => {
    await env.APP_BUILDS.put(appBuildKey(8), new Uint8Array(4));
    await env.DB.exec(insertStatement({ versionCode: 8, versionName: "1.0.0", sizeBytes: 4, sha256: SHA, notes: "", publishedAt: "2026-12-09T20:00:00.000Z" }));
    expect((await (await h.owner("/api/app/latest")).json<{ versionCode: number }>()).versionCode).toBe(8);
  });
});
