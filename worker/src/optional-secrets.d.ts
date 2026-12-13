// Secrets the Worker runs without. They are left out of `secrets.required` in wrangler.jsonc on purpose:
// a listed secret makes every deploy fail until it is set, and each of these switches on a feature that
// is set up later. `wrangler types` only knows the required ones, so these are declared here, once, as
// optional additions to the generated Env. Code reads them with `?.trim()` and treats an empty value as
// missing.
//
// scripts/worker-deploy-with-secrets.mjs sends each one only when it is set in pass, and never removes
// one that is already set on the Worker. Its optional list must equal the names below: it reads this
// file and refuses to deploy when they differ.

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
  // GOOGLE_CALENDAR_ID (where bookings are written) is also optional as a secret, but it is already typed
  // as a var in the generated Env, so it is not declared again here; the deploy script lists it separately.
  /** Google calendar: comma-separated calendar ids whose busy times all count when offering and holding times. */
  GOOGLE_BUSY_CALENDAR_IDS?: string;
  /** The Hub and its API (access.ts): the Cloudflare Access team, https://<team>.cloudflareaccess.com. */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Hub and its API: the Access application's audience tag. */
  ACCESS_AUD?: string;
  /** The Hub, its API and the Android app's sign-in: the one address that may use them. */
  OWNER_EMAIL?: string;
  /** Calling from the Hub and the Android app (api/calling.ts): the telephony credential they call with. */
  WEBRTC_CREDENTIAL_ID?: string;
  /** The Android app's Google sign-in (google-signin.ts): the web client id, the token's audience. */
  GOOGLE_SERVER_CLIENT_ID?: string;
  /** The Android app's Google sign-in: the Android client id, the token's authorized party. */
  GOOGLE_ANDROID_CLIENT_ID?: string;
  /** The Android app (api/native.ts): the professional number its outgoing calls show, E.164. */
  BUSINESS_NUMBER?: string;
  /** Phone notifications (push/): the Firebase service account JSON key that may send FCM messages. */
  FCM_SERVICE_ACCOUNT?: string;
  /** Texting (texting/): the Telnyx messaging profile texts are sent with. Sending answers 503 without it. */
  TELNYX_MESSAGING_PROFILE_ID?: string;
}
