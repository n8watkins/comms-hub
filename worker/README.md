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

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | Returns `ok`. No data, no authentication. |
| `POST /telnyx/events` | The application's webhook URL. All Call Control events arrive here. |
| `POST /telnyx/insight` | Insight webhook. Stores the summary and emails it once. |

## Call flow

State between events travels in `client_state` (base64 JSON with the call control id and the step), so the flow also works while D1 is down.

| Event | What the Worker does |
| --- | --- |
| `call.initiated` (incoming) | Stores the call. Flagged: `answer`. Otherwise: `answer` with `assistant.id`. |
| `call.answered` | Voicemail step only: `speak` the greeting. |
| `call.speak.ended` | Voicemail step only, and only if the greeting completed: `record_start` (mp3, single channel, beep, 120 seconds). |
| `call.recording.saved` | Stores the recording link and length, then `hangup`. |
| `call.conversation.start_failed` | Marks the call as voicemail (with the reason) and speaks the greeting. |
| `call.conversation.created` / `.ended` | Stores the conversation id and why it ended. |
| `call.hangup` | Stores the final status, duration and hangup cause. |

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

D1 database `comms-hub-calls`, schema in `migrations/0001_init.sql`.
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

All of these are Worker secrets.
None of them are committed.
Their names are listed in `wrangler.jsonc` under `secrets.required` and in `../.env.pass`.

| Name | What it is |
| --- | --- |
| `TELNYX_API_KEY` | Telnyx API key, used to send Call Control commands. |
| `TELNYX_PUBLIC_KEY` | The account's webhook public key from Mission Control (base64, 32 bytes). |
| `ASSISTANT_ID` | The id of the Telnyx AI assistant "N8 Builds Receptionist". |
| `EMAIL_TO` | Where call summaries are sent. |
| `EMAIL_FROM` | The sender address, on a domain onboarded to Cloudflare Email Sending. |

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
5. Onboard the sending domain with `npx wrangler email sending enable <your domain>`.
   Add the DNS records it prints, and wait until the domain is verified.
6. Create the secrets in pass.
   `TELNYX_API_KEY` already exists.
   `pass-env set comms-hub/TELNYX_PUBLIC_KEY` stores the public key from Mission Control.
   Set `ASSISTANT_ID`, `EMAIL_TO` and `EMAIL_FROM` the same way.
7. Send each secret to the Worker, for example `pass-env pipe comms-hub/TELNYX_API_KEY -- npx wrangler secret put TELNYX_API_KEY`.
   Repeat for the other four names.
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

### Roll back

`pass-env run -- node scripts/telnyx-setup-receptionist.mjs <last 4 digits>` points the number straight at the assistant again.
The Worker can stay deployed.

## Not settled by the documentation

- How long Telnyx keeps an unanswered inbound call waiting for the `answer` command.
  The Worker answers within one request, and no waiting time is documented.
- Whether the assistant answer path starts the assistant before the first ring is heard, and whether `call.conversation.start_failed` can arrive before `call.answered`.
  If it does, the speak command fails and the event is retried.
- Whether `call.recording.saved` echoes the `client_state` of `record_start`.
  If it does not, the Worker looks up the stored route and call control id instead.
- Whether a flagged call really carries `call_screening_result` on `call.initiated`, and in which form.
  The stored payload field names will show it.
- The insight webhook shape in Telnyx's OpenAPI (`call.conversation_insights.generated`, inside a `data` object) differs from the one in the project notes (`conversation_insight_result`).
  The Worker accepts both.

## Things to know

- If the database is unavailable, the call is still answered and the whole flow still works.
- If `ASSISTANT_ID` is missing, callers get the voicemail instead of silence.
- There is no failover webhook URL.
  If the Worker is down, Telnyx cannot get a command back and the call fails.
- The recording link in `calls.recording_url` expires after ten minutes (Telnyx documents this).
  Fetch the recording from the Telnyx portal or API afterwards.
