// A deployment's own line icons (brand/README.md): how a set's files are named, and how /brand serves them.

import { describe, expect, it } from "vitest";
import { apiLine, BUILTIN_DEFAULT_LINE, handleBrandAsset, iconBytes, iconSetFiles, type AssetSource } from "../src/lines";

const ORIGIN = "https://hub.example.test";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

/** Assets that hold one file, and remember what was asked for. */
function assetsWith(path: string, type = "image/png"): AssetSource & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      return Promise.resolve(pathname === path ? new Response(PNG, { headers: { "content-type": type } }) : new Response("not found", { status: 404 }));
    },
  };
}

const get = (file: string, assets?: AssetSource, method = "GET"): Promise<Response> => handleBrandAsset(new Request(`${ORIGIN}/brand/${file}`, { method }), assets);
const bytesOf = async (res: Response): Promise<Uint8Array> => new Uint8Array(await res.arrayBuffer());

describe("iconSetFiles", () => {
  it("names the generic set's own files, and a deployment's set by rule", () => {
    expect(iconSetFiles("default")?.email).toBe("comms-tile-72.png");
    expect(iconSetFiles("my-shop")).toMatchObject({ email: "my-shop-tile-72.png", dark: ["my-shop-tile-24.png", "my-shop-tile-48.png", "my-shop-tile-72.png"] });
  });

  it("refuses a name no set can have", () => {
    for (const bad of ["", "My Shop", "../x", "a/b", "-x", "constructor()", "x".repeat(31)]) expect(iconSetFiles(bad)).toBeNull();
  });

  it("puts the set's tiles on the API's line", () => {
    const line = { ...BUILTIN_DEFAULT_LINE, iconSet: "shop", icon: iconSetFiles("shop") };
    expect(apiLine(line, ORIGIN).icon).toEqual({ x1: `${ORIGIN}/brand/shop-tile-24.png`, x2: `${ORIGIN}/brand/shop-tile-48.png`, x3: `${ORIGIN}/brand/shop-tile-72.png` });
  });
});

describe("GET /brand/<set>-tile-<size>.png", () => {
  it("serves the deployment's own tile from the assets, cached for a day", async () => {
    const res = await get("shop-tile-72.png", assetsWith("/brand/shop-tile-72.png"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(await bytesOf(res)).toEqual(PNG);
  });

  it("answers HEAD without a body", async () => {
    const res = await get("shop-tile-72.png", assetsWith("/brand/shop-tile-72.png"), "HEAD");
    expect(res.headers.get("content-length")).toBe(String(PNG.byteLength));
    expect((await bytesOf(res)).byteLength).toBe(0);
  });

  it("shows the generic tile of the same size, briefly cached, when the file is missing, unreadable or not a PNG", async () => {
    const broken: AssetSource = { fetch: () => Promise.reject(new Error("assets are down")) };
    for (const assets of [undefined, broken, assetsWith("/brand/other-tile-48.png"), assetsWith("/brand/shop-tile-48.png", "text/html")]) {
      const res = await get("shop-tile-48.png", assets);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expect(await bytesOf(res)).toEqual(iconBytes("comms-tile-48.png"));
    }
  });

  it("asks the assets for nothing but tiles, and never for the built-in ones", async () => {
    const assets = assetsWith("/brand/x.png");
    for (const bad of ["x.png", "shop-tile-36.png", "Shop-tile-24.png", "a/shop-tile-24.png", "shop-tile-24.png.map"]) expect((await get(bad, assets)).status).toBe(404);
    expect((await get("shop-tile-24.png", assets, "POST")).status).toBe(404);
    expect((await get("comms-tile-24.png", assets)).headers.get("cache-control")).toContain("immutable");
    expect(assets.asked).toEqual([]);
  });
});
