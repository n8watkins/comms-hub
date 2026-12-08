// Secrets the Worker runs without. They are left out of `secrets.required` in wrangler.jsonc on purpose:
// a listed secret makes every deploy fail until it is set, and each of these switches on a feature that
// is set up later. `wrangler types` only knows the required ones, so these are declared here, once, as
// optional additions to the generated Env. Code reads them with `?.trim()` and treats an empty value as
// missing.
//
// scripts/worker-deploy-with-secrets.mjs sends each one only when it is set in pass, and never removes
// one that is already set on the Worker. Keep its optional list equal to the names below.

interface Env {
  /** Ringing the owner first (ring.ts): the phone app's SIP address, sip:<username>@sip.telnyx.com. */
  APP_SIP_URI?: string;
  /** Ringing the owner first (ring.ts): the owner's cell number, E.164. */
  OWNER_CELL?: string;
  /** Google contacts and calendar (google/): the OAuth client from the Google Cloud console. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Google contacts and calendar: the refresh token shown once by /google/connect. */
  GOOGLE_REFRESH_TOKEN?: string;
}
