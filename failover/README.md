# Failover Worker

A second, very small Cloudflare Worker (`comms-hub-failover`) that keeps the phone line working when the main call Worker (`comms-hub-calls`, in `../worker`) fails.
It has two jobs.
It answers calls that Telnyx cannot deliver to the main Worker, and it checks the main Worker every five minutes and emails the owner when it breaks or recovers.

`wrangler.jsonc` here is a template with placeholder ids; your own KV id and main Worker address go in `wrangler.local.jsonc` (gitignored).
See the repository's README, "Run it on your own Telnyx account".

It is deliberately minimal.
It has no database and imports nothing from the main Worker.
Only two small files are copied on purpose: `src/auth.ts` (the Telnyx signature check) and `src/telnyx.ts` (the Call Control command client).
A bad change to the main Worker therefore cannot break the safety net.

## The backup route

Telnyx lets a Call Control application have a failover webhook URL next to its main one.
The field is `webhook_event_failover_url` on `PATCH /call_control_applications/{id}`, described in Telnyx's OpenAPI as "The failover URL where webhooks related to this connection will be sent if sending to the primary URL fails."
Telnyx's webhook documentation says an event goes to the failover URL "if that URL does not resolve, or your application returns a non 200 OK response".
`scripts/telnyx-setup-routing.mjs` sets it to this Worker's `/telnyx/events` when it is given the failover Worker's base URL as its third argument.

`POST /telnyx/events` checks the Telnyx Ed25519 signature exactly as the main Worker does.
Then:

| Event | What this Worker does |
| --- | --- |
| `call.initiated`, incoming | `answer` with the assistant attached (the same command as the main Worker, with a `command_id`). If that fails: plain `answer`, then `speak` a short apology. If the speak fails twice, `hangup`. If even the plain answer fails, nothing more (the call is gone or already answered). |
| `call.speak.ended` after the apology | `hangup`. |
| Anything else | Ignored, answer 200. |

Command ids start with `failover-`, so they never collide with the main Worker's.
A command error worth retrying (network, 429, 5xx) makes the route answer 500, so Telnyx delivers the event again.

If the main Worker is up but one event failed, Telnyx may send that one event here and later events to the main Worker.
That is why the main Worker understands the apology step: it hangs up when the apology has been spoken.
If the main Worker rejected a blocked caller and the reject command failed, it answers 200, so this Worker does not answer a blocked call.

## The health check

A cron trigger runs every five minutes (`*/5 * * * *`).
It calls the main Worker's `GET /health` (must be `200` and `ok`) and `GET /health/deep` with `Authorization: Bearer <HEALTH_TOKEN>` (must be `200` and `"ok": true`).
The deep check covers D1, the migrations, the email binding, the limit variables and every required secret.
A failing deep check names the failing checks in the email, and never any value.

The emails:

- One email "call Worker is failing" after two checks in a row failed (about ten minutes, so one slow answer sends nothing).
- Nothing more while the outage lasts, however many checks fail.
- One email "call Worker is healthy again" when a check passes after that.

If an email cannot be sent, the state is not changed, so the next run tries again.

State is one key in a Workers KV namespace (`STATE`).
KV was chosen over a D1 database because there is no schema or migration to keep alive, the state is one small value, and the cron trigger runs one check at a time, so nothing races.
The key is written only when the state changes, not on every run.
A D1 database would add a dependency on the thing the monitor is watching.

## Secrets and variables

| Name | Kind | What it is |
| --- | --- | --- |
| `TELNYX_PUBLIC_KEY` | secret | Same value as the main Worker: verifies Telnyx signatures. |
| `TELNYX_API_KEY` | secret | Same value as the main Worker: sends Call Control commands. |
| `ASSISTANT_ID` | secret | Same value as the main Worker. |
| `EMAIL_TO` | secret | Where alerts go. |
| `EMAIL_FROM` | secret | The sender address, on a domain onboarded to Cloudflare Email Sending. |
| `HEALTH_TOKEN` | secret | Same value as the main Worker's, for `GET /health/deep`. |
| `MAIN_URL` | variable | The main Worker's base URL, https only, no path. |

Bindings: `STATE` (KV) and `EMAIL` (Cloudflare Email Sending).
The names of the secrets are in `wrangler.jsonc` under `secrets.required` and in `../.env.pass`.

## Placeholders to fill in before deploying

- `kv_namespaces[0].id` in `wrangler.jsonc`: `REPLACE_WITH_KV_NAMESPACE_ID`.
- `vars.MAIN_URL` in `wrangler.jsonc`: `https://comms-hub-calls.REPLACE_WITH_SUBDOMAIN.workers.dev`.

If `MAIN_URL` is still a placeholder, the health check fails and sends the "failing" email, which is the right signal.

## Run the checks

```sh
cd failover
npm ci
npm test
npm run typecheck
npm run lint
```

The tests run inside the Workers runtime with a local KV namespace and a fake Telnyx API and a fake main Worker.
They need no network and no secrets.
After changing `wrangler.jsonc`, run `npm run types`.

## Deploy

Deploy the main Worker first (see "Deploy the whole batch" in `../worker/README.md`), because this Worker's deep check needs `/health/deep`, which reports `migrations` false until migrations 0002 to 0006 are all applied.

1. Create the KV namespace: `npx wrangler kv namespace create comms-hub-failover-state`.
   Put the printed id into `wrangler.jsonc`.
2. Put the main Worker's base URL into `vars.MAIN_URL`.
3. Make sure the six secrets exist in pass (`pass-env check`).
   `HEALTH_TOKEN` must be the same value the main Worker uses.
4. Deploy with its secrets: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs failover`.
5. Check `curl <failover url>/health` prints `ok`, and `curl -X POST <failover url>/telnyx/events` answers 401.
6. Point the application at it: `pass-env run -- node scripts/telnyx-setup-routing.mjs <main url> <last 4 digits> <failover url>`.
   The read-back line for the failover webhook must say `OK`.

The deploy order of everything: migration, secrets, main Worker, failover Worker, setup script.

## Test with a real call

- Backup route: temporarily make the main Worker fail, for example by deploying it with a wrong `TELNYX_PUBLIC_KEY` secret (every event then gets 401, which is not 200 OK), and call.
  Telnyx should send the event here, and the assistant should answer.
  Restore the secret and deploy again.
  Whether Telnyx treats a 401 as failure, and how quickly it tries the failover URL, is not settled in the documentation, so this test shows the real behavior.
- Apology: temporarily set this Worker's `ASSISTANT_ID` secret to a made-up id and repeat the call.
  The call should be answered, the apology spoken, and the call ended.
- Health alert: with the main Worker broken as above, wait for about ten minutes.
  One "failing" email should arrive, and none after it.
  Fix the main Worker.
  One "healthy again" email should arrive within five minutes.
- Watch the logs with `npx wrangler tail comms-hub-failover`.

## Roll back

`pass-env run -- node scripts/telnyx-setup-routing.mjs <main url> <last 4 digits>` with no third argument leaves the failover webhook as it is, so to remove it, clear `webhook_event_failover_url` in the Telnyx portal or send `PATCH /call_control_applications/{id}` with an empty value.
To stop the emails, remove the cron trigger from `wrangler.jsonc` and deploy, or delete the Worker in the Cloudflare dashboard.
The main Worker does not depend on this one.

## Not settled by the documentation

- How long Telnyx waits for the primary URL before it uses the failover URL, and whether a timeout counts.
  The documentation names only "does not resolve" and "a non 200 OK response".
- Whether Telnyx sends the later events of a call (answered, speak ended, hangup) to the primary URL first or stays on the failover URL after one failure.
- Whether the apology can be spoken right after the `answer` command returns, before the `call.answered` event.
  The Worker retries the speak once after a short pause, and hangs up if that fails.
