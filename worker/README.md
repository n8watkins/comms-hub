# Call Worker

A small Cloudflare Worker that sits between Telnyx and the AI receptionist.
It is the first piece of the Comms Hub call-handling layer.

## What it does

Telnyx sends every inbound call on the professional number to this Worker as a TeXML voice request.
If Telnyx's spam screening flagged the call, the Worker plays a short voicemail greeting and records a message of at most two minutes.
Every other call is connected to the AI assistant (Juno).
Each call is written to a D1 table with its caller, time, screening result and route.
After each assistant call, Telnyx posts a summary (an "insight"), and the Worker emails it to the owner.

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | Returns `ok`. No data, no authentication. |
| `POST /telnyx/voice` | TeXML voice URL. Decides voicemail or assistant, records the call. |
| `POST /telnyx/status` | Status callback. Stores the final status and duration. |
| `POST /telnyx/recording` | Recording callback. Stores the recording id and URL of a voicemail. |
| `POST /telnyx/after-assistant` | The `action` URL of `<Connect>`. Stores why the assistant ended and hangs up. |
| `POST /telnyx/insight` | Insight webhook. Verifies the signature, stores the summary, emails it once. |

## Authentication

Telnyx documents Ed25519 signing on its webhooks and TeXML callbacks.
The headers are `telnyx-signature-ed25519` and `telnyx-timestamp`.
The signed message is the timestamp, a pipe, and the raw body.
The public key is shown in the Telnyx Mission Control Portal.
Timestamps more than five minutes away from now are rejected.

Telnyx does not say whether the TeXML voice URL fetch is signed.
So the TeXML routes accept a request when either check passes.
The first check is a valid Ed25519 signature.
The second check is a secret `k` query parameter that matches `WEBHOOK_TOKEN`, compared in constant time.
A request that carries signature headers that do not verify is always rejected.
The setup script puts the token in the voice URL and status callback.
The Worker also puts it in the recording and after-assistant URLs it returns inside TeXML.
The insight route accepts only a valid signature.
Each call row stores which method authenticated it in `auth_method`, so the first real call shows whether Telnyx signs voice requests.

## Spam flag detection

Telnyx documents three signals for a flagged call.
These are the caller name "SPAM LIKELY", the SIP header `X-Telnyx-Call-Screening: SPAM LIKELY`, and `call_screening_result` on the Call Control `call.initiated` event.
It does not document which of them reach a TeXML voice request.
`src/screening.ts` checks all plausible ones in one small function.
Each call row stores the names (never the values) of all request parameters in `param_names`.
After the first real calls, check which parameter carries the flag and simplify the function if you like.

## Data

D1 database `comms-hub-calls`, schema in `migrations/0001_init.sql`.
Times are UTC ISO-8601 strings.
Phone numbers are E.164.
The `calls` table has one row per call, keyed by the Telnyx call id.
The `insights` table has one row per conversation and records whether the email was sent.
A repeated voice request returns the route stored the first time and adds no row.
A repeated insight delivery never sends a second email.

## Secrets and variables

All of these are Worker secrets.
None of them are committed.
Their names are listed in `wrangler.jsonc` under `secrets.required` and in `../.env.pass`.

| Name | What it is |
| --- | --- |
| `TELNYX_PUBLIC_KEY` | The account's webhook public key from Mission Control (base64, 32 bytes). |
| `WEBHOOK_TOKEN` | A long random string shared with `scripts/telnyx-setup-routing.mjs`. |
| `ASSISTANT_ID` | The id of the Telnyx AI assistant "N8 Builds Receptionist". |
| `EMAIL_TO` | Where call summaries are sent. |
| `EMAIL_FROM` | The sender address, on a domain onboarded to Cloudflare Email Sending. |

Bindings: `DB` (D1) and `EMAIL` (Cloudflare Email Sending).

## Run the checks

```sh
cd worker
npm ci
npm test
npm run typecheck
npm run lint
```

Tests run inside the Workers runtime with a local D1 database.
They need no network and no secrets.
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
   `pass-env generate comms-hub/WEBHOOK_TOKEN` makes the token.
   `pass-env set comms-hub/TELNYX_PUBLIC_KEY` stores the public key from Mission Control.
   Set `ASSISTANT_ID`, `EMAIL_TO` and `EMAIL_FROM` the same way.
7. Send each secret to the Worker, for example `pass-env pipe comms-hub/WEBHOOK_TOKEN -- npx wrangler secret put WEBHOOK_TOKEN`.
   Repeat for the other four names.
8. Deploy with `npx wrangler deploy`, and note the Worker's URL.
9. Check the deployment.
   `curl <url>/health` must print `ok`.
   `curl -X POST <url>/telnyx/voice` must return HTTP 401.
10. Run the setup script, which changes the live number:
    `pass-env run -- node scripts/telnyx-setup-routing.mjs <url> <last 4 digits>`.
    Every line of its read-back must say `OK`.
11. Place a test call from another phone, and talk to the assistant.
    Hang up and wait a minute or two.
    The summary email should arrive.
12. Look at the first rows with `npx wrangler d1 execute comms-hub-calls --remote --command "SELECT call_sid, screening, route, auth_method, status, duration_secs, param_names FROM calls ORDER BY received_at DESC LIMIT 5"`.
    `auth_method` shows whether Telnyx signed the voice request.
    `param_names` shows which parameters Telnyx sends, including any spam signal.
13. Watch the logs with `npx wrangler tail` during the test calls.

### Roll back

`pass-env run -- node scripts/telnyx-setup-receptionist.mjs <last 4 digits>` points the number straight at the assistant again.
The Worker can stay deployed.

## Things to know

- If the database is unavailable, the voice route still answers the call.
- If `ASSISTANT_ID` is missing, callers get the voicemail instead of silence.
- If Telnyx's insight payload carries no id that matches a call, the Worker uses the most recent assistant call from the last three hours without a summary, and the email says the match is by time.
- There is no fallback voice URL.
  If the Worker is down, the call fails.
- The insight webhook shape in Telnyx's OpenAPI (`call.conversation_insights.generated`, inside a `data` object) differs from the one in the project notes (`conversation_insight_result`).
  The Worker accepts both.
