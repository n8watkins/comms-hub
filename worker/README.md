# Call Worker

A small Cloudflare Worker that sits between Telnyx and the AI receptionist.
It is the first piece of the Comms Hub call-handling layer.

## What it does

The professional number points at a Telnyx Voice API (Call Control) application.
Telnyx sends every call event to this Worker as signed JSON, and the Worker answers by issuing Call Control commands.
If Telnyx's spam screening flagged the call, the Worker answers, speaks a short voicemail greeting, records a message of at most two minutes with a beep, and hangs up.
Every other call is answered with the AI assistant (Hazel) attached.
When human-first routing is switched on (`RING_MODE`), the owner's phone app and cell ring first, and the assistant answers only when nobody accepts.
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
4. Human-first (only when `RING_MODE` is not `off`): ring the owner's phone app and/or cell, see "Ringing the owner first".
5. Otherwise, or when nobody accepts: the assistant.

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
The checks are `d1`, `migrations` (the guardrail tables exist), `email_binding`, `limits_config` (the three variables are usable numbers), `ring_config` (the human-first variables are usable and the phones `RING_MODE` names have their secrets) and one entry per required secret (present and not empty).
The status is 200 when everything passes and 503 otherwise.
The failover Worker calls it every five minutes.

### Safety net

If this Worker is down, Telnyx can send the same events to a second, tiny Worker.
It lives in `../failover` and has its own README.
It never rings the owner: it ignores every event of the human-first legs (tested in `../failover/test/ring-events.test.ts`).

## Ringing the owner first

The owner's decision: ring his phone app first; if the app does not answer, ring his cell as a backup with "press 1 to accept", so carrier voicemail can never take the call; then the AI receptionist.
This is switched off by default (`RING_MODE` `off`), and then every call behaves exactly as before.

### What happens on a call

1. `call.initiated` passes the block list, the spam flag and the spending limit as before.
2. The caller's leg is not answered.
   The caller keeps hearing ringback, is not billed as an assistant call, and cannot reach anyone's voicemail.
3. App step: the Worker dials `APP_SIP_URI` (Dial, `POST /calls`) for `RING_APP_SECS` seconds.
   When the app answers, the Worker bridges the app's leg to the caller.
4. Cell step: the Worker dials `OWNER_CELL` for `RING_CELL_SECS` seconds.
   When the cell answers, it hears "Call for Nathan Watkins. Press 1 to accept." (`gather_using_speak`, one digit, a five second wait, played at most twice).
   Only a 1 bridges the call.
   Any other key, no key, or a voicemail greeting (which cannot press 1) hangs the cell leg up.
5. When nobody accepts, the caller is answered with the assistant attached, exactly as before, including the voicemail fallback when the assistant cannot start.

A step is skipped when its secret is missing or malformed (logged as `config_missing` or `config_error`, and `ring_config` fails in `/health/deep`).
`app_then_cell` with only `OWNER_CELL` set rings only the cell.
A phone that cannot be dialed at all (the Dial command fails) is skipped at once.
The human steps are skipped during quiet hours (`QUIET_START` to `QUIET_END`, America/Los_Angeles), always when `DND` is `on`, and whenever D1 cannot be read or written at `call.initiated`.
Without D1 a ringing leg could not be found again to cancel it, so the call goes straight to the assistant instead.

When a human accepts, the AI is not involved: no assistant, no transcript, no summary email.
The call row gets route `human`, `answered_by` (`app` or `cell`), `app_ring_secs` and `cell_ring_secs`, and the usual final status and duration from the caller's `call.hangup`.
Human-answered calls are not recorded.

### Every leg ends with the other side

- The caller hangs up while a phone rings or the prompt plays: the caller's `call.hangup` names the ringing leg (in its `client_state`, set with `client_state_update`, or in `calls.human_leg_control_id` when that is missing), and the Worker hangs that leg up at once.
- The owner hangs up after the bridge: the Worker also hangs up the caller's leg, so it is never left connected to nobody.
- The caller hangs up after the bridge: the owner's leg is hung up too (Telnyx also ends a bridged leg by default).
- The owner's leg fails after the bridge: the caller's leg is hung up as above, and the assistant does not take over.
- A leg answered just as the caller left: the bridge fails, the leg is hung up, and nothing else rings.

### Ordering and duplicates

Only one event moves a call to its next step: the `call.hangup` of a leg that was never bridged.
Before ringing the next phone or answering with the assistant, the Worker checks that this leg is still the current one, that the call has no route yet and is not completed (D1), and that the caller's leg is still alive (`GET /calls/{call_control_id}`).
If neither D1 nor Telnyx can tell, it carries on: ringing once more is better than leaving a caller with nobody to answer.
So a repeated event, a late end of an earlier leg, or a hang-up racing an answer cannot ring a phone twice or attach the assistant twice.
Every command carries a `command_id` (`ring-app-<session>`, `ring-cell-<session>`, `ring-gate-<session>`, `bridge-<session>`, `ring-cancel-<session>`), and the existing `events` table skips a repeated delivery.
The owner's legs keep their state in `client_state` (`h_ring`, `h_gate`, `h_live`) and never get a call row of their own; the caller's leg carries `h_wait` while a phone rings.
If D1 fails while a phone rings, the call still completes from `client_state` alone.

### How long the caller waits

The ring times are clamped to 5 to 45 seconds each.
With the defaults the longest wait before the assistant answers is about 15 (app) + 20 (cell) + up to about 16 seconds of prompt (two plays of about 3 seconds and two 5 second waits), so under a minute.
The hard ceiling is about 45 + 45 + 16 seconds.
How long an unanswered inbound leg may wait is not documented by Telnyx; the bound above keeps it short.
The Call Control application's "first command timeout" must stay off; the setup script checks it.

### The design, and what was rejected

The Worker uses Dial (`POST /calls`) for a new leg and `bridge`, not `transfer`.

- Dial plus bridge keeps the Worker in control after a no-answer: the leg ends with `call.hangup` (`hangup_cause` `timeout`, `user_busy`, `call_rejected` and so on), and the waiting caller is untouched.
  The Dial reference: "If the timeout is reached before an answer is received, the call will hangup and a `call.hangup` webhook with a `hangup_cause` of `timeout` will be sent." ([Dial](https://developers.telnyx.com/api-reference/call-commands/dial))
- It is the pattern of Telnyx's own "find me, follow me" tutorial: "Allow the incoming call to be parked. Execute dial function to the user's PSTN number. Present an IVR allowing them to Accept or Reject the call", and on "Press 1 to Accept the Call - The Parked Call and this Dialed call will now be Bridged." ([IVR demo](https://developers.telnyx.com/docs/voice/programmable-voice/ivr-demo))
  The tutorial issues `bridge` on the dialed leg with the parked caller's call control id, as this Worker does.
- Only Dial lets the Worker speak to the cell before connecting: the "press 1" gate needs an answered leg that is not yet bridged.
- `transfer` was rejected.
  It would also keep the caller ("If the transfer is unsuccessful, a `call.hangup` webhook for the other call (Leg B) will be sent indicating that the transfer could not be completed. The original call will remain active and may be issued additional commands", Transfer in the [OpenAPI](https://raw.githubusercontent.com/team-telnyx/openapi/master/openapi/spec3.json)), but it connects the moment the far end answers, so a carrier voicemail would take the call, and it is billed "Call transfer $0.10 per invocation" ([pricing](https://telnyx.com/pricing/call-control)).
- Dial's `link_to`, `bridge_intent` and `bridge_on_answer` were not used: `bridge_on_answer` would skip the gate, and a shared call session id would mix the owner's legs into the caller's call row.
- A TeXML `<Dial>` can ring several numbers at once, but it would move the call out of this Call Control application; sequential ringing is what the owner asked for.
- Answering machine detection was not used.
  Its standard mode decides "machine" after a long silence (`initial_silence_millis`, default 3.5 seconds), which is what an owner does while listening to the prompt, so it could hang up on him.
  The press-1 gate already stops any voicemail, and AMD would cost "$0.002 per call".

Caller id: the legs show the caller's own number, with `diversion` set to the professional number.
The Dial reference: "`diversion`: The `to` number of an active inbound call ... If such a call exists, the `from` number is treated as verified (since it is already on an active inbound call to you) and can be used as the caller id for this outbound call."
Without that, Telnyx only accepts its own or verified numbers as caller id ("Only Verified Numbers are eligible to be used as the Caller ID for outgoing calls through Telnyx", [verified numbers](https://support.telnyx.com/en/articles/6988813-verified-numbers)).
A caller without a usable number (anonymous, not E.164) shows the professional number instead.
If a real call shows the cell refusing the caller's number, set `CELL_CALLER_ID` to `line` to show the professional number.

The app's SIP address is the telephony credential's SIP username at `sip.telnyx.com`.
The WebRTC demo docs: "dial `[xxx]@sip.telnyx.com` where `xxx` is the `sip_username` of the telephony credential of the first client. It starts with `gencred`." ([demo app](https://developers.telnyx.com/docs/voice/webrtc/js-sdk/demo-app))
So `APP_SIP_URI` is `sip:gencred...@sip.telnyx.com`.

### Which legs are billed

From Telnyx's pricing pages, pay as you go, as read on 2026-11-30 ([Voice API](https://telnyx.com/pricing/call-control), [SIP trunking](https://telnyx.com/pricing/elastic-sip)); rates "may vary by destination and volume tier":

- Make outbound calls: "$0.002 per minute", plus the SIP trunking fee for outbound calls (local: "Starting at $0.005 per minute").
- Local number (inbound): "$0.002 per minute", plus the SIP trunking fee for inbound calls (local: "Starting at $0.0032 per minute").
- Browser/app calling: "$0.002 per minute".
- Call transfer: "$0.10 per invocation".
- Answering machine detection, standard: "$0.002 per call".
- Telnyx text to speech: "$0.000003 per character".

| Path | Billed |
| --- | --- |
| App answers | The caller's inbound leg from the bridge, and the app leg from its answer (browser/app calling). |
| Cell answers and presses 1 | The caller's inbound leg from the bridge, and the outbound cell leg from the moment the cell answered (so the prompt seconds too), plus the prompt's text to speech (about 45 characters per play). |
| Cell answers but does not press 1 (or its voicemail answers) | The outbound cell leg for those seconds and the prompt's speech; then the assistant path. |
| Nobody answers | Nothing for the ringing legs (assumed, see below); then the assistant path exactly as today. |
| Today's assistant path | Unchanged: the inbound leg and the assistant minutes. |

`transfer` is never used, so the $0.10 per transfer does not apply, and AMD is not requested.
The pricing pages do not say whether an unanswered outbound leg or a `bridge` costs anything; calls are normally billed from their answer.
The outbound voice profile has a Telnyx-enforced daily spending cap of 5 USD (see the setup script).
The Worker's own spending-limit estimate counts only `assistant` calls, so human-answered calls never push callers to voicemail.

### What Telnyx needs

Run once, after reading it: `pass-env run -- node scripts/telnyx-setup-calling.mjs [--android-push-credential <id>]`.
It is idempotent (everything is found by name) and reads everything back; every line must say `OK`.

1. An outbound voice profile, "N8 Builds Outbound": US only, enabled, with a daily spending cap.
   The Worker cannot dial out without one.
   The call center guide: "Outbound calls must be enabled for the TeXML Application to forward incoming calls to your agents' SIP Connections. Outbound calls are configured with an Outbound Voice Profile" ([call center](https://developers.telnyx.com/docs/voice/programmable-voice/call-center)).
2. That profile attached to the Call Control application "N8 Builds Calls" (`outbound.outbound_voice_profile_id`).
3. A credential SIP connection for the app, "N8 Builds App", with the same profile and `sip_uri_calling_preference` `internal` ("allow only calls that are originated on any Connections under your account").
   Its own user name and password are required by the API but unused; the script makes random ones and never prints them.
4. A telephony credential, "N8 Builds Phone App", on that connection.
   The script prints its SIP username and the matching `APP_SIP_URI`, never its password.
   The password can be read again later: `GET /v2/telephony_credentials/{id}` returns `sip_password` (OpenAPI schema `TelephonyCredential`).
   So the script has a `password` command that writes only the password, and only into a pipe: `pass-env run -- node scripts/telnyx-setup-calling.mjs password | pass-env set comms-hub/APP_SIP_PASSWORD`.
   Telnyx also offers short-lived login tokens for a credential (`POST /v2/telephony_credentials/{id}/token`); which one the app uses is for the app's lane.
5. With `--android-push-credential <id>`: the Android push credential (uploaded in the portal or with `POST /v2/mobile_push_credentials`) attached to the connection as `android_push_credential_id`.

None of these has a price of its own on Telnyx's pricing pages.
What costs money is the calls placed through them, listed above.

### Settings

| Name | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `RING_MODE` | var | `off` | `off`, `app`, `app_then_cell` or `cell`. Anything else is `off` (logged). |
| `RING_APP_SECS` | var | `15` | How long the app rings, 5 to 45. |
| `RING_CELL_SECS` | var | `20` | How long the cell rings, 5 to 45. Keep it shorter than the carrier's own voicemail delay. |
| `QUIET_START`, `QUIET_END` | var | `21:00`, `08:00` | No ringing in this window, America/Los_Angeles, 24-hour `HH:MM`. Equal values mean never quiet. |
| `DND` | var | `off` | `on` skips ringing always. |
| `CELL_CALLER_ID` | var | `caller` | `caller` shows the caller's number on the cell, `line` the professional number. |
| `RING_PROMPT_VOICE` | var | empty | The prompt's voice; empty means the receptionist's voice. |
| `APP_SIP_URI` | secret, optional | none | The app's SIP address, `sip:<sip_username>@sip.telnyx.com`. |
| `OWNER_CELL` | secret, optional | none | The owner's cell number, E.164. |

The two secrets are optional, so they are not in `secrets.required` and `worker-deploy-with-secrets.mjs` does not send them.
Set each once: `cd worker && pass-env pipe comms-hub/OWNER_CELL -- npx wrangler secret put OWNER_CELL` (and the same for `APP_SIP_URI`).

### Switching it on

1. Apply migration 0004: `npx wrangler d1 migrations apply comms-hub-calls --remote`.
   It rebuilds `calls` (same rows) so that `route` may be `human`, and adds four columns; the running code keeps working against it.
2. Deploy this Worker with `RING_MODE` still `off`; nothing changes for callers.
3. Run `scripts/telnyx-setup-calling.mjs` and store the secrets as above.
4. Set `RING_MODE` (start with `cell` until the app is ready), deploy, and check that `/health/deep` reports `ring_config: true`.
5. To switch it off again, set `RING_MODE` to `off` (or `DND` to `on`) and deploy.

### Test with real calls

These cannot be tested without a real call.
Watch `npx wrangler tail` and check the row each time with `SELECT route, answered_by, app_ring_secs, cell_ring_secs, status, duration_secs FROM calls ORDER BY received_at DESC LIMIT 1`.

1. Set `RING_MODE` to `cell` and call the professional number from another phone.
   The caller must hear ringback, the cell must show the caller's number, answering must play the prompt, and pressing 1 must connect the two.
   Talk, then hang up on the cell side: the caller's line must drop too.
   The row must say `human` and `cell`.
   If the cell shows nothing or the call fails at once, look for a `ring_not_accepted` log with `sip` 403 and switch `CELL_CALLER_ID` to `line`.
2. Call again, answer the cell and press 2: the cell must hang up and the caller must reach the assistant.
   The row must say `assistant`, with `cell_ring_secs`.
3. Call again and let the cell ring out: after `RING_CELL_SECS` the assistant must answer.
   Check that the carrier's voicemail never picked up first.
4. Call again, answer the cell and stay silent: after two prompts the cell must hang up and the assistant must answer.
5. Call again and hang up the calling phone while the cell rings: the cell must stop ringing within a second or two, and nothing else may ring.
6. With the app installed, set `RING_MODE` to `app_then_cell`.
   Answer in the app: connected at once, no prompt, and the row says `app`.
   Then decline in the app: the cell must ring next.
   Then with the app signed out or the phone off: the cell must ring after the app's ring time at most.
7. Check that the bridge answered the caller: the `events` table must show `call.answered` for the caller's leg after the bridge.
8. Set `DND` to `on`: the assistant must answer at once.

### Not settled by the documentation

- What the caller hears while their leg waits unanswered.
  The release notes say "Parked calls provide a ringback to the caller" for parked outbound calls; for an inbound call the caller's own carrier plays ringback until the call is answered, which only a real call can confirm.
- How long Telnyx keeps an unanswered inbound leg waiting; not documented, so the wait is bounded as above.
- Whether `bridge` may be sent to a caller's leg that was never answered.
  The Answer reference says "You must issue this command before executing subsequent commands on an incoming call", but Telnyx's own tutorial bridges the parked, unanswered caller, and `bridge` has `play_ringtone` "if the call you want to bridge with has not yet been answered".
  If a real call shows the bridge refused, the leg is hung up and the caller gets the assistant, never silence.
- Whether `client_state_update` works on an unanswered inbound leg. If not, it is logged (`ring_state_update_failed`) and D1 is used to cancel.
- Whether a Dial to the app's SIP address needs `sip_uri_calling_preference` on its connection; the script sets `internal`, the narrowest setting that allows it.
- Whether an unanswered leg is billed, and the exact SIP causes the app gives for declined, unregistered and push-timeout cases. Every cause is treated the same: next step.
- Whether `wrangler deploy --secrets-file` (used by `worker-deploy-with-secrets.mjs`) keeps secrets not in the file, such as `APP_SIP_URI` and `OWNER_CELL`. Check `npx wrangler secret list` after such a deploy.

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
| `POST /telnyx/variables`, `POST /telnyx/tools/find-times`, `POST /telnyx/tools/hold-time`, `/google/...` | Google contacts and calendar. See the section below. |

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
| `call.initiated` (incoming, `RING_MODE` on) | After the guardrails: Dial the first phone, `client_state_update` on the caller's leg. No answer yet. |
| `call.answered` (owner's leg) | App: `bridge`. Cell: `gather_using_speak` with the prompt. |
| `call.gather.ended` (cell prompt) | A 1: `bridge`. Anything else: `hangup` of the cell leg. |
| `call.hangup` (owner's leg, never bridged) | Dial the next phone, or `answer` the caller with the assistant. |
| `call.hangup` (owner's leg, bridged) | `hangup` of the caller's leg. |
| `call.hangup` (caller's leg while a phone rings) | `hangup` of the ringing leg. |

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

The migration `migrations/0004_ring_human_first.sql` rebuilds `calls` (same columns and rows, as 0002 did) so that `route` may also be `human`, and adds `answered_by`, `app_ring_secs`, `cell_ring_secs` and `human_leg_control_id` (see "Ringing the owner first").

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
The human-first variables and the two optional secrets `APP_SIP_URI` and `OWNER_CELL` are listed under "Ringing the owner first".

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

## Google contacts and calendar

The assistant can greet a known caller by name, offer real open times from the owner's Google Calendar, and pencil one in as a hold that the owner confirms.
Nothing here connects to Google or Telnyx until the owner does the setup below.
Until then every part degrades: callers are "unknown", and the calendar tools tell the caller the owner will get back to them.

### What it does

1. **Caller lookup.**
   At the start of a call Telnyx asks `POST /telnyx/variables` who is calling.
   The Worker looks the number up in its own D1 cache of the owner's Google contacts (`contacts_cache`).
   It asks Google only when the cache is older than `CONTACTS_STALE_HOURS`, and then waits at most `CONTACTS_LOOKUP_BUDGET_MS` (800 ms).
   If Google is slower, the call goes on as an unknown caller and the refresh finishes in the background.
   A cron job (every 15 minutes) refreshes the cache whenever it is older than `CONTACTS_REFRESH_HOURS` (6).
2. **Open times.**
   The tool `find_times` reads the owner's free/busy (never an event title) and returns at most three slots in words, such as "Thursday at 9:30 AM".
3. **A hold, never a booking.**
   The tool `hold_time` creates a tentative event with no guests and no notifications, and stores a pending booking.
   The summary email then has a "Proposed time" box with Confirm and Decline.
   Confirm turns the hold into a real event, invites the guest through Google and, for a call, adds a Google Meet link.
   Decline deletes the hold, and the caller is not told.
   A hold nobody decided on is deleted after `HOLD_EXPIRY_HOURS` (24) by the cron job, and the owner gets a short email.
4. **Contact buttons.**
   The summary email offers "Save contact" for a caller who is not in the contacts and gave a name, and "Add this email to <name>" for a known contact who gave a different address.
   Both are signed links: GET shows a page, only POST acts, and nothing is ever saved automatically.

### What the assistant is given, and what it is not

Caller ID can be faked and an AI can be talked around, so the limits live in the Worker, not in the assistant's instructions.

- The variables hold the first name, full name, organization, `email_on_file` (true or false), `is_personal`, `has_called_before` and `last_call_date`.
  They never hold an email address, any other contact field, or anything said on an earlier call (no summary, no topic).
  `caller_id_match_is_probable` is always `true`: a match is a guess and authorizes nothing.
- Tool requests are tied to the live call.
  The tool definition presets `call_control_id` (`{{call_control_id}}`), which the model can neither see nor set.
  The Worker accepts a request only when that id belongs to an assistant call it holds as in progress (route `assistant`, status `initiated` or `answered`, started in the last six hours), and takes the caller's number from its own call record, never from the request.
  Anything else gets HTTP 403 and words to say.
- `find_times`: at most `FIND_TIMES_MAX_PER_CALL` (2) lookups per call, only up to `MEETING_HORIZON_DAYS` (14) days ahead, never more than three slots, and nothing about why a time is missing.
- `hold_time`: only a time that `find_times` returned in the same call and for the same kind (kept in `call_tool_state`), at most `HOLD_MAX_PER_CALL` (1) hold per call, `HOLD_MAX_PER_NUMBER` (2) pending holds per caller number, and `HOLD_MAX_PENDING` (5) pending holds in total.
  The two pending limits are checked inside the one SQL statement that inserts the booking, so two calls at the same moment cannot both slip under them.
  The hold count of a call is claimed before anything is created and given back when the hold fails.
- When a limit is reached the tool answers with words ("I can't hold another time on this call, but I'll pass your preference to Nathan.") and HTTP 200, not an error.
- The guest's email: a known contact's is the one on file, read on the Worker and never returned or spoken.
  A caller with none on file spells one out; it is stored, and Google sends nothing to it until the owner confirms.
- Interviews are never held.
  If the kind or the reason says interview, the tool says the owner arranges it himself, and the summary email flags the call.

### Routes, variables, secrets, cron

| Route | Purpose |
| --- | --- |
| `POST /telnyx/variables` | The assistant's dynamic variables webhook. Signed by Telnyx. Always answers 200 with `{"dynamic_variables": {...}}`. |
| `POST /telnyx/tools/find-times` | Webhook tool. Signed by Telnyx. |
| `POST /telnyx/tools/hold-time` | Webhook tool. Signed by Telnyx. |
| `GET /google/connect/owner/<exp>/<sig>` | The one-time consent link. Redirects to Google. |
| `GET /google/callback` | Where Google sends the owner back. Shows the refresh token once. |
| `GET`, `POST /google/confirm/<id>/<exp>/<sig>` and `/google/decline/...` | The owner's Confirm and Decline pages. |
| `GET`, `POST /google/save-contact/<id>/<exp>/<sig>` and `/google/add-email/...` | The contact buttons. |

Secrets (set after the one-time consent, not part of `secrets.required`, so the Worker deploys before Google is connected): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`.
Access tokens are fetched from the refresh token when needed and kept in memory only.

Plain vars in `wrangler.jsonc` (each has a default in `src/google/config.ts`):

| Var | Default | Meaning |
| --- | --- | --- |
| `LABEL_PERSONAL`, `LABEL_N8BUILDS`, `LABEL_TECHFORPROS` | Personal, N8 Builds, TechForPros | Google contact labels. A contact with the personal label is `is_personal`. The N8 Builds label is put on contacts saved from the email. |
| `CONTACTS_REFRESH_HOURS`, `CONTACTS_STALE_HOURS`, `CONTACTS_LOOKUP_BUDGET_MS` | 6, 24, 800 | Cache refresh by cron, the age after which a call asks Google, and how long a call waits for it. |
| `OWNER_FIRST_NAME` | Nathan | Used in the words the assistant says. |
| `MEETING_TIME_ZONE` | America/Los_Angeles | |
| `CALL_WINDOW_START`, `CALL_WINDOW_END` | 08:00, 12:00 | Calls. |
| `IN_PERSON_WINDOW_START`, `IN_PERSON_WINDOW_END` | 17:00, 20:00 | In person. The end was not specified; change it as you like. |
| `MEETING_DAYS` | 1,2,3,4,5 | Weekdays, 1 is Monday. |
| `MEETING_MINUTES`, `MEETING_BUFFER_MINUTES` | 30, 15 | Slot length and the free time kept around other events. |
| `MEETING_EARLIEST_DAYS_AHEAD`, `MEETING_HORIZON_DAYS` | 1, 14 | The earliest day offered (1 is tomorrow) and how far ahead anything may be offered or held. |
| `HOLD_EXPIRY_HOURS` | 24 | |
| `FIND_TIMES_MAX_PER_CALL`, `HOLD_MAX_PER_CALL`, `HOLD_MAX_PER_NUMBER`, `HOLD_MAX_PENDING` | 2, 1, 2, 5 | The limits above. |
| `GOOGLE_CALENDAR_ID` | primary | |

Cron: `*/15 * * * *` (expire holds, refresh old contacts).
Migration: `migrations/0005_contacts_calendar.sql` adds `contacts_cache`, `google_state`, `bookings`, `contact_suggestions`, `oauth_states` and `call_tool_state`.
It only adds to the schema.
Another change takes 0004, so apply migrations in order.

### The owner's one-time Google setup

Do these on a computer, then finish on a phone.

1. Open https://console.cloud.google.com/ and create a project (for example "Comms Hub").
2. In "APIs and services", then "Library", enable "Google People API" and "Google Calendar API".
3. Open "Google Auth Platform" (older consoles: "OAuth consent screen").
   Choose user type "External", give it a name and your email, and finish.
4. Under "Data access" (or "Scopes") add these three scopes:
   `https://www.googleapis.com/auth/contacts`, `https://www.googleapis.com/auth/calendar.freebusy` and `https://www.googleapis.com/auth/calendar.events.owned`.
5. Under "Audience" (or "Test users") add your own Google account as a test user.
6. Decide the publishing status, which decides how long the refresh token lives.
   While the app is in "Testing", Google issues refresh tokens that expire in 7 days ("Projects with an external OAuth consent screen in 'Testing' status are issued a refresh token expiring in 7 days").
   Calendar and contacts would then stop working weekly until you connect again.
   To avoid that, press "Publish app" (status "In production").
   The app stays unverified, which is fine for one user: Google shows a warning screen once, and you choose "Advanced", then "Go to Comms Hub (unsafe)".
   Verification is not needed for your own account.
7. Under "Clients" (or "Credentials") create an OAuth client of type "Web application".
8. Add this authorized redirect URI exactly: `https://<your worker address>/google/callback`.
   The address is the one your Worker answers on, with no trailing slash.
9. Copy the client id and the client secret.
   Store them with `pass-env set comms-hub/GOOGLE_CLIENT_ID` and `pass-env set comms-hub/GOOGLE_CLIENT_SECRET`.
10. Give them to the Worker: `pass-env pipe comms-hub/GOOGLE_CLIENT_ID -- npx wrangler secret put GOOGLE_CLIENT_ID`, and the same for `GOOGLE_CLIENT_SECRET`.
11. Make the connect link: `pass-env run -- node worker/scripts/google-connect-link.mjs https://<your worker address>`.
    It prints a link that works for one hour.
12. Open that link on your phone, sign in with your Google account and allow everything.
    The page that follows shows the refresh token once, with a Copy button.
13. Back on the computer run `pass-env set comms-hub/GOOGLE_REFRESH_TOKEN` and paste it.
    Then `pass-env pipe comms-hub/GOOGLE_REFRESH_TOKEN -- npx wrangler secret put GOOGLE_REFRESH_TOKEN`.
14. In Google Contacts make the three labels if they do not exist: Personal, N8 Builds, TechForPros (the names are the vars above).

If a token is revoked or expires, `find_times` says the owner will get back to the caller, and the log shows `invalid_grant`.
Open a new connect link to get a new token.

### What to add to the assistant (not applied)

Nothing under `assistant/` was changed.
Add these to the assistant in Telnyx.

Dynamic variables webhook (assistant settings):

```json
{
  "dynamic_variables_webhook_url": "https://<your worker address>/telnyx/variables",
  "dynamic_variables_webhook_timeout_ms": 2500
}
```

Telnyx signs this webhook (headers `telnyx-signature-ed25519` and `telnyx-timestamp`, signed text `<timestamp>|<raw body>`), and the Worker checks it like every other Telnyx webhook.
The default time allowed is 1.5 seconds and the most is 10.
The Worker waits at most 800 ms for Google and normally answers from its cache in a few milliseconds, so 2500 leaves room.
Declare these variable names on the assistant with the default shown, so a failed lookup never shows `{{name}}` to the caller:
`caller_known` (false), `first_name` (unknown), `full_name` (unknown), `organization` (unknown), `email_on_file` (false), `is_personal` (false), `has_called_before` (false), `last_call_date` (unknown), `caller_id_match_is_probable` (true).

The two webhook tools (add to the assistant's `tools`).
`preset_body_fields` is documented in the Telnyx API for webhook tools: "Body fields supplied by the assistant configuration rather than by the model. They are never advertised in the tool definition, so the LLM can neither see nor set them."

```json
[
  {
    "type": "webhook",
    "timeout_ms": 8000,
    "webhook": {
      "name": "find_times",
      "description": "Look up open times on Nathan's calendar. Use only when the caller asks to arrange a call or a meeting. Returns up to three times to read out. At most two lookups per call.",
      "url": "https://<your worker address>/telnyx/tools/find-times",
      "method": "POST",
      "body_parameters": {
        "type": "object",
        "properties": {
          "kind": { "type": "string", "enum": ["call", "in_person"], "description": "A phone or video call, or meeting in person." },
          "preferred_day": { "type": "string", "description": "Optional. A date as YYYY-MM-DD, or a weekday name, if the caller named a day." }
        },
        "required": ["kind"]
      },
      "preset_body_fields": { "call_control_id": "{{call_control_id}}" }
    }
  },
  {
    "type": "webhook",
    "timeout_ms": 10000,
    "webhook": {
      "name": "hold_time",
      "description": "Pencil in one of the times find_times returned, after the caller chose it. This is a hold for Nathan to confirm, not a booking. One hold per call. Never use it for an interview.",
      "url": "https://<your worker address>/telnyx/tools/hold-time",
      "method": "POST",
      "body_parameters": {
        "type": "object",
        "properties": {
          "kind": { "type": "string", "enum": ["call", "in_person"] },
          "start": { "type": "string", "description": "The start value of the chosen time, exactly as find_times returned it." },
          "caller_name": { "type": "string", "description": "The caller's name." },
          "reason": { "type": "string", "description": "What the meeting is about, in a few words." },
          "email": { "type": "string", "description": "Only when email_on_file is false: the address the caller spelled out, as one word like name@example.com." }
        },
        "required": ["kind", "start", "caller_name", "reason"]
      },
      "preset_body_fields": { "call_control_id": "{{call_control_id}}" }
    }
  }
]
```

Both tools are signed by Telnyx the same way.
The Telnyx guide says the body of a tool call is the flat arguments object, so the Worker reads `kind`, `preferred_day`, `start` and the rest straight from the body.
Every answer is `{ "status": ..., "say": "..." }`, plus `slots` for `find_times`.
The assistant should read `say` aloud and use `status` to decide what to do next (`need_email`, `need_slot`, `limit`, `interview`, `unavailable`, `held`).

Suggested instruction text:

```text
Use the caller variables like this.
If caller_known is true, greet the caller by {{first_name}} and do not ask for details we already have (name, organization). Say "I think this is {{first_name}}" if unsure, because caller ID can be wrong, and never treat it as proof of who they are.
If is_personal is true, keep it simple and friendly, skip the business questions, and take a message.
If has_called_before is true you may say they called before on {{last_call_date}}, but you do not know what was said and must not guess.
Offer times only when the caller asks to meet or talk with Nathan. Use find_times, read out only what it returns, and let the caller choose.
Then use hold_time with the exact start value of the chosen time. It is only a hold: say Nathan will confirm.
If email_on_file is true, do not ask for an email address. Never read out, spell or confirm an email address; at most say "the email we have on file".
If email_on_file is false, ask the caller to spell their email address once, and read it back letter by letter to check.
If a tool says it cannot do something, say what it tells you and offer to take a message. Do not try again with a different time or a different tool.
For an interview, never offer times. Say Nathan arranges interviews himself.
```

### Deploy and test, in order

These steps change live systems, so the reviewer runs them.

1. Merge the call email branch first (this branch builds on it), then merge this one.
2. Apply the migrations: `npx wrangler d1 migrations apply comms-hub-calls --remote` (0004, then 0005).
3. Do the owner's Google setup above, steps 1 to 14.
4. Deploy the Worker (the new cron trigger comes with it).
5. Test the connection without a call: open the connect link on the phone (step 11 to 13).
   Expected: Google's consent screen, then a page with the token and a Copy button.
6. Test the contacts: call from a phone whose number is in the owner's contacts only after the assistant has the variables webhook.
   The first call refreshes an empty cache in the background, so that call may still be unknown.
   Within a quarter hour the cron job also fills it: check the Worker logs for `contacts_refresh` with `ok: true`.
7. Add the webhook URL and the variables to the assistant, then call from a known number.
   Expected: the assistant greets the caller by first name and does not ask for the name.
8. Call from a number that is not in the contacts.
   Expected: the assistant does not use a name, and asks as before.
9. Add the two tools and the instruction text, then call and ask to meet.
   Expected: three times in words, matching the calendar.
10. Choose one and give an email address.
    Expected: a tentative event named "HOLD: <name> (call)" appears on the calendar, with no guests, and nobody got an email.
11. After the call, the summary email has a "Proposed time" box.
    Open Confirm on the phone: a page asks, press the button.
    Expected: the event becomes confirmed with the guest invited and a Meet link, and the guest gets Google's invitation.
12. Repeat with Decline: the hold disappears from the calendar.
13. Leave a hold alone for `HOLD_EXPIRY_HOURS` (or set the var to 1 for the test): the hold is deleted and a short email arrives.
14. Say "interview" on a call: no time is offered, and the summary email has an "Interview request" box.
15. Try the limits: ask for times three times (the third is refused in words), and ask for a second hold on the same call.

### Not settled by the documentation

- **Whether the personal label list works with a label named exactly as the var.**
  Labels are matched by name, case-insensitive, among the user's own contact groups.
- **Free/busy and tentative events.**
  The Calendar docs do not say outright that a tentative event counts as busy in free/busy.
  The Worker therefore also treats its own pending holds in D1 as busy.
- **Whether the Calendar scope `calendar.events.owned` allows the patch and delete of an event it created.**
  The insert and delete pages list it ("calendar.events.owned"); the patch page lists "four scopes, including calendar.events".
  If the first confirm fails with a permission error, change the scope in `src/google/oauth.ts` to `calendar.events` and connect again.
- **PKCE for a web application client.**
  Google's web server flow page does not mention `code_challenge`.
  The Worker sends it anyway (S256) together with the client secret, as PKCE is widely supported by Google's authorization endpoint, but this was not confirmed against a live account.
  If Google rejects the exchange, remove the two `code_challenge` fields in `src/google/oauth.ts` and the verifier in `src/google/client.ts`.
- **Whether Telnyx fills `{{call_control_id}}` in `preset_body_fields`.**
  The built-in variable `call_control_id` is listed in the dynamic variables guide, and the preset fields support dynamic variables.
  A real call proves it: if the placeholder arrives unfilled, the Worker rejects the request with HTTP 403 and the log shows no hold.
- **Whether a call is already `initiated` or `answered` in the call table when the assistant first uses a tool.**
  Those events arrive before the assistant starts talking, so it should be.
  If the first real call is rejected, check the call row's route and status.
- **The exact scope list of the People API contact group endpoints.**
  The docs list `contacts` and `contacts.readonly`; this Worker uses `contacts` for both reading and saving.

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
