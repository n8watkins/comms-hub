// Who is asking: the owner in a browser (Cloudflare Access) or one of the owner's devices (a device
// token). Every /api route goes through `authenticate` first, and nothing is read before it succeeds.
//
// Cross-site request forgery: the Access token reaches the Worker because the browser sends Access's
// cookie on its own, so a browser request that changes something must also prove it came from this
// app's own pages. The browser says so in `Sec-Fetch-Site: same-origin`; older browsers send `Origin`
// instead, which must then be this Worker's own origin. A device token is never sent by a browser on its
// own, so bearer requests need no such check.

import { verifyAccess, type AccessConfig } from "../access";
import { bearerToken, findDevice, type DeviceToken } from "./devices";
import { apiError } from "./http";

export type Caller = { kind: "access"; email: string } | { kind: "device"; device: DeviceToken };

export type AuthOutcome = { ok: true; caller: Caller } | { ok: false; response: Response };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True when an unsafe browser request comes from this app's own origin. */
export function sameOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  const origin = request.headers.get("origin");
  return origin !== null && origin === new URL(request.url).origin;
}

export async function authenticate(
  request: Request,
  deps: { db: D1Database; access: AccessConfig | null; log: (event: string, data?: Record<string, unknown>) => void },
): Promise<AuthOutcome> {
  const token = bearerToken(request);
  if (token) {
    let device: DeviceToken | null = null;
    try {
      device = await findDevice(deps.db, token);
    } catch (error) {
      deps.log("api_auth_error", { message: String(error) });
      return { ok: false, response: apiError(503, "unavailable", "The server could not check your sign-in. Try again in a minute.") };
    }
    if (!device) return { ok: false, response: apiError(401, "unauthorized", "This device token is not valid or was revoked.") };
    return { ok: true, caller: { kind: "device", device } };
  }
  if (request.headers.has("authorization")) {
    return { ok: false, response: apiError(401, "unauthorized", "This token is not valid.") };
  }

  const result = await verifyAccess(request, deps.access);
  if (!result.ok) {
    if (result.reason === "not_configured") deps.log("api_access_not_configured");
    else if (result.reason !== "missing") deps.log("api_access_denied", { reason: result.reason });
    const message =
      result.reason === "expired" ? "Your sign-in has expired. Sign in again." : result.reason === "wrong_user" ? "This account may not use the Hub." : "Sign in to use the Hub.";
    return { ok: false, response: apiError(401, result.reason === "expired" ? "session_expired" : "unauthorized", message) };
  }
  if (!SAFE_METHODS.has(request.method) && !sameOrigin(request)) {
    deps.log("api_csrf_blocked", { method: request.method });
    return { ok: false, response: apiError(403, "cross_site", "This request did not come from the Hub itself, so nothing was changed.") };
  }
  return { ok: true, caller: { kind: "access", email: result.email } };
}
