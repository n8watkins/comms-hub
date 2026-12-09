// The Android app's own updates: GET /api/app/latest and GET /api/app/download/<versionCode>.
//
// The owner installs the app directly, not from a store, so new builds are kept in the R2 bucket
// APP_BUILDS and described by one row each in app_builds (migration 0013). scripts/publish-app-build.mjs
// adds them. Both routes sit behind the same authentication as the rest of the API (router.ts), so the
// signed-in app and the signed-in Hub can read them and nobody else can.

import { parseRange } from "../callpage";
import { API_SECURITY_HEADERS, apiError, json, methodNotAllowed } from "./http";

interface BuildRow {
  version_code: number;
  version_name: string;
  size_bytes: number;
  sha256: string;
  notes: string;
  published_at: string;
  r2_key: string;
}

export interface AppBuildEnv {
  DB: D1Database;
  APP_BUILDS: R2Bucket;
}

const VERSION_CODE = /^[1-9][0-9]{0,9}$/;
/** A filename-safe version name; the publish script refuses anything else, and this keeps the header safe regardless. */
const SAFE_NAME = /[^0-9A-Za-z.+_-]/g;

export function appBuildKey(versionCode: number): string {
  return `builds/${versionCode}.apk`;
}

function latestBody(row: BuildRow): Record<string, unknown> {
  return {
    versionCode: row.version_code,
    versionName: row.version_name,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    notes: row.notes,
    publishedAt: row.published_at,
  };
}

/** /api/app/latest */
async function latest(request: Request, env: AppBuildEnv): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const row = await env.DB.prepare("SELECT * FROM app_builds ORDER BY version_code DESC LIMIT 1").first<BuildRow>();
  // The contract's own shape: a plain code string, not the {code, message} object the other routes use.
  return row ? json(200, latestBody(row)) : json(404, { error: "no_build" });
}

/** /api/app/download/<versionCode> */
async function download(request: Request, env: AppBuildEnv, code: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
  const missing = (): Response => apiError(404, "no_build", "There is no such build.");
  if (!VERSION_CODE.test(code)) return missing();
  const row = await env.DB.prepare("SELECT * FROM app_builds WHERE version_code = ?1").bind(Number(code)).first<BuildRow>();
  if (!row) return missing();
  const headers = new Headers({
    ...API_SECURITY_HEADERS,
    "content-type": "application/vnd.android.package-archive",
    "content-disposition": `attachment; filename="comms-hub-${row.version_name.replace(SAFE_NAME, "_")}.apk"`,
    "accept-ranges": "bytes",
  });
  const range = parseRange(request.headers.get("range"), row.size_bytes);
  if (range === "bad") {
    headers.set("content-range", `bytes */${row.size_bytes}`);
    return new Response(null, { status: 416, headers });
  }
  const partial = range !== "none";
  const length = partial ? range.length : row.size_bytes;
  headers.set("content-length", String(length));
  if (partial) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size_bytes}`);
  if (request.method === "HEAD") {
    return (await env.APP_BUILDS.head(row.r2_key)) ? new Response(null, { status: partial ? 206 : 200, headers }) : missing();
  }
  const object = await env.APP_BUILDS.get(row.r2_key, partial ? { range } : undefined);
  return object ? new Response(object.body, { status: partial ? 206 : 200, headers }) : missing();
}

export async function handleAppBuilds(request: Request, env: AppBuildEnv, parts: string[]): Promise<Response> {
  if (parts.length === 1 && parts[0] === "latest") return latest(request, env);
  if (parts.length === 2 && parts[0] === "download") return download(request, env, parts[1] ?? "");
  return apiError(404, "not_found", "There is nothing here.");
}
