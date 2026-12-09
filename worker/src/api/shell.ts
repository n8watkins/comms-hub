// Serves the Hub web app (worker/web, built into worker/web/dist) through the Worker.
//
// wrangler.jsonc sends every request to the Worker first except the hashed files under /assets/, which
// Workers Static Assets serves directly. That lets the Worker keep its own routes (Telnyx webhooks,
// signed links, health) exactly as they were, give the app's HTML a strict Content-Security-Policy, and
// answer an unknown path with a real 404 status (the app then draws its own "not found" screen).
//
// The app shell holds no data: everything private comes from /api, which checks the sign-in on every
// request. Cloudflare Access in front of the Hub's hostname asks the owner to sign in before the shell
// loads at all.

/** Paths the app draws itself. Each is answered with index.html. */
/** Keep equal to parseRoute in web/src/lib/router.ts. */
const APP_ROUTES: RegExp[] = [
  /^\/$/,
  /^\/voicemail\/?$/,
  /^\/meetings\/?$/,
  /^\/blocked\/?$/,
  /^\/keypad\/?$/,
  /^\/settings(?:\/(?:line|google|calling|devices|app|display|account))?\/?$/,
  /^\/call\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/?$/,
];

/** Telnyx's WebRTC signaling hosts (the SDK connects to wss://rtc.telnyx.com and regional rtc hosts). */
const TELNYX_CONNECT = "wss://*.telnyx.com https://*.telnyx.com";

export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // React writes a few inline style attributes (progress widths); no inline <style> or script is used.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self' blob:",
  `connect-src 'self' ${TELNYX_CONNECT}`,
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const HTML_HEADERS: Record<string, string> = {
  "content-security-policy": APP_CSP,
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow",
  "strict-transport-security": "max-age=31536000",
  "permissions-policy": "microphone=(self), camera=(), geolocation=(), speaker-selection=(self)",
  "cross-origin-opener-policy": "same-origin",
};

export function isAppRoute(pathname: string): boolean {
  return APP_ROUTES.some((r) => r.test(pathname));
}

function decorate(response: Response, status: number, extra: Record<string, string>): Response {
  const out = new Response(response.body, { status, headers: response.headers });
  for (const [k, v] of Object.entries(extra)) out.headers.set(k, v);
  return out;
}

/** The app's HTML for an app route (200) or any other unknown path (404); static files as they are. */
export async function serveApp(request: Request, assets: Fetcher): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD") {
    // Only the app's own pages exist for a browser; any other method on any other path is simply not here.
    return isAppRoute(url.pathname)
      ? new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" } })
      : new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (!isAppRoute(url.pathname)) {
    const file = await assets.fetch(request);
    if (file.status !== 404) {
      // The service worker and the manifest must be fresh on every visit; the rest may be cached briefly.
      const fresh = url.pathname === "/sw.js" || url.pathname === "/manifest.webmanifest";
      return decorate(file, file.status, {
        "x-content-type-options": "nosniff",
        ...(fresh ? { "cache-control": "no-cache" } : {}),
      });
    }
    await file.body?.cancel();
  }
  const shell = await assets.fetch(new Request(new URL("/", url), { method: request.method, headers: { accept: "text/html" } }));
  if (!shell.ok) return shell;
  return decorate(shell, isAppRoute(url.pathname) ? 200 : 404, HTML_HEADERS);
}
