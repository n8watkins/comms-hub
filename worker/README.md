# Call Worker

A small Cloudflare Worker that sits between Telnyx and the AI receptionist.
It is the first piece of the Comms Hub call-handling layer.

## What it does

The professional number points at a Telnyx Voice API (Call Control) application.
Telnyx sends every call event to this Worker as signed JSON, and the Worker answers by issuing Call Control commands.
If Telnyx's spam screening flagged the call, the Worker answers, speaks a short voicemail greeting, records a message of at most two minutes with a beep, and hangs up.
Every other call is answered with the AI assistant (Juno) attached.
If the assistant cannot start, the call falls back to the same voicemail, so the caller is never left in silence.
Each call is written to a D1 table with its caller, time, screening result, route, final status, duration, recording and end reason.
After each assistant call, Telnyx posts a summary (an "insight"), and the Worker emails it to the owner once.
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

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | Returns `ok`. No data, no authentication. |
| `GET /health/deep` | Authenticated check of D1, migrations and configuration. See above. |
| `GET /blocklist`, `POST /blocklist` | Signed block and unblock links. GET shows a confirmation page, POST changes the list. |
| `POST /telnyx/events` | The application's webhook URL. All Call Control events arrive here. |
| `POST /telnyx/insight` | Insight webhook. Stores the summary and emails it once. |

## Call flow

State between events travels in `client_state` (base64 JSON with the call control id and the step), so the flow also works while D1 is down.

| Event | What the Worker does |
| --- | --- |
| `call.initiated` (incoming) | Stores the call. Blocked number: `reject`, nothing else. Spam-flagged or over a spending limit: `answer` (voicemail). Otherwise: `answer` with `assistant.id`. |
| `call.answered` | Voicemail step only: `speak` the greeting. |
| `call.speak.ended` | Voicemail step only, and only if the greeting completed: `record_start` (mp3, single channel, beep, 120 seconds). |
| `call.recording.saved` | Stores the recording link and length, then `hangup`. |
| `call.conversation.start_failed` | Marks the call as voicemail (with the reason) and speaks the greeting. |
| `call.conversation.created` / `.ended` | Stores the conversation id and why it ended. |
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

Bindings: `DB` (D1) and `EMAIL` (Cloudflare Email Sending).
All Telnyx API calls live in `src/telnyx.ts` and time out after five seconds.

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
  Fetch the recording from the Telnyx portal or API afterwards.
