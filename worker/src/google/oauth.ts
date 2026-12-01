// The one-time Google consent flow for the owner.
//
//   GET /google/connect/owner/<exp>/<sig>   a signed link (made with LINK_SECRET) redirects to Google
//   GET /google/callback?code=&state=       Google sends the owner back; the code is exchanged and the
//                                           refresh token is shown ONCE on a no-store page
//
// The state is a random value stored in D1 (single use, ten minutes) together with a PKCE verifier,
// and also set as an HttpOnly cookie, so the callback is only accepted in the browser that started the
// flow. The refresh token is never logged and never stored by the Worker; the owner stores it as the
// Worker secret GOOGLE_REFRESH_TOKEN.

import { escapeHtml } from "../emailkit";
import { GOOGLE_PATH, verifyGoogleLink } from "../links";
import { AUTH_URL, GoogleError, exchangeCode } from "./client";
import { page, simplePage } from "./pages";

/** Narrowest scopes that cover the features (see README for the Google documentation behind each). */
export const SCOPES = [
  // Read contacts, and create or update one when the owner presses "Save contact". There is no
  // write-only contacts scope; this one includes reading.
  "https://www.googleapis.com/auth/contacts",
  // Free/busy only: no event details are readable with this scope.
  "https://www.googleapis.com/auth/calendar.freebusy",
  // Create, change and delete events on calendars the owner owns (the holds and confirmed meetings).
  "https://www.googleapis.com/auth/calendar.events.owned",
] as const;

export const CALLBACK_PATH = `${GOOGLE_PATH}/callback`;
const STATE_TTL_MS = 10 * 60 * 1000;
const COOKIE = "g_state";

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(bytes: number): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function challengeFor(verifier: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export type OAuthEnv = Pick<Env, "DB" | "LINK_SECRET" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">;

/** GET on a valid, signed connect link: remember the state and send the owner to Google. */
export async function startConsent(env: OAuthEnv, origin: string, id: string, exp: number, sig: string): Promise<Response> {
  const check = await verifyGoogleLink(env.LINK_SECRET, "connect", id, exp, sig);
  if (check !== "ok") {
    return simplePage(400, "Link not valid", check === "expired" ? "This link has expired. Make a new one. Nothing was changed." : "This link is not valid. Nothing was changed.");
  }
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  if (!clientId || !env.GOOGLE_CLIENT_SECRET?.trim()) {
    return simplePage(503, "Not set up yet", "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set on the Worker. Set them first (see the README), then open the link again.");
  }
  const state = randomToken(24);
  const verifier = randomToken(48);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_states WHERE expires_at < ?1").bind(new Date(now).toISOString()),
    env.DB.prepare("INSERT INTO oauth_states (state, verifier, expires_at) VALUES (?1, ?2, ?3)").bind(state, verifier, new Date(now + STATE_TTL_MS).toISOString()),
  ]);
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${origin}${CALLBACK_PATH}`,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    // Without this Google may not return a refresh token when the owner has consented before.
    prompt: "consent",
    state,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: "S256",
  });
  return new Response(null, {
    status: 302,
    headers: {
      location: `${AUTH_URL}?${query.toString()}`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "set-cookie": `${COOKIE}=${state}; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax`,
    },
  });
}

function cookieValue(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

const clearCookie = `${COOKIE}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;

const COPY_SCRIPT = `
const t=document.getElementById("token");const b=document.getElementById("copy");
b.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(t.value);b.textContent="Copied";}catch{t.focus();t.select();b.textContent="Press and hold to copy";}});
`;

function tokenPage(token: string, missingScopes: string[]): Response {
  const warning =
    missingScopes.length > 0
      ? `<p class="strong">Not everything was allowed. Missing: ${escapeHtml(missingScopes.join(", "))}. Open the connect link again and tick every box on Google's screen.</p>`
      : "";
  const body = `<h1>Google is connected</h1>
${warning}
<p class="strong">This token is shown once. Copy it now.</p>
<textarea id="token" readonly rows="5">${escapeHtml(token)}</textarea>
<button id="copy" type="button">Copy token</button>
<p>Then, on the computer, store it and give it to the Worker:</p>
<pre>pass-env set comms-hub/GOOGLE_REFRESH_TOKEN
pass-env pipe comms-hub/GOOGLE_REFRESH_TOKEN -- npx wrangler secret put GOOGLE_REFRESH_TOKEN</pre>
<p>The first command asks for the token (paste it). If you lose it, open the connect link again for a new one.</p>`;
  return page(200, "Google connected", body, { script: COPY_SCRIPT, headers: { "set-cookie": clearCookie } });
}

export async function finishConsent(
  request: Request,
  env: OAuthEnv,
  origin: string,
  fetchImpl?: typeof fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const failure = (message: string, status = 400): Response => {
    const res = simplePage(status, "Google was not connected", `${message} Nothing was saved. Open the connect link again to retry.`);
    res.headers.append("set-cookie", clearCookie);
    return res;
  };
  const error = url.searchParams.get("error");
  if (error) return failure(error === "access_denied" ? "Access was declined on Google's screen." : "Google reported a problem.");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return failure("The answer from Google was incomplete.");
  const cookie = cookieValue(request, COOKIE);
  if (!cookie || cookie !== state) return failure("This did not start in this browser.");
  // Single use: the row is removed as it is read.
  const row = await env.DB.prepare("DELETE FROM oauth_states WHERE state = ?1 AND expires_at > ?2 RETURNING verifier")
    .bind(state, new Date().toISOString())
    .first<{ verifier: string }>();
  if (!row) return failure("This request expired or was already used.");
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return failure("The Google client is not set on the Worker.", 503);
  try {
    const result = await exchangeCode({
      clientId,
      clientSecret,
      code,
      redirectUri: `${origin}${CALLBACK_PATH}`,
      verifier: row.verifier,
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    if (!result.refreshToken) {
      return failure("Google did not return a refresh token. Remove this app at myaccount.google.com/permissions, then try again.");
    }
    const granted = new Set(result.scope.split(/\s+/));
    return tokenPage(result.refreshToken, SCOPES.filter((s) => !granted.has(s)).map((s) => s.replace("https://www.googleapis.com/auth/", "")));
  } catch (e) {
    // The message never holds a secret or a token (see client.ts).
    console.log(JSON.stringify({ event: "google_consent_failed", message: e instanceof GoogleError ? e.message : "unexpected error" }));
    return failure("Google refused the code.", 502);
  }
}
