# Call Worker

A small Cloudflare Worker that sits between Telnyx and the AI receptionist.
It is the first piece of the Comms Hub call-handling layer.

## What it does

The professional number points at a Telnyx Voice API (Call Control) application.
Telnyx sends every call event to this Worker as signed JSON, and the Worker answers by issuing Call Control commands.
If Telnyx's spam screening flagged the call, the Worker answers, speaks a short voicemail greeting, records a message of at most two minutes with a beep, and hangs up.
Every other call is answered with the AI assistant (Hazel) attached.
If the assistant cannot start, the call falls back to the same voicemail, so the caller is never left in silence.
Each call is written to a D1 table with its caller, time, screening result, route, final status, duration, recording and end reason.
After each assistant call, Telnyx posts a summary (an "insight"), and the Worker emails it to the owner once.
After each voicemail, the Worker also emails the owner once, with a link to listen.
Each recording is copied into the owner's own R2 bucket, and each assistant call's transcript is stored.
A private page for each call shows the summary, the transcript and an audio player.
Three guardrails sit around this flow: a manual block list, a daily and monthly spending limit, and a safety net for when this Worker is down.
They are described in the next section.

## Guardrails

On `call.initiated` the Worker checks, in this order:

1. Blocked number: the call is rejected without being answered.
2. Spam flag: voicemail.
3. Spending limit: voicemail, with `fallback_reason` `daily_limit` or `monthly_limit`.
4. Otherwise: the assistant.

### Block list

The table `blocked_numbers` holds E.164 numbers, an optional note and a UTC creation time.
A call from a blocked number gets one command, `POST /calls/{call_control_id}/actions/reject` with `cause` `CALL_REJECTED` (SIP 603 Decline) and a `command_id`.
The call is never answered, so it costs nothing.
It is stored with route `blocked`.
If the reject command fails, the Worker logs it and still answers 200.
Answering 500 would send the event to the failover Worker, which would answer the call.
If D1 cannot be read, the check fails open: the call is handled as if the number were not blocked, and the failure is logged.

Blocking and unblocking happen through signed links.
Every call summary email ends with a "Block this number" link.
The link has four fields: the action (`block` or `unblock`), the number, an expiry (30 days for email links, one day for the "Unblock" button on a result page) and a signature.
The signature is an HMAC-SHA256 over the action, the number and the expiry, made with the secret `LINK_SECRET`.
It is checked in constant time.
Opening the link (GET) only shows a small confirmation page, such as "Block +1... ?" with a button.
Only the button, which sends a POST with the same signed fields, changes the list.
Email scanners that open links therefore cannot block a number.
After a change, the page says plainly what happened and offers the opposite action.
The pages are plain HTML for a phone screen, with no scripts and no outside resources.
They send `Cache-Control: no-store`, a strict Content-Security-Policy (`default-src 'none'`, styles only with a per-response nonce, `form-action 'self'`, `frame-ancestors 'none'`) and `Referrer-Policy: no-referrer`.

To block a number that never called, make a link by hand: `pass-env run -- node scripts/comms-block.mjs block +15555550100 <this Worker's base URL>`.
The script only computes the signature.
It calls no network service.
Use `unblock` instead of `block` to make an unblock link.

### Spending limit

The Worker estimates what assistant calls cost from its own D1 history.
For each call routed to the assistant and answered, billed minutes are the duration rounded up to a whole minute (at least one), times a rate.
A call that is still running counts as one minute.
The duration is measured from the first event of the call to the hangup, so it includes ringing and is a little high, never low.
"Today" and "this month" are in the America/Los_Angeles time zone, including the change between standard and daylight time.
When the estimate for today or this month is already at or over its limit, the next call goes to the voicemail path instead of the assistant.
Calls in progress are not interrupted.
If both limits are exceeded, the reason stored is `monthly_limit`.

The first time a limit is hit in a day (or month), the Worker emails the owner once.
The email names the limit, the estimated amount, the number of assistant calls, and says that callers get voicemail until the period ends.
The email is claimed in D1 first (`limit_alerts`, one row per kind and period), so overlapping calls send exactly one.
If the email fails, the claim is released and the next call tries again.
A claim older than two minutes is treated as abandoned and may be taken again.

The numbers are plain variables in `wrangler.jsonc`, not secrets.
They are text, in US cents.
A missing, negative or non-numeric value falls back to the default.
A limit of `0` is honored and sends every call to voicemail.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ASSISTANT_NAME` | `Hazel` | What the emails and the call page call the assistant ("answered by Hazel", the transcript label). Empty or missing reads "the assistant". |
| `ASSISTANT_CENTS_PER_MINUTE` | `5.7` | Estimated cost of one assistant minute. |
| `DAILY_LIMIT_CENTS` | `300` | Daily limit. |
| `MONTHLY_LIMIT_CENTS` | `2500` | Monthly limit. |

If D1 cannot be read, the check fails open: the call still goes to the assistant, the failure is logged (`db_error`, `limit_check`) and no email is sent.
The estimate is not Telnyx's invoice.
Check the real spending in the Telnyx portal, and adjust the rate if it drifts.

### Deep health check

`GET /health/deep` needs the header `Authorization: Bearer <HEALTH_TOKEN>`.
It returns JSON with `ok` and one boolean per check, and never a secret value.
The checks are `d1`, `migrations` (the guardrail tables exist), `email_binding`, `limits_config` (the three variables are usable numbers) and one entry per required secret (present and not empty).
The status is 200 when everything passes and 503 otherwise.
The failover Worker calls it every five minutes.

### Safety net

If this Worker is down, Telnyx can send the same events to a second, tiny Worker.
It lives in `../failover` and has its own README.

## Emails, call page and recordings

### Summary email

After an assistant call, Telnyx posts the insight (see `../scripts/telnyx-setup-routing.mjs` for its schema).
The email is table-based HTML with inline styles and a plain-text alternative.
Its only image is the line icon, served by this Worker; it loads nothing else.
It reads, top to bottom:

- a status strip: the line chip (icon and name, for example N8 Builds) and the local time, then one panel with what happened in plain words ("Message taken", "Hazel ended the call early", "Caller hung up", "Hit the time limit", "No one spoke") with the call length and the estimated cost;
- the caller's name, then the caller type and organization, then the number;
- "Flagged" on its own line with the flags as pills, most serious first;
- the gist;
- "Next step", with the "Block this number" button inside it when blocking is the advice;
- the facts that were given;
- "Still missing", when following up makes sense (not for a sales pitch, spam or a call to block);
- "Listen" and "Read transcript" side by side, each offered only when the call has a recording or a transcript, and landing on that section of the call page;
- "Block this number" as a quiet link, when it is not already the main action.

"Hazel ended the call early" has a red panel so it stands out.
The one filled button is Block (red) on a call the owner will probably block, and Read transcript (blue) otherwise; Listen is the filled one on a voicemail.
The colors, type sizes and radii come from `src/tokens.ts`, shared with the call page; `test/tokens.test.ts` checks every text color against WCAG AA.
The subject is `<Caller type>: <Name> (<Organization>) <very short gist>`, cut at a word boundary to about 70 characters.
It starts with "Possible spam: " only when the summary says `is_spam` is true.
A call where the caller said nothing gets "No message: silent call from <number>" and "Nothing to do".
The facts table depends on the caller type.
For a recruiter it has role, hiring company, where, type, pay, good times and how to reach them.
For anyone else it has what they want, good times and how to reach them.
A row the caller did not give is left out, and with no rows at all there is no table.
The cost is the billed minutes (the length rounded up, at least one) times `ASSISTANT_CENTS_PER_MINUTE`.
Summaries stored before the richer schema (fields `company`, `reason` and the old caller types) are still read and shown.
Every field is untrusted text: links are removed, text is cut to a safe length and HTML is escaped, and the only links in an email are the ones this Worker signs.

### Lines and the line icon

The line a call came in on is found from the number that was called (`calls.to_number`) in `src/lines.ts`.
Any number not listed in `LINE_BY_NUMBER` is N8 Builds; a second line (TechForPros) is an entry in `LINES` plus its number in `LINE_BY_NUMBER`.
The icon is a 20 px chip image, served by this Worker at `/brand/n8builds-20.png` and `/brand/n8builds-40.png` (public, cached for a year).
Emails use the 40 px file drawn at 20 px, because Gmail does not support `srcset`; Gmail fetches it through its image proxy.
When images are off, the chip keeps its navy color and the name "N8 Builds", so the line is still clear.

### Voicemail email

When `call.recording.saved` arrives for a call on the voicemail route, the Worker emails the owner once.
It opens with the same status strip as the summary email, where the outcome says why the caller got voicemail ("Voicemail: daily spending limit reached", "Voicemail: flagged as likely spam", "Voicemail: Hazel could not start"), with the length of the message.
Then the caller id name and number, a "What they said" block, "Listen" (the main action) and the quiet "Block this number" link.
"What they said" comes from `composeVoicemailEmail`'s `voicemailTranscript` input: `{ status: "ready", text }` shows the words and adds "Read transcript"; `{ status: "pending" }` says the transcript is not ready yet and to listen instead; no value shows no block.
Nothing supplies a transcript yet; speech to text for voicemail is a follow-up.
Nothing is sent when the recording is shorter than two seconds, or when a voicemail call ends without a recording.
The email is claimed in D1 first (`calls.voicemail_claimed_at`, then `voicemail_emailed_at`), so repeated or overlapping events send exactly one.
The send runs after the event was answered (`ctx.waitUntil`), with one retry.
If both attempts fail, the claim is released and the failure is logged (`voicemail_email_failed`).
The event itself is still answered 200, because a 5xx would also send it to the failover Worker.

### Call page

`GET /calls/<session id>/<expiry>/<signature>` shows one call in the same order and words as the email: the status strip, who called, flags, the gist and the next step (with Block inside it when blocking is the advice); then the recording (`#recording`), the details, and the whole transcript as a conversation (`#transcript`, Hazel and Caller, with times relative to the start of the call), or "What they said" for a voicemail.
Sections that have nothing to show are left out, and the section an email button points to is outlined when the page opens on it.
The block button is the existing signed confirmation page (`/blocklist`), so opening it changes nothing by itself.
The link is signed like the block links: HMAC-SHA256 with `LINK_SECRET` over `view`, the call session id and the expiry.
Links in emails last 30 days.
A wrong, expired or tampered link, a link for a call that does not exist, and any other method than GET or HEAD all get the same plain 403, so the page never says whether a call exists.
The page sends `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex` and a Content-Security-Policy with a per-response nonce (`default-src 'none'`, `style-src 'nonce-...'`, `img-src 'self'`, `media-src 'self'`, `frame-ancestors 'none'`).
It has no scripts and loads nothing from outside (the line icon comes from this Worker), and works in light and dark.
`GET /audio/<session id>/<expiry>/<signature>` serves the recording from R2 for the player.
It uses its own `audio` signature and a six hour expiry, which the page creates when it is opened.
It answers range requests (206, 416) so that a phone can seek.
The bucket is never public.

### Transcripts

`call.conversation.ended` carries `messages` (role, content, timestamp).
They are stored in `transcript_messages`, one row per message, keyed by the call session id and the message's position, so a repeat changes nothing.
Roles are shown as Hazel (`assistant`) and Caller (`user`).
System and tool messages are not shown.

### Recordings in R2

When `call.recording.saved` arrives, the Worker answers the event and then, in the background, copies the audio into the R2 bucket bound as `RECORDINGS`.
The key is `recordings/<call session id>.mp3` (`.wav` for wav).
`call_recordings` records the recording id, key, size, content type, the number of tries and the last error.
The links in the event (`recording_urls`, then `public_recording_urls`) are tried first.
If none works, the Worker asks the API (`GET /v2/recordings/{recording_id}`) for the download URL and fetches that.
A copy that is already stored is skipped.
If every try fails, the event is still answered 200 and the failure is stored.
The next time the call page is opened, a missing copy is tried again through the API (at most every five minutes, ten tries in all), and the page says "still being saved".

### Retention

Audio is kept for 90 days by an R2 lifecycle rule on the prefix `recordings/`.
Transcripts, summaries and call rows are kept.
After 90 days the call page shows the transcript and says there is no recording.
The reviewer creates the rule once (the Worker never does):

```sh
npx wrangler r2 bucket lifecycle add comms-hub-recordings expire-recordings-90d recordings/ --expire-days 90
```

Check it with `npx wrangler r2 bucket lifecycle list comms-hub-recordings`.

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | Returns `ok`. No data, no authentication. |
| `GET /health/deep` | Authenticated check of D1, migrations and configuration. See above. |
| `GET /blocklist`, `POST /blocklist` | Signed block and unblock links. GET shows a confirmation page, POST changes the list. |
| `GET /calls/<id>/<exp>/<sig>` | The private page for one call. Signed link only, otherwise 403. |
| `GET /audio/<id>/<exp>/<sig>` | The recording of one call, with range requests. Signed link only. |
| `GET /brand/<file>` | The line icons used in the emails and on the call page. Public, cached. |
| `POST /telnyx/events` | The application's webhook URL. All Call Control events arrive here. |
| `POST /telnyx/insight` | Insight webhook. Stores the summary and emails it once. |
| `/api/...` | The owner API (JSON). Cloudflare Access or a device token. See "Owner API and the Hub". |
| Every other path | The Hub web app (`web/`), served as static assets. Unknown paths answer 404. |

## Owner API and the Hub

The Hub is the owner's signed-in home: calls, voicemail, transcripts, the block list, line status, and calling from the browser.
It is one web app (`web/`) on top of one JSON API (`src/api/`), and the Android app is meant to use the same API.
The history lives only on the server, so every client shows the same calls; a client never keeps its own history.
The emailed call page (`/calls/<signed link>`) stays as it is.

### Authentication

Every `/api` request is authenticated before anything is read, in `src/api/auth.ts`.
There are two ways in, and no other.

1. Cloudflare Access, for the browser.
   Access sits in front of the Hub's hostname and adds the header `Cf-Access-Jwt-Assertion` to every request after the owner signs in.
   The Worker verifies it on every request (`src/access.ts`): an RS256 signature against the team's keys at `<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` (cached, refreshed for an unknown key id), the issuer, the audience `ACCESS_AUD`, the expiry with one minute of tolerance, and the `email` claim, which must equal `OWNER_EMAIL` (case does not matter).
   The keys are never taken from the token.
   Until all three settings are present, everyone gets 401.
2. A device token, for the Android app.
   The header is `Authorization: Bearer chd_<43 characters>`.
   A token is 32 random bytes, shown once, and stored only as its SHA-256 hash (`device_tokens`, migration 0007).
   It is created in one of two ways: by the app's Google sign-in (below), or from a signed-in browser session (Settings, Devices).
   Revoking deletes the row, so the next request with it gets 401.
   A device token cannot create device tokens, and can revoke only itself.

### Google sign-in for the Android app

The app signs in with the owner's Google account, the same account the browser uses through Access, and never asks for a Telnyx credential.

1. The app runs Credential Manager's "Sign in with Google" and gets a Google ID token issued for `GOOGLE_SERVER_CLIENT_ID`.
2. It sends `POST /api/auth/google` with `{idToken, deviceName}`, once.
3. The Worker checks the token in `src/google.ts`: an RS256 signature against Google's keys at `https://www.googleapis.com/oauth2/v3/certs` (cached, refreshed for an unknown key id), the issuer `accounts.google.com` or `https://accounts.google.com`, the audience `GOOGLE_SERVER_CLIENT_ID`, the authorized party (`azp`) `GOOGLE_ANDROID_CLIENT_ID`, the expiry with one minute of tolerance, `email_verified`, and the email, which must equal `OWNER_EMAIL`.
   The owner check is the browser's own (`readOwnerEmail` and `isOwnerEmail` in `src/access.ts`), so both apps follow one identity rule.
4. When it passes, the Worker creates a device token named after the phone and answers `{session: {token, device: {id, name}}, account: {email}, businessNumber, assistantName, calling: {configured}}`.
   The app keeps the token in its Keystore-encrypted storage.
5. Whenever the app needs to register with Telnyx (opening, coming back online, woken by a call push, declining a pushed call), it asks `POST /api/calling/token` with its device token for a Telnyx login token (valid 24 hours) and logs the Telnyx SDK in with it.
   It may keep that login token until shortly before it expires; it never holds the SIP password.
6. Sign-out in the app calls `DELETE /api/devices/<its id>`, which deletes the session at once.
   The owner can also remove the phone from the Hub (Settings, Devices).

What keeps this path from weakening the browser's:

- A different issuer and audience: an Access token, or a Google token issued to any other site or app, is refused, and so is a token for the right audience from another Android client (`azp`).
- No cookies: the route never reads or sets one, and it answers 403 `native_only` to a request that carries a `Cookie`, an `Origin` (every browser sends one with a POST) or an Access token.
- A rate limit of 10 attempts a minute per client address (`AUTH_LIMITER`, a Workers Rate Limiting binding in `wrangler.jsonc`), checked before the body is read; over it the answer is 429 `rate_limited` with `Retry-After: 60`.
- The same cap as every device token: at most 20.
- Until `GOOGLE_SERVER_CLIENT_ID`, `GOOGLE_ANDROID_CLIENT_ID` and `OWNER_EMAIL` are all set, and the two client ids differ, the route answers 503 `sign_in_not_configured`.

Google's Android sign-in puts the "Web application" client id that the app names as its server client id in `aud`, and the Android client id in `azp`.
That is why the Worker needs a client of each type (the README in `android/` lists the steps).
If the first real sign-in is refused with the log line `native_sign_in_denied` and `reason: "wrong_client"`, compare the token's `azp` with `GOOGLE_ANDROID_CLIENT_ID`.

Writes from the browser (`POST`, `DELETE`) must also come from the Hub's own pages, because the browser sends Access's cookie on its own.
The Worker requires `Sec-Fetch-Site: same-origin`, or, from a browser that does not send it, an `Origin` equal to its own origin; anything else gets 403 `cross_site`.
Bearer requests need no such check, because a browser never adds that header by itself.

Every API response has `Cache-Control: no-store`, no CORS headers, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a Content-Security-Policy of `default-src 'none'` and `Strict-Transport-Security`.
The app's HTML has its own strict policy (`src/api/shell.ts`): scripts and styles only from the Worker itself, connections only to itself and Telnyx's signaling hosts (`wss://*.telnyx.com`), no frames.

Errors are JSON: `{"error": {"code": "...", "message": "..."}}`, with a stable code and one plain sentence.
Codes include `unauthorized`, `session_expired`, `cross_site`, `not_found`, `bad_filter`, `bad_cursor`, `bad_number`, `calling_not_configured`, `calling_unavailable`, `web_session_required`, `too_many_devices` and `server_error`.
The app's sign-in adds `native_only`, `rate_limited`, `sign_in_not_configured`, `google_token_invalid`, `google_token_expired`, `not_allowed` and `unavailable`.

### Routes

| Route | Answer |
| --- | --- |
| `POST /api/auth/google` | The Android app's sign-in, the one route that needs no session. Body `{idToken, deviceName?}`. 201 with a new device token; see "Google sign-in for the Android app". |
| `GET /api/session` | `{signedInAs, assistantName, calling: {configured}, businessNumber}`. `signedInAs` is `{kind: "access", email}` or `{kind: "device", id, name}`. `businessNumber` is `BUSINESS_NUMBER` in E.164, or null. |
| `GET /api/calls?filter=&cursor=&limit=` | `{calls: CallListItem[], nextCursor}`, newest first, 30 per page by default (at most 100). |
| `GET /api/calls/<id>` | `{call: CallDetail}`, or 404. |
| `GET`, `HEAD /api/calls/<id>/audio` | The recording from R2, with range requests (206, 416). 404 when there is none. |
| `GET /api/blocked` | `{blocked: [{number, note, createdAt, lastCallAt, calls}]}`. |
| `POST /api/blocked` | Body `{number, note?}`. 201 when added, 200 when it was already blocked. The number may be typed as people write it; it is stored as E.164. |
| `DELETE /api/blocked/<E.164, URL-encoded>` | 204, or 404 when it was not blocked. |
| `GET /api/status` | `{status: LineStatus}`. Read-only. |
| `POST /api/calling/token` | `{token, expiresAt}`: a Telnyx WebRTC login token. 503 `calling_not_configured` without a credential. |
| `GET /api/devices` | `{devices: [{id, name, prefix, createdAt, lastUsedAt, current}]}`. |
| `POST /api/devices` | Body `{name}`. 201 `{device, token}`; the token is never shown again. Browser session only. |
| `DELETE /api/devices/<id>` | 204. |

Filters: `all`, `missed` (the voicemail route, with or without a message), `voicemail` (with a recording), `assistant`, `human` (answered by the owner, once the human-first routing is deployed), `blocked`, `flagged` (any flag in `insight_flags`).
The cursor is opaque; it encodes the last row's time and id, so pages never repeat or skip a call.

A `CallListItem` has: `id`, `from` (E.164), `callerIdName`, `name` (the name the caller gave, else the caller id name), `organization`, `callerType` and `callerTypeLabel`, `gist`, `startedAt`, `durationSecs`, `route`, `kind` (`assistant`, `human`, `voicemail`, `missed` or `blocked`), `fallbackReason`, `flags` (`[{code, label}]`, empty when there are none), `isSpam`, `audio` (`ready`, `saving` or `none`) and `recordingSecs`.
A `CallDetail` adds `to`, `answeredAt`, `screening`, `endedBy`, `summary` (`{gist, nextStep, facts: [{label, value}], missing, blockFirst}` or null), `transcript` (`[{role: "assistant" | "caller" | "other", text, at}]`, without system and tool messages) and `blocked` (whether the number is blocked now).
Every text field is the caller's or a model's words, cleaned as in the emails; clients must show it as text, never as HTML.
When a detail is opened for a call whose recording copy failed, the copy is retried in the background, as the call page does.

`LineStatus` has `worker` (`versionId`, `versionTag`, `deployedAt`, from the version metadata binding), `telnyx` (`lastEventAt`, `seenRecently` for an event within 24 hours), `spend` (`today` and `month` with calls, minutes, cents, limit and `over`, and `limitReached`), `ringing` (`mode`, `quietStart`, `quietEnd`, `doNotDisturb`, each null when this version has no such setting) and `calling.configured`.

### How the Android app should use it

1. The owner signs in with Google in the app (see "Google sign-in for the Android app"), and the app gets its device token from `POST /api/auth/google`.
   The app keeps it in Android's encrypted storage and sends it as `Authorization: Bearer ...`.
2. The app talks to a hostname that is not behind Access (the Worker's workers.dev address, or a second hostname without an Access application), because Access would stop a request that has no Access session before it reaches the Worker.
   The Worker's own checks protect the API on every hostname.
3. It reads the same routes as the web app: `/api/calls` with filters and cursors, `/api/calls/<id>`, the audio route, `/api/blocked`, `/api/status`.
   It refreshes the list when it opens, when it returns to the foreground and after every call; it never keeps a history of its own beyond a cache for offline display.
4. For calling it asks `POST /api/calling/token` and logs the Telnyx Android SDK in with that token (`TokenConfig`, which SDK 3.8.3 accepts for normal, push and decline-push logins).
   Outgoing calls show `businessNumber` from the sign-in answer or `/api/session`.
5. On sign-out it calls `DELETE /api/devices/<its own id>` (from `/api/session`), which revokes its token.
6. A 401 means the token was revoked: the app forgets it and asks for a new one.

### Setting up Cloudflare Access (run later, by the operator)

These steps change the Cloudflare account, so the reviewer runs them.
Agents never create Access applications.

1. Give the Hub its own hostname on a zone in the account, for example `hub.<your domain>`: in the Worker's settings, Domains and Routes, add a Custom Domain (or add `"routes": [{"pattern": "hub.<your domain>", "custom_domain": true}]` to `wrangler.jsonc` and deploy).
   The workers.dev address stays as it is: Telnyx's webhooks, the signed email links and the Android app use it.
2. In the Cloudflare dashboard, go to Zero Trust, Access controls, Applications, and add a self-hosted application for exactly that hostname.
3. Add one policy: action Allow, include Emails, the owner's address.
   Nothing else.
4. Choose the identity provider (the one-time PIN by email works without any setup).
5. Open the application again, and under Additional settings copy the Application Audience (AUD) tag.
   Cloudflare: "Cloudflare Access assigns a unique AUD tag to each application", and it "will never change unless you delete or recreate the Access application".
6. The team domain is `https://<your team name>.cloudflareaccess.com` (Zero Trust, Settings, Custom Pages, or the address of the Access login page).
7. Store the three values in pass and send them to the Worker as secrets (they are secrets only because the repository is public; the code reads them like variables):

   ```sh
   pass-env set comms-hub/ACCESS_TEAM_DOMAIN
   pass-env set comms-hub/ACCESS_AUD
   pass-env set comms-hub/OWNER_EMAIL
   cd worker
   pass-env pipe comms-hub/ACCESS_TEAM_DOMAIN -- npx wrangler secret put ACCESS_TEAM_DOMAIN
   pass-env pipe comms-hub/ACCESS_AUD -- npx wrangler secret put ACCESS_AUD
   pass-env pipe comms-hub/OWNER_EMAIL -- npx wrangler secret put OWNER_EMAIL
   ```

   They are optional (not in `secrets.required`), so deploys of the call flow keep working before Access is set up; until then the Hub shows its signed-out screen and the API answers 401.
8. Optionally add a second Access application on the workers.dev address with a Bypass policy for `/telnyx/*`, `/health*`, `/calls/*`, `/audio/*` and `/blocklist`, and Allow for the rest, if the workers.dev address should also be closed to browsers; the API is protected either way.

Sign-out in the Hub goes to `/cdn-cgi/access/logout`, which Cloudflare documents as ending the Access session ("Access will immediately clear the authorization cookie").
When the session ends while the Hub is open, Access answers API calls with a redirect to its login page; the app treats that as signed out and shows a "Sign in" button that reloads the page through Access.

### Browser calling and the Telnyx side

The browser registers with Telnyx while the Hub is open, using the official SDK `@telnyx/webrtc` (version 2.28.2, MIT).
It never holds a SIP password: it asks the Worker for a login token, and the Worker asks Telnyx.
Telnyx documents the endpoint as `POST /v2/telephony_credentials/{id}/token` with the API key, answering 201 with the token as plain text (OpenAPI `CreateTelephonyCredentialToken`), and says "For API-minted tokens, the token is valid for 24 hours" and to pass it to the SDK "as `login_token`" ([JWT authentication](https://developers.telnyx.com/docs/voice/webrtc/auth/jwt)).
The app renews the token 30 minutes before it expires, and when the SDK warns `TOKEN_EXPIRING_SOON` (34001).
Telnyx's page describes `client.updateToken(newToken)`, but version 2.28.2 does not ship it, so the app reconnects with a fresh token while no call is in progress, and uses `updateToken` only if a later version has it.

Which credential: the telephony credential that the human-first routing lane creates ("N8 Builds Phone App", on the credential connection "N8 Builds App", see `scripts/telnyx-setup-calling.mjs` on `feat/ring-human-first`).
Its id is the secret `WEBRTC_CREDENTIAL_ID`:

```sh
pass-env set comms-hub/WEBRTC_CREDENTIAL_ID
cd worker && pass-env pipe comms-hub/WEBRTC_CREDENTIAL_ID -- npx wrangler secret put WEBRTC_CREDENTIAL_ID
```

Without it, `POST /api/calling/token` answers 503 `calling_not_configured`, and the Hub shows calling as "not set up yet" while everything else works.

How an inbound call reaches the browser: the human-first routing dials `APP_SIP_URI`, which is `sip:<that credential's sip_username>@sip.telnyx.com`, and bridges the caller when it is answered.
A browser registered with a login token for the same credential receives that call as an inbound call; the Hub shows its incoming-call sheet with Answer and Decline.
So the two lanes meet at one value: `APP_SIP_URI` names the credential whose id is `WEBRTC_CREDENTIAL_ID`.

Outbound calls from the dial pad and "Call back" go out through the same credential connection and its outbound voice profile.
Set the connection's caller id to the professional number (the credential connection's `outbound.ani_override`, with `ani_override_type` `always`; OpenAPI: "Set a phone number as the ani_override value to override caller id number on outbound calls"), so the person called sees the line.
The app does not send a caller number of its own.

The browser's rules, as the app explains them on screen: a page may only play sound after the person has clicked, tapped or pressed a key on it, so the ringtone is silent until the first interaction (the incoming sheet says so); the microphone is asked for on the first call, after a plain sentence about why.
Hold uses the SDK's `hold()` and `unhold()`; the microphone and speaker pickers use `setAudioInDevice` and the audio element's `setSinkId` (not in Safari, where the system speaker is used).

### The web app

`web/` is Vite, React and TypeScript, with hand-written CSS on design tokens (light and dark, checked for 4.5:1 contrast by a test) and the Recursive font bundled.
Recursive is Copyright 2019 The Recursive Project Authors and licensed under the SIL Open Font License 1.1; the license text ships next to it in `web/LICENSES/Recursive-OFL.txt`.
Dependencies are pinned: `react` and `react-dom` 19.3.1 (MIT), `@telnyx/webrtc` 2.28.2 (MIT); for building and testing, Vite 8.4.0, Vitest 4.1.12, Testing Library, Playwright 1.65.1 and `vite-plugin-singlefile` 2.3.4 (all MIT or Apache-2.0).
The Worker gains one dependency, `jose` 6.2.17 (MIT), for the Access token check.
`wrangler.jsonc` builds the app before every `wrangler dev` and `wrangler deploy` (`build.command`), and serves `web/dist` through Workers Static Assets with `run_worker_first` set for every path except `/assets/*`, so the Worker's own routes keep working and the app's HTML gets its security headers.
The app is installable (manifest, icons, a service worker that never caches `/api`), keeps the last call list on the device for offline display (cleared on sign-out), and refreshes from the server on focus, every minute while visible and after every call.

Run its checks:

```sh
cd worker/web
npm ci
npm test            # unit and screen tests (Vitest, Testing Library)
npm run typecheck
npm run lint
npm run e2e         # Playwright, headless, against the real Worker on 127.0.0.1:8862
```

`npm run e2e` builds the preview, then starts `e2e/server.mjs`: a fresh local D1 and R2 (in `web/.e2e`), the fictional dataset (`scripts/dataset.mjs`), a local stand-in for Access (its own key pair, served on 127.0.0.1:8871, so the real signature check runs), and `wrangler dev`.
Nothing in it reaches Cloudflare or Telnyx.
`npm run build:preview` makes the single-file preview (`dist-preview/index.html`): the same app with the recorded API answers in `src/preview/fixtures.json` (made by `node scripts/capture.mjs` against the local Worker) and simulated calling.
It is a fragment for a host page that wraps it (no doctype, html, head or body, no charset or viewport tags), titled "Comms Hub Preview".
Its address carries only plain hash names (`#calls`, `#calls-flagged`, `#call-<id>`, `#voicemail`, `#blocked`, `#keypad`), because its host passes nothing else; the settings dialog is not kept in the address there.
Playwright runs on a phone, a phone held sideways (844 by 390) and a desktop; `e2e/preview.spec.ts` checks the preview itself.

### Deploying the Hub

1. Apply the migration (0007 only adds `device_tokens`): `npx wrangler d1 migrations apply comms-hub-calls --remote`.
2. Install the app's packages once: `npm --prefix web ci`.
3. Deploy as before: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs` (or `npx wrangler deploy`); the app is built first.
4. Check that `curl <workers.dev url>/health` prints `ok` and `curl -i <workers.dev url>/api/calls` answers 401.
5. Set up Access as above, then the four optional secrets.

### Test with real accounts

- Open the Hub's hostname on the phone: Access asks for the sign-in, then the calls appear, the same as in the emails.
  Open it from another browser profile signed in as someone else: Access refuses; the workers.dev address shows the signed-out screen and its `/api/calls` answers 401.
- Play a voicemail and drag the scrubber: it seeks (range requests).
- Block a number from a call, call from that phone: the call is rejected; press Undo or Unblock and call again: it rings through.
  The same number shows on the block list and in the email links' pages.
- Create a device token, then `curl -H "Authorization: Bearer <token>" <workers.dev url>/api/session` answers with the device; revoke it and the same request answers 401.
- With `WEBRTC_CREDENTIAL_ID` unset, the Keypad says calling is not set up yet.
  Set it and reload: the line chip says Ready.
- With the human-first routing on (`RING_MODE` `app` or `app_then_cell`), call the line with the Hub open: the incoming sheet appears; tap the page once first so the ringtone plays; Answer, talk, mute, use the keypad (an IVR on a test number shows the tones work), hang up; the call appears in the list from the server.
- Dial a test number from the keypad: the person called sees the professional number.
- Leave the Hub open over a day: calling stays Ready (the token is renewed).
- Sign out from the account menu: Access asks to sign in again.

### Not settled

- Whether a browser and the Android app may register with the same telephony credential at once, and which one rings; Telnyx's docs do not say.
  If not, give each its own credential and ring both.
- Whether the Telnyx Android SDK accepts the same login token.
- Whether calls placed from the browser through the credential connection send Call Control events to this Worker.
  Today the Worker stores incoming calls only (`events.ts`), so a call placed from the Hub does not appear in the history yet; the events lane should store outgoing legs.
  The Hub already refreshes the list after every call, so they appear as soon as the server has them.
- The exact signaling hosts of the SDK beyond `rtc.telnyx.com`; the policy allows `wss://*.telnyx.com`.

## Call flow

State between events travels in `client_state` (base64 JSON with the call control id and the step), so the flow also works while D1 is down.

| Event | What the Worker does |
| --- | --- |
| `call.initiated` (incoming) | Stores the call. Blocked number: `reject`, nothing else. Spam-flagged or over a spending limit: `answer` (voicemail). Otherwise: `answer` with `assistant.id`. |
| `call.answered` | Voicemail step only: `speak` the greeting. |
| `call.speak.ended` | Voicemail step only, and only if the greeting completed: `record_start` (mp3, single channel, beep, 120 seconds). |
| `call.recording.saved` | Stores the recording link and length, then `hangup`. Then, in the background, copies the audio to R2, and for a voicemail emails the owner. |
| `call.conversation.start_failed` | Marks the call as voicemail (with the reason) and speaks the greeting. |
| `call.conversation.created` / `.ended` | Stores the conversation id and why it ended. On `.ended` it also stores the transcript. |
| `call.hangup` | Stores the final status, duration and hangup cause. |
| `call.speak.ended` after the failover Worker's apology | `hangup`. |

Every command carries a `command_id`, such as `answer-<session id>`, so a repeated event cannot repeat a command.
Telnyx only guarantees that for 60 seconds, so a redelivery much later could repeat a harmless command.
A failing command makes the route answer 500, so Telnyx redelivers the event.
Other 4xx command errors that mean the call is already gone are ignored for `hangup` only.

## Authentication

Telnyx signs Voice API webhooks and insight webhooks with Ed25519.
The headers are `telnyx-signature-ed25519` and `telnyx-timestamp`.
The signed message is the timestamp, a pipe, and the raw body.
The public key is shown in the Telnyx Mission Control Portal.
Timestamps more than five minutes away from now are rejected.
Both routes require a valid signature.
There is no token or other way in.

## Spam flag detection

Telnyx documents `call_screening_result: "spam_likely"` on the `call.initiated` event (a support article also shows an object form).
The caller name "SPAM LIKELY" is checked as a secondary signal.
A missing field means not flagged.
The logic is in `src/screening.ts`.

## Data

D1 database `comms-hub-calls`, schema in `migrations/0001_init.sql` and `migrations/0002_guardrails.sql`.
Migration 0001 is already applied to the live database and is never edited.
Migration 0002 adds `blocked_numbers` and `limit_alerts`, and rebuilds `calls` (same columns and rows) so that `route` may also be `blocked`.
Times are UTC ISO-8601 strings.
Phone numbers are E.164.
The `calls` table has one row per call, keyed by the Telnyx call session id.
Events can arrive in any order, so any event may create the row, and a later event only fills what is missing.
The status only moves forward (initiated, answered, completed).
The `events` table lists every handled event by Telnyx's event id.
A redelivered event is skipped, and an event is recorded only after it was handled, so a failed one is retried.
It also keeps the sorted names (never the values) of each event's payload fields, so the first real calls show exactly what Telnyx sends.
The `insights` table has one row per conversation and records whether the email was sent.
A repeated insight delivery never sends a second email.
An insight is matched to its call by call session id, call control id or conversation id.
If none match, the most recent assistant call from the last three hours without a summary is used, and the email says the match is by time.

The migration `migrations/0003_transcripts_recordings.sql` adds `transcript_messages` and `call_recordings`, and three columns on `calls`: `caller_name` (the caller id name from `call.initiated`), `voicemail_claimed_at` and `voicemail_emailed_at`.
It only adds to the schema.

## Secrets and variables

The secrets are Worker secrets.
None of them are committed.
Their names are listed in `wrangler.jsonc` under `secrets.required` and in `../.env.pass`.
A deploy fails while one of them is missing.

| Name | What it is |
| --- | --- |
| `TELNYX_API_KEY` | Telnyx API key, used to send Call Control commands. |
| `TELNYX_PUBLIC_KEY` | The account's webhook public key from Mission Control (base64, 32 bytes). |
| `ASSISTANT_ID` | The id of the Telnyx AI assistant "N8 Builds Receptionist". |
| `EMAIL_TO` | Where call summaries are sent. |
| `EMAIL_FROM` | The sender address, on a domain onboarded to Cloudflare Email Sending. |
| `LINK_SECRET` | Signs the block and unblock links. At least 16 characters, longer is better. Create it with `pass-env generate comms-hub/LINK_SECRET`. Changing it makes older links stop working. |
| `HEALTH_TOKEN` | Bearer token for `GET /health/deep`. The failover Worker needs the same value. Create it with `pass-env generate comms-hub/HEALTH_TOKEN`. |

The variables `ASSISTANT_CENTS_PER_MINUTE`, `DAILY_LIMIT_CENTS` and `MONTHLY_LIMIT_CENTS` are plain values in `wrangler.jsonc` (see the spending limit above).

More secrets are optional, so they are not in `secrets.required` and a deploy works without them (see "Owner API and the Hub"):

| Name | What it is |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team>.cloudflareaccess.com`. Without all three Access values, the Hub and its API refuse everyone. |
| `ACCESS_AUD` | The Access application's Application Audience (AUD) tag. |
| `OWNER_EMAIL` | The one address that may use the Hub. Never in the repository. |
| `WEBRTC_CREDENTIAL_ID` | The telephony credential the browser and the Android app call with. Without it, calling shows "not set up yet". |
| `GOOGLE_SERVER_CLIENT_ID` | The Google OAuth client of type "Web application" made for the Android app's sign-in; its id is the `aud` of the app's Google ID tokens. Not the client Access uses. |
| `GOOGLE_ANDROID_CLIENT_ID` | The Google OAuth client of type "Android" for package `dev.n8builds.commshub` and the signing certificate; its id is the token's `azp`. |
| `BUSINESS_NUMBER` | The professional number in E.164 (`+1...`), shown on the app's outgoing calls. Never in the repository. |

The migration `migrations/0007_device_tokens.sql` adds `device_tokens` (the Android app's revocable tokens, stored as hashes) and changes nothing else.
The bindings `ASSETS` (the built web app), `CF_VERSION_METADATA` (the running version, for the status screen) and `AUTH_LIMITER` (Workers Rate Limiting for the app's sign-in) need no setup.

Bindings: `DB` (D1), `EMAIL` (Cloudflare Email Sending) and `RECORDINGS` (R2 bucket `comms-hub-recordings`, see Retention).
No new secret is needed: the links use `LINK_SECRET`, the cost line uses `ASSISTANT_CENTS_PER_MINUTE`, and the assistant's name is the plain variable `ASSISTANT_NAME`.
All Telnyx API calls live in `src/telnyx.ts`.
Commands and lookups time out after five seconds, and a recording download after thirty.
A recording larger than 50 MB is not copied.

## Run the checks

```sh
cd worker
npm ci
npm test
npm run typecheck
npm run lint
```

Tests run inside the Workers runtime with a local D1 database.
They use a fake Telnyx API, so they need no network and no secrets.
`npm run dev` starts the Worker locally on port 8790.
After changing `wrangler.jsonc`, run `npm run types`.

## Deploy and cut over

These steps change live systems, so the reviewer runs them.
Do them in this order.

1. Check the diff of the Worker and of `scripts/telnyx-setup-routing.mjs`.
2. Log in to Cloudflare with `npx wrangler login`.
3. Create the database with `npx wrangler d1 create comms-hub-calls`.
   Put the printed id into `database_id` in `wrangler.jsonc` and commit that change.
4. Apply the schema with `npx wrangler d1 migrations apply comms-hub-calls --remote`.
   This applies every migration that is not applied yet.
5. Onboard the sending domain with `npx wrangler email sending enable <your domain>`.
   Add the DNS records it prints, and wait until the domain is verified.
6. Create the secrets in pass.
   `TELNYX_API_KEY` already exists.
   `pass-env set comms-hub/TELNYX_PUBLIC_KEY` stores the public key from Mission Control.
   Set `ASSISTANT_ID`, `EMAIL_TO` and `EMAIL_FROM` the same way.
   Generate `LINK_SECRET` and `HEALTH_TOKEN` with `pass-env generate`.
7. Send each secret to the Worker, for example `pass-env pipe comms-hub/TELNYX_API_KEY -- npx wrangler secret put TELNYX_API_KEY`.
   Repeat for the other six names.
   Or deploy and send all secrets in one step with `pass-env run -- node scripts/worker-deploy-with-secrets.mjs` (this also does step 8).
8. Deploy with `npx wrangler deploy`, and note the Worker's URL.
9. Check the deployment.
   `curl <url>/health` must print `ok`.
   `curl -X POST <url>/telnyx/events` must return HTTP 401.
10. Run the setup script, which changes the live number:
    `pass-env run -- node scripts/telnyx-setup-routing.mjs <url> <last 4 digits>`.
    Every line of its read-back must say `OK`.
11. Place a test call from another phone, and talk to the assistant.
    Hang up and wait a minute or two.
    The summary email should arrive.
12. Check the first rows with `npx wrangler d1 execute comms-hub-calls --remote --command "SELECT call_session_id, screening, route, fallback_reason, status, duration_secs, end_reason FROM calls ORDER BY received_at DESC LIMIT 5"`.
    See exactly what Telnyx sent with `npx wrangler d1 execute comms-hub-calls --remote --command "SELECT event_type, payload_keys FROM events ORDER BY received_at DESC LIMIT 40"`.
13. Watch the logs with `npx wrangler tail` during the test calls.
14. To test the voicemail path end to end, temporarily set the `ASSISTANT_ID` secret to a made-up id and place a call.
    The assistant fails to start, and the call must fall back to the greeting and the recording.
    Put the real id back afterwards.

### Deploying the guardrails to the running Worker

The Worker is already live, so only the new parts are needed.
The order matters, because the new code needs the new tables and secrets.

1. Apply the migration: `npx wrangler d1 migrations apply comms-hub-calls --remote`.
   Migration 0002 rebuilds the `calls` table.
   The old code keeps working against the new table, so this step is safe to do first.
2. Create the two new secrets in pass: `pass-env generate comms-hub/LINK_SECRET` and `pass-env generate comms-hub/HEALTH_TOKEN`.
3. Deploy this Worker with its secrets: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs`.
4. Check `curl <url>/health` prints `ok`.
   Check that `curl <url>/health/deep` answers 401, and that the same request with the header `Authorization: Bearer <HEALTH_TOKEN>` answers `{"ok":true,...}`.
   Use your own copy of the token, and never paste it into a chat or a file.
5. Deploy the failover Worker (see `../failover/README.md`).
6. Run the setup script with the failover URL as its third argument: `pass-env run -- node scripts/telnyx-setup-routing.mjs <url> <last 4 digits> <failover url>`.
   Every line of its read-back must say `OK`.

### Test each guardrail with a real call

- Block list: make a link with `scripts/comms-block.mjs block <your test phone's number> <url>` and open it on your phone.
  The page must ask to confirm, and nothing changes until you press the button.
  Call from that phone.
  The call must be rejected at once, and the assistant must never pick up.
  `SELECT route FROM calls ORDER BY received_at DESC LIMIT 1` must say `blocked`.
  Press "Unblock" on the result page, call again, and the assistant must answer.
- Block link in the email: place a normal test call, talk to the assistant, hang up, and open the "Block this number" link in the summary email.
- Spending limit: temporarily deploy with `DAILY_LIMIT_CENTS` set to `1` (or lower `MONTHLY_LIMIT_CENTS`), place one call to the assistant, then a second one.
  The second call must hear the voicemail greeting, the call row must have `fallback_reason` `daily_limit`, and exactly one "daily spending limit reached" email must arrive, however many more calls you place.
  Put the real limit back and deploy again.
- Deep health: remove one secret from the Worker (or call `/health/deep` without the token) and see the 503 or 401.

### Deploying the call emails and the call page

The order matters, because the new code needs the new tables, the bucket and the new insight schema.

1. Create the bucket (the name is in `wrangler.jsonc` and is a placeholder until you create it): `npx wrangler r2 bucket create comms-hub-recordings`.
2. Add the 90 day rule: `npx wrangler r2 bucket lifecycle add comms-hub-recordings expire-recordings-90d recordings/ --expire-days 90`.
3. Apply the migration: `npx wrangler d1 migrations apply comms-hub-calls --remote`.
   Migration 0003 only adds tables and columns, so the old code keeps working against it.
4. Deploy the Worker: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs`.
5. Run the setup script again, so Telnyx uses the richer insight schema: `pass-env run -- node scripts/telnyx-setup-routing.mjs <url> <last 4 digits> <failover url>`.
   Every line of its read-back must say `OK`.
   Until it runs, new summaries have the old fields, which the Worker still reads.
6. Check `curl <url>/health` prints `ok`.

### Test the emails and the call page with real calls

- Voicemail: call from another phone while Hazel is switched off (set the `ASSISTANT_ID` secret to a made-up id, as in the voicemail test above, or call from a number Telnyx flags as spam).
  Leave a message of a few seconds and hang up.
  One email must arrive within seconds, with the number, the local time, the length, the reason and the buttons.
  Press "Listen": the page must show the player, and the audio must play and seek.
  Hang up without saying anything after the beep: the recording is short or missing, and no email may arrive.
- Summary: call, talk to Hazel as a recruiter would (name, company, role, pay, a callback number), and hang up.
  The email must open with the N8 Builds chip and icon, the outcome, length and cost, then show the gist, the next step, the facts that were given and what is missing, and the subject must be about 70 characters at most.
  Call and say nothing: the email must say "No one spoke".
  Call as a vague human (a short, unclear message): the email must not say "Possible spam".
- Call page: press "Read transcript", then go back and press "Listen".
  The page must open on the transcript (a conversation with times) and on the player, each outlined.
  Open the same link with one character changed: a plain 403.
  Press "Block this number" on the page: a confirmation page, and nothing changes until you press the button.
- Recording copy: `npx wrangler r2 object get comms-hub-recordings/recordings/<session id>.mp3 --remote --file <local file>` fetches it.
  `SELECT call_session_id, size_bytes, stored_at, attempts, last_error FROM call_recordings ORDER BY created_at DESC LIMIT 5` shows the copies and any failure.
- Retention: `npx wrangler r2 bucket lifecycle list comms-hub-recordings` shows the rule.
  Objects expire a day or so after their 90 days; this cannot be tested with a live call.

### Roll back

`pass-env run -- node scripts/telnyx-setup-receptionist.mjs <last 4 digits>` points the number straight at the assistant again.
The Worker can stay deployed.

To undo only the guardrails, deploy the previous version of the Worker with `npx wrangler rollback`.
The new tables stay in the database, which does no harm, and migration 0002 does not need to be undone.
To switch off the spending limit without a rollback, set both limits to a very high number and deploy.
To empty the block list, run `npx wrangler d1 execute comms-hub-calls --remote --command "DELETE FROM blocked_numbers"`.

## Not settled by the documentation

- How long Telnyx keeps an unanswered inbound call waiting for the `answer` command.
  The Worker answers within one request, and no waiting time is documented.
- Whether the assistant answer path starts the assistant before the first ring is heard, and whether `call.conversation.start_failed` can arrive before `call.answered`.
  If it does, the speak command fails and the event is retried.
- Whether `call.recording.saved` echoes the `client_state` of `record_start`.
  If it does not, the Worker looks up the stored route and call control id instead.
- Whether a flagged call really carries `call_screening_result` on `call.initiated`, and in which form.
  The stored payload field names will show it.
- Which SIP response a rejected call gets for each `cause` is documented (`CALL_REJECTED` sends 603 Decline).
  How a particular carrier shows it to the caller is not.
- Whether the daily and monthly estimate matches the real invoice.
  The rate in the variable is only the owner's figure, and the Worker cannot see Telnyx's invoice.
- Whether the download URLs from `GET /v2/recordings/{id}` need the API key.
  The OpenAPI lists `download_urls` but not how they are fetched.
  The Worker tries without a key first and retries with the key only for a telnyx.com host that answered 401 or 403.
- Whether `public_recording_urls` are switched on for this account.
  They need a support request, so the Worker tries `recording_urls` first.
- The shape of `messages` in `call.conversation.ended` (role names, timestamp format).
  The OpenAPI does not describe it.
  The Worker accepts `role`, `content` and `timestamp` as seen on the live account and skips anything else.
- Whether the Telnyx insight accepts the long `description` text on the `caller_type` enum.
  The strict schema (`additionalProperties: false`, every property in `required`) follows Telnyx's documented rule.
  The setup script prints Telnyx's error if the schema is refused.
- The insight webhook shape in Telnyx's OpenAPI (`call.conversation_insights.generated`, inside a `data` object) differs from the one in the project notes (`conversation_insight_result`).
  The Worker accepts both.

## Things to know

- If the database is unavailable, the call is still answered and the whole flow still works.
- If `ASSISTANT_ID` is missing, callers get the voicemail instead of silence.
- If the Worker is down, Telnyx can send the event to the failover Worker instead (set by the setup script).
  Without that, Telnyx cannot get a command back and the call fails.
- If this Worker answers 5xx for an event (a retryable command failure), Telnyx also tries the failover URL.
  That is how a call can bypass the block list or the spending limit when the Worker is failing, so those two failures are logged and answered with 200.
  Voicemail commands that fail still answer 5xx.
- The recording link in `calls.recording_url` expires after ten minutes (Telnyx documents this).
  The audio is copied to R2 at once, so use the call page instead.
- The deep health check does not look at the new tables or the bucket.
  A missing `RECORDINGS` bucket is only seen when the first recording is saved (`recording_copy_error` in the logs).
