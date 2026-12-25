# Call Worker

A Cloudflare Worker that sits between Telnyx and the AI receptionist (Hazel).
It decides what happens to every call on the professional number, rings the owner first when that is switched on, gives the assistant what it may know about the caller and the owner's calendar, and tells the owner afterwards by email and on a private call page.
The safety-net Worker that answers when this one is down lives in `../failover` and has its own README.

Your own ids and addresses go in `wrangler.local.jsonc` (a gitignored copy of `wrangler.jsonc`, which is only a template), and every `wrangler` command below that reads the configuration takes `-c wrangler.local.jsonc`.
Commands written `pass-env run -- <command>` are the maintainer's way of putting secrets into the environment; `node --env-file=.env <command>` does the same from a file (`.env.example` lists the names).
The first-time setup is in the repository's README, "Run it on your own Telnyx account".

Nothing in this folder connects to Google, or rings the owner, until the owner switches it on.
With the defaults (`RING_MODE` `off`, no Google secrets), every call behaves as it did before human-first routing and Google existed.

## How a call is handled

The professional number points at a Telnyx Voice API (Call Control) application.
Telnyx sends every call event to `POST /telnyx/events` as signed JSON, and the Worker answers with Call Control commands.
On `call.initiated` the Worker decides, in this order:

1. Blocked number: the call is rejected without being answered (`reject`, SIP 603), so it costs nothing.
   The call is stored with route `blocked`.
2. Voicemail list: the caller gets voicemail straight away (`fallback_reason` `voicemail_list`), with no assistant and no ringing.
   The block list is checked first, so a number on both lists is blocked.
3. Spam flag: Telnyx's screening marked the call as likely spam, so the caller gets voicemail.
4. Spending limit: the estimated assistant spend for today or this month is at its limit, so the caller gets voicemail (`fallback_reason` `daily_limit` or `monthly_limit`) and the owner gets one email per period.
   The same happens, without an email, when `MAX_OPEN_ASSISTANT_CALLS` assistant calls are already open (`open_calls_limit`), or when the limits cannot be read (`limit_unavailable`).
5. Ring the owner (only when `RING_MODE` is not `off`, outside quiet hours and with `DND` `off`): the caller's leg is left unanswered and keeps hearing ringback while the Worker dials the owner's phone app, then his cell with "press 1 to accept".
   When the owner accepts, the two are bridged and the call gets route `human`.
   Nothing else happens on that call: no assistant, no summary, no tools, no Google request, no email.
6. The assistant: the caller is answered with the assistant attached (route `assistant`), once the limits of step 4 have been checked again in one statement that also counts the call (see "Spending limit").
   At its start Telnyx asks `POST /telnyx/variables` for the caller card (who this probably is, from the owner's Google contacts), and during the call the assistant may use the two calendar tools (`find_times`, `hold_time`).
7. Voicemail fallback: if the assistant cannot be attached, or cannot start, the caller hears the voicemail greeting and may leave a message of up to two minutes (route `voicemail`).
   The caller is never left in silence.

After the call:

- An assistant call: the transcript is stored, the Worker hangs up when the assistant stops (unless it handed the call on), the recording is copied to R2, Telnyx posts a summary (an "insight"), and the Worker emails it to the owner once.
  The email can carry a proposed time to confirm and a Save contact link (see "Google contacts and calendar").
- A voicemail: the recording is copied to R2 and the owner gets one voicemail email.
- Every call has a private call page behind a signed link.

If D1 cannot be read or written, a call is still handled: the block list and the voicemail list fail open, ringing the owner is skipped, the spending limit fails to voicemail (the caller hears the greeting and may leave a message, `fallback_reason` `limit_unavailable`), and the call flow carries its state in `client_state`.
The spending limit fails to voicemail, not to the assistant, because a voicemail costs a few cents at most and still serves the caller, while the assistant with no working limit could run without any bound for as long as D1 is down.

## Guardrails

### Block list

The table `blocked_numbers` holds E.164 numbers, an optional note and a UTC creation time.
A call from a blocked number gets one command, `reject` with `cause` `CALL_REJECTED` and a `command_id`.
If the reject command fails, the Worker logs it and still answers 200: a 5xx would send the event to the failover Worker, which would answer the call.

Blocking and unblocking happen through signed links.
A link has four fields: the action (`block`, `unblock`, `voicemail` or `unvoicemail`), the number, an expiry (30 days for email links, one day for the button on a result page) and an HMAC-SHA256 signature made with `LINK_SECRET`, checked in constant time.
Opening the link (GET) only shows a confirmation page with the number as the owner reads it ("Block (555) 555-0100?") and a button.
Only the button, which sends a POST with the same signed fields, changes the list, so an email scanner that opens links cannot block a number.
After a change, the page says what happened and offers the opposite action.

To block a number that never called, make a link by hand: `pass-env run -- node scripts/comms-block.mjs block +15555550100 <this Worker's base URL>`.
The script only computes the signature and calls no network service.
Use `unblock` to make an unblock link.

### Voicemail list

The table `voicemail_numbers` (migration 0008) holds the numbers that skip the assistant: E.164, an optional note and a UTC creation time.
A call from a listed number is answered with the voicemail greeting, as on the other voicemail paths, and stored with route `voicemail` and `fallback_reason` `voicemail_list`.
The owner's phones are not rung and the spending limit is not checked; the caller may leave a message, and the owner gets the voicemail email as usual.
It costs about $0.01 a call (a short answered call, the greeting and the recording), where Block costs nothing.

The list is enforced by the Worker on `call.initiated`, never by the assistant, and only after the block list: a number on both lists is rejected.
A D1 failure, or a database without migration 0008, fails open: the call goes on as if the number were on neither list.

Every call email and the call page offer the two actions in the next step, Block and Send to voicemail, with words on what each does: buttons when the call is flagged, silent or possible spam or the number is already on a list, quiet links on an ordinary call; for a number already on a list, its undo (Unblock, Let Hazel answer) takes its place.
They use the same signed links as the block list (actions `voicemail` and `unvoicemail`): GET shows a confirmation page, only the POST changes the list.
Putting a number on one list takes it off the other.

`GET /lists/<expiry>/<signature>` shows both lists, each number with its undo button, and changes nothing.
The link is signed over `lists`, `owner` and the expiry, so no other signature is valid for it; the result pages and the call page link it (or the Hub's `/blocked` page when `HUB_URL` is set).

### Carrier verification

Caller ID can be faked, so the carrier's STIR/SHAKEN verdict is the owner's only outside signal that a number is real.
Telnyx's Call Control webhook schema documents two fields on `call.initiated`: `shaken_stir_attestation` ("SHAKEN/STIR attestation level", for example `A`) and `shaken_stir_validated` ("Whether attestation was successfully validated or not").
Telnyx sends them only when the Call Control application has inbound `shaken_stir_enabled` ("When enabled Telnyx will include Shaken/Stir data in the Webhook for new inbound calls", default `false`).
`scripts/telnyx-setup-routing.mjs` turns it on for "<prefix> Calls" (`inbound.shaken_stir_enabled: true`, sending the other inbound settings back unchanged) and reads it back.

The Worker stores the first values it sees in `calls.caller_attestation` (`A`, `B` or `C`, upper-cased; anything else is dropped) and `caller_attestation_validated` (1, 0 or empty), on every route including blocked calls.
Emails, the call page and the plain text show it beside the number the call came from, in plain words:

| Stored | Shown |
| --- | --- |
| `A` (validated, or not said) | Number verified by carrier (green) |
| `B` | Partly verified |
| `C`, or any failed validation | Not verified (amber) |
| nothing | No verification sent |

### Spending limit

The Worker estimates what assistant calls cost from its own D1 history.
A call counts from the moment the Worker gives it to the assistant (`assistant_started_at`, migration 0022); calls stored before that migration count once answered.
Billed minutes are a call's length rounded up to a whole minute (at least one), times `ASSISTANT_CENTS_PER_MINUTE`.
The length counts from the answer when the answer is known, so the time a caller waited while the owner's phones rang is not counted; otherwise it counts from the first event of the call.
A call without a known length (still running, or its hangup event never arrived) counts at the assistant's maximum length, 6 minutes (`ASSISTANT_MAX_SECS` in `src/limits.ts`, the `time_limit_secs` of `assistant/receptionist.json`; a test fails when the two differ).
"Today" and "this month" are in the America/Los_Angeles time zone, including the change between standard and daylight time.
At or over a limit, the next call goes to voicemail; calls in progress are not interrupted.
If both limits are exceeded, the reason stored is `monthly_limit`.
Calls the owner answered himself are never counted.

At most `MAX_OPEN_ASSISTANT_CALLS` (3) assistant calls may be open at the same time; the next caller gets voicemail with `fallback_reason` `open_calls_limit`, and no email.
A call is open from the moment it is given to the assistant until its hangup is stored.
A call with no hangup 11 minutes after it was given to the assistant (the 6 minute maximum plus a 5 minute margin, `OPEN_CALL_MARGIN_SECS`) is taken as over: it no longer holds a place, and still counts at 6 minutes.

The decision to give a call to the assistant is one conditional `UPDATE` (`claimAssistant` in `src/limits.ts`): it sets `assistant_started_at` only if, at that instant, both estimates are under their limits and fewer than `MAX_OPEN_ASSISTANT_CALLS` calls are open.
D1 runs one statement at a time, so of many calls arriving together only as many as fit get the assistant; the rest get voicemail (tested with a burst of parallel `call.initiated` events in `test/limits-open.test.ts`).
After ringing the owner's phones, the claim is made again when the ringing falls through to the assistant, since other calls may have taken the places meanwhile.
A redelivered event of a call that already has the assistant keeps its place.
So a burst can pass the daily limit by at most one call's 6 minutes (34 cents at the default rate), and never with more than `MAX_OPEN_ASSISTANT_CALLS` calls at once.

If the limits cannot be read or the claim fails (D1 trouble), or the call's row could not be stored, the caller gets voicemail with `fallback_reason` `limit_unavailable`, never the assistant and never silence.

The first time a limit is hit in a day (or month), the owner gets one email, claimed in D1 first (`limit_alerts`), so overlapping calls send exactly one.
If the email fails, the claim is released and the next call tries again; a claim older than two minutes may be taken again.
A missing, negative or non-numeric limit falls back to the default, and a limit of `0` sends every call to voicemail.
`MAX_OPEN_ASSISTANT_CALLS` must be a whole number (otherwise 3); `0` sends every call to voicemail.
The estimate is not Telnyx's invoice: check the real spending in the Telnyx portal and adjust the rate if it drifts.

What this limit does not count, each with its own bound:

- Voicemail calls: the greeting, a recording of at most 120 seconds and the transcript, a few cents each at most (see "Voicemail transcripts"); a flood of them is not capped by the Worker.
- Ringing the owner: the caller's leg waits unanswered while the app and the cell ring, and the owner's legs cost the per-minute rates in "Ringing the owner first"; a call the owner answers costs about a cent a minute and is never counted here.
- Calls the owner places from the app: Telnyx's own daily spending cap on the outbound voice profile (5 USD, `scripts/telnyx-setup-calling.mjs`) and the 4 hour limit per call.
- Texts: Telnyx's daily spending cap on the messaging profile (2 USD) and the Worker's `TEXT_DAILY_CAP`.

### Deep health check

`GET /health/deep` needs the header `Authorization: Bearer <HEALTH_TOKEN>`.
It returns JSON with `ok` and one boolean per check, and never a secret value: 200 when everything passes and 503 otherwise.
The checks are `d1`, `migrations` (every migration from 0002 to 0023 is applied, one probe each; 0021 only while `TEXTING` is on), `email_binding`, `limits_config` (the three limit variables are usable numbers and `MAX_OPEN_ASSISTANT_CALLS` a whole number), `ring_config` (the ring variables are usable and every phone `RING_MODE` names has its secret), `transcription_config` (voicemail transcripts are off, or on with the `AI` binding) and one entry per required secret (present and not empty).
It does not check the R2 bucket or the Google connection: a missing bucket shows as `recording_copy_error` in the logs, and a broken Google connection as `invalid_grant`.
The failover Worker calls it every five minutes.
The `migrations` check includes `0014` (`db_backups`), `0015` (`balance_checks`, `balance_alerts`), `0016` (`owner_settings`) `0017` (`device_tokens.push_token`, `push_sends`), `0019` (`bookings.rescheduled_at`) `0022` (`calls.assistant_started_at`) and `0023` (the retention tables and columns), so apply those migrations before deploying the Worker that carries them, or the check fails and the failover Worker sees an unhealthy main Worker.
One more entry, `push_config`, says whether phone notifications are set up (`FCM_SERVICE_ACCOUNT` is present and readable); it is reported only and never makes `ok` false, because the Worker works without it.

### Nightly database backup

The call history, block and voicemail lists, contacts cache, bookings and app-build records all live in the one D1 database.
Without this job nothing outside D1 holds a copy.

**What D1 already gives, and what it does not (Cloudflare docs, read 2026-12-09):**
- D1 Time Travel restores the database to any minute within the last 7 days on the Workers Free plan and 30 days on Workers Paid, at no cost (`developers.cloudflare.com/d1/reference/time-travel/` and `/d1/platform/limits/`).
  It covers a bad migration or a bad `DELETE`.
  It does not outlive those windows, it cannot be browsed (only restored over the live database, at most 10 restores per 10 minutes), and it does not bring back a deleted database.
  The same page points to exporting into R2 "if you wish to store a state of your D1 database for longer than 30 days".
- A Worker cannot export a whole database through its binding.
  The binding's `dump()` "only works on databases created during D1's alpha period" (`/d1/worker-api/d1-database/`), and this database is a current one.
  The documented export is the REST API and `wrangler d1 export`, which need a Cloudflare API token.
  What a Worker can do is read tables one by one through the binding, and `batch()` runs its statements "in one SQLite transaction", so every table in a batch is from the same instant.

**What the job does.**
The cron job `db_backup` runs every 15 minutes like the others, and acts on the first run at or after `BACKUP_TIME` (default `03:00`, America/Los_Angeles) once per Los Angeles day:
1. It claims the day in D1 (`db_backups`, migration 0014), the same pattern as the daily list of calls, so two runs write one copy.
2. It reads the schema from `sqlite_master`, then reads every table in one batch together with a second look at the schema (if a migration landed in between, the run fails as `schema_changed` and the next run tries again).
   The tables come from the database itself, so a table a later migration adds is backed up with no list to update.
   SQLite's own (`sqlite_*`) and Cloudflare's (`_cf_*`) tables are skipped; wrangler's `d1_migrations` is kept, so a restored database knows which migrations it has.
3. It writes one SQL file (`PRAGMA defer_foreign_keys`, the CREATE statements, one `INSERT` per row on one line, then the indexes, triggers and views), gzip-compressed, to the `comms-hub-db-backups` bucket as `daily/<day>.sql.gz`, and checks the stored size.
4. It deletes the copies beyond the newest `BACKUP_KEEP_COPIES` (default 14).

**Why this design.**
It needs nothing the account does not already have: the cron, D1 and R2 bindings are in place, it costs nothing, and no key exists that could be stolen.
The alternatives were rejected:
- A GitHub Action running `wrangler d1 export` needs a Cloudflare API token in the secrets of a public repository, which the owner has not approved.
- A Workflow that calls the D1 export REST API (the Cloudflare example) needs the same kind of token stored in the Worker, and a second moving part.
- Relying on Time Travel alone leaves nothing after 7 days (free) or 30 days (paid) and nothing outside Cloudflare's D1.
The price is a size ceiling: one run holds the database in memory (128 MB per Worker run), so the job refuses a database over 20 MB (`too_large`, the step word logged and emailed).
The live database was about 0.4 MB on 2026-12-09, so that is far away; if it ever fails that way, switch to the REST export in a Workflow.
To give warning well before that, a successful backup whose dump is at 70% of the ceiling (14 MB) emails the owner once that month, and again in the same month if it passes 90% (`storage_alerts`, migration 0023); the apps' storage view shows the same share.
Choosing shorter periods for transcripts and summaries is what makes the database smaller; audio is in R2 and does not count.
On the Workers Free plan a cron run has only 10 ms of CPU time (Workers limits page), and compressing and encoding a large dump takes CPU; on Workers Paid the limit is 30 seconds by default.
If the job fails on a plan with the free limit, the failure shows up as a failed day and an email, not as a problem for calls.

**Only its own files can be deleted.**
The job is bound to a bucket of its own and is never given the recordings or app-build buckets.
Within that bucket it only ever lists the prefix `daily/` and only deletes a key that matches exactly `daily/YYYY-MM-DD.sql.gz`; any other object (a note someone saved there, a `.bak`) is left alone.
`test/backup.test.ts` proves that with unrelated keys in the same bucket.

**Cost.**
14 copies of the 0.4 MB database compress to well under 1 MB each, so the bucket holds a few megabytes.
R2's free allowance is 10 GB-month, shared with call recordings and app builds, and 1 million write and 10 million read operations a month; the job makes about 4 operations a day (a list, a put, a head, a delete).
So it costs $0.00.
At R2's published standard price ($0.015 per GB-month, rising to $0.0185 for new subscriptions from 2027-01-01) even 100 MB of copies would be about 2 cents a month.
Call recordings are out of scope: they are in R2 already, and how long they are kept is the owner's choice (see "Retention and storage").

**When it fails.**
A failed run never touches calls: it is its own cron job, and one failing job cannot stop the others.
It logs one line, `db_backup_failed`, with the day, the attempt and a fixed step word (`schema`, `too_large`, `schema_changed`, `read`, `encode`, `upload`, `verify`), never a message, a number or a row, and stores the same word in `db_backups.error_code`.
A failed day is tried again by the next cron runs, four times in all.
After `BACKUP_ALERT_AFTER_DAYS` (default 2) failed days in a row the owner gets one email through the same email path as the other alerts; no more until a day succeeds and a later streak fails again.
If the email itself cannot be sent, the next cron run of that day tries again.
Look at the days with `npx wrangler d1 execute comms-hub-calls --remote --command "SELECT day_key, status, attempts, bytes, error_code FROM db_backups ORDER BY day_key DESC LIMIT 10"`.

**Restore (only ever into a new local database).**
1. Download one copy (read-only). Pick the day from the `db_backups` query above (its `object_key` column is the key):
   `npx wrangler r2 object get comms-hub-db-backups/daily/2026-12-09.sql.gz --remote --file backup.sql.gz`
2. Load it into a folder that does not exist yet, from the `worker` folder:
   `node scripts/restore-backup.mjs backup.sql.gz ./restored-db`
   The script gunzips the file, runs it with `wrangler d1 execute --local --persist-to ./restored-db`, and compares each table's row count with the count written at the end of the backup.
   It refuses a folder that is not empty and has no way to reach the live database.
3. Look at the data: `npx wrangler d1 execute comms-hub-calls --local --persist-to ./restored-db --command "SELECT COUNT(*) FROM calls"`.
Putting restored data back into the live database is a separate decision: copy the rows you need with `INSERT` statements, or create a new D1 database from the file (`wrangler d1 execute <new db> --remote --file`), and point the binding at it deliberately.
The copy includes the `db_backups` row of the day it was taken (it shows as `running`); that is expected.
`test/backup.test.ts` loads a dump into a fresh database and compares every row of every table, with awkward text (quotes, line breaks, `;`, `--`, emoji) included.

### Low-balance alert

Telnyx is prepaid: when the balance runs out, the phone line goes quiet.
The cron job `balance_check` reads the balance once a day and emails the owner when it is low.

**What it does.**
On the first cron run at or after `BALANCE_CHECK_TIME` (default `09:00`, America/Los_Angeles) each Los Angeles day, the job claims the day in D1 (`balance_checks`, migration 0015), calls `GET https://api.telnyx.com/v2/balance` with the existing `TELNYX_API_KEY`, and compares `balance` with `LOW_BALANCE_DOLLARS`.
Telnyx's "Make the first API request" page shows the answer as `{"data": {"record_type": "balance", "pending": "10.00", "balance": "300.00", "credit_limit": "100.00", "available_credit": "400.00", "currency": "USD"}}` and says to "treat monetary values as decimal strings".
The job reads `balance` (the money on the account; `available_credit` also adds a credit limit that a prepaid account does not have), requires `currency` to be `USD`, and turns the string into whole cents without floating point.
The live answer was checked on 2026-12-09 with `pass-env run -- node scripts/telnyx-balance.mjs` (read-only): the fields are `pending`, `credit_limit`, `balance`, `currency`, `available_credit`, `frozen` and `record_type`.
The Telnyx docs do not define each field separately, so `balance` as "money on hand" is the reading that matches the live account (`balance` equals `available_credit` while `credit_limit` is 0).

**One email per low period.**
The first day the balance is found below the threshold, the job opens a period (`balance_alerts`) and sends one email: the balance in dollars, the alert level, how many days that is at the daily spending limit, and what to do.
It claims the email in D1 before sending, so overlapping runs send one.
While the period is open, a day with a low balance sends nothing.
The period closes on the first day the balance is found at or above the threshold, and only then can the next low balance email again.
A balance exactly at the threshold is not low.
If the email cannot be sent, the period is released and the next cron run tries again.

**The threshold, `LOW_BALANCE_DOLLARS`, defaults to $4.**
The account already has Telnyx automatic top-up on (read live 2026-12-09: it adds $10 when the balance falls below $5, and the saved payment method pays).
So the alert does not duplicate the top-up.
What it adds is the case the top-up cannot report: a declined or expired card, a closed payment method, or a top-up that never fires, where the balance keeps falling and the line goes quiet with no warning.
For that reason the threshold sits below the $5 top-up trigger: while the top-up works, the balance is topped up before it reaches $4, and an email means the top-up failed.
$4 is also more than a day of the assistant's worst case: the Worker's own cost estimate caps assistant spend at `DAILY_LIMIT_CENTS` (300, that is $3) a day, so a balance at $4 still covers a day at the limit, and the daily check has time to be read.
If automatic top-up is switched off (`node scripts/telnyx-auto-topup.mjs off`), raise the value (about three days at the daily limit is $10) because nothing else would add money; if the top-up trigger changes, keep this value below it.
`0` switches the alert off, and a value that is not dollars falls back to $4 and is logged as `config_error`.
Check the account's top-up and balance any time with `pass-env run -- node scripts/telnyx-balance.mjs`.

**When the read fails.**
A failure never touches calls and never emails by itself.
It is logged as `balance_check_failed` with the day, the attempt and one fixed word (`no_key`, `network`, `auth`, `http`, `format`, `currency`, `email`), never Telnyx's own text, and stored in `balance_checks.error_code`.
The next cron runs retry the day, four times in all, then stop until the next day, so a Telnyx outage is not asked every 15 minutes.
Only after 3 failed days in a row does the owner get one "the balance check is failing" email (a check that quietly stopped working would protect nothing); no more until a check succeeds and a later streak fails again.
Inspect the days with `npx wrangler d1 execute comms-hub-calls --remote --command "SELECT day_key, status, attempts, balance_cents, error_code FROM balance_checks ORDER BY day_key DESC LIMIT 10"` (`balance_cents` is whole cents, as stored).
`frozen` (an account Telnyx has frozen) is also in the answer; the job does not use it.

### Safety net

If this Worker is down, or answers an event with something other than 200, Telnyx sends the event to the failover Worker (`../failover`), which answers with the assistant or a short apology.
It never rings the owner: it ignores every event of the owner's legs (tested in `../failover/test/ring-events.test.ts`).

## Ringing the owner first

The owner's decision: ring his phone app first; if the app does not answer, ring his cell as a backup with "press 1 to accept", so carrier voicemail can never take the call; then the AI receptionist.
It is switched off by default (`RING_MODE` `off`), and then every call goes to the assistant as before.

### What happens on a call

1. `call.initiated` passes the block list, the spam flag and the spending limit.
2. The caller's leg is not answered.
   The caller keeps hearing ringback, is not billed as an assistant call, and cannot reach anyone's voicemail.
   The call row has no route yet, so the assistant's tools refuse it.
3. App step: the Worker dials `APP_SIP_URI` (Dial, `POST /calls`) for `RING_APP_SECS` seconds.
   The caller's own number stays the caller id, and the ring screen shows the caller's name when one is known (see "The caller's name on the app" below).
   When the app answers, the Worker bridges the app's leg to the caller.
4. Cell step: the Worker dials `OWNER_CELL` for `RING_CELL_SECS` seconds.
   When the cell answers, it hears "Call for <OWNER_NAME>. Press 1 to accept." ("Incoming call. Press 1 to accept." when `OWNER_NAME` is empty) (`gather_using_speak`, one digit, a five second wait, played at most twice).
   Only a 1 bridges the call.
   Any other key, no key, or a voicemail greeting (which cannot press 1) hangs the cell leg up.
5. When nobody accepts, the caller is answered with the assistant attached, exactly as without this feature, including the voicemail fallback.

A step is skipped when its secret is missing or malformed (logged as `config_missing` or `config_error`, and `ring_config` fails in `/health/deep`).
`app_then_cell` with only `OWNER_CELL` set rings only the cell.
A phone that cannot be dialed at all is skipped at once.
The human steps are skipped during quiet hours (`QUIET_START` to `QUIET_END`, America/Los_Angeles, or the owner's own hours when he saved them, see below), always when `DND` is `on`, and whenever D1 cannot be read or written at `call.initiated`, because without D1 a ringing leg could not be found again to cancel it.

### The caller's name on the app

The app's Dial carries `from_display_name`, which the app shows as the caller's name on the ring screen, in the notification and to Android's call handling (`src/ringname.ts`).
Telnyx's Dial reference (developers.telnyx.com/api-reference/call-commands/dial, read 2026-12-13): "The `from_display_name` string to be used as the caller id name (SIP From Display Name). The string should have a maximum of 128 characters, containing only letters, numbers, spaces, and -_~!.+ special characters. If ommited, the display name will be the same as the number in the `from` field."

The name is, in order:

1. The owner's Google contact for the caller's number, from the contacts cache in D1 (its name, or its organization when it has no name); Google itself is never asked while the phone rings.
2. The name the carrier sent with the call (`caller_id_name`), unless it is only the number or a placeholder such as "WIRELESS CALLER" or "UNAVAILABLE".
3. Nothing: the app shows the number, as before.

The lookup may take at most 300 milliseconds (`RING_NAME_BUDGET_MS`); a slower or failed lookup goes on without the contact's name, and the ring is never delayed past that or skipped.
The name is made safe for Telnyx: accents are dropped (José becomes Jose), apostrophes removed, every other character outside letters, numbers, spaces and `-_~!.+` (quotes, commas, brackets, control characters, other scripts) becomes a space, and it is cut to 40 characters.
A name with no letter left is not sent, so a name written only in another script shows the number.
If Telnyx refuses the Dial with 400 or 422 while a name is on it, the app is dialed again at once without the name, so a name can never cost the ring.
The cell step never gets a name, and calls that are not rung (`RING_MODE` `off`, quiet hours, the receptionist) are unchanged.

Caller ID can be faked, so a name found by number is only as good as the number.
When the carrier says the number is not verified (STIR/SHAKEN attestation `C`, or `shaken_stir_validated` false, see "Carrier verification"), the name ends with " - not verified", for example "Jordan Sample - not verified"; the name is shortened first so the marker always fits.
Attestation `A` or `B`, or no attestation at all, carries no marker.
Calls that arrive without attestation (from carriers or networks that do not sign calls) are common and say nothing either way, and `B` is usual for calls from business phone systems, so marking those would put a warning on ordinary calls from real clients and teach the owner to ignore it.

### Ringing hours set from the app

The owner sets when calls ring him from the Android app (Settings, Hours), so changing them needs no deploy.
One row in D1 (`owner_settings`, migration 0016) holds the switch `takeAll` ("the receptionist takes everything until I turn this off") and a list of named schedules, stored in the `schedule` JSON column as `{"schedules": [...]}`.
A schedule is `{id, name, days, start, end, enabled}`: `days` are the days it starts on (0 Monday to 6 Sunday), and `enabled` is its own on/off switch.
Times are minutes after midnight, America/Los_Angeles wall clock, so 9:00 to 17:00 stays 9:00 to 17:00 on the days the clocks change.
A schedule includes its start and excludes its end; an end of 1440 means midnight at the end of the day.
A schedule whose end is at or before its start runs past midnight: Friday 22:00 to 02:00 rings from Friday 22:00 to Saturday 02:00 (Sunday runs into Monday).
Schedules may overlap; the enabled ones add up, and any one of them rings.
At `call.initiated` the Worker reads the row with one query.
When `takeAll` is on, or the moment is outside every enabled schedule, the call skips ringing and goes to the receptionist, as it does in quiet hours.
With a row saved, the schedules replace `QUIET_START` and `QUIET_END`; no enabled schedule means the owner is never rung.
A row saved by the first app builds holds seven lists of ring windows instead; it is still read, as one schedule per distinct window, so no data conversion or new migration is needed.
With no row, the variables decide exactly as before, so deploying this changes nothing until he saves something.
`RING_MODE` `off` and `DND` `on` always win over the saved hours, and the row is not read at all in those cases.
When the row cannot be read (for example before migration 0016 is applied), the call is handled by the variables and the Worker logs `ring_hours_read_failed`.

`GET /api/settings/ringing` and `PUT /api/settings/ringing` need the same sign-in as the rest of the owner API.
`PUT` takes `{takeAll: boolean, schedules: [...]}`, at most 28 schedules, each with a unique `id` (letters, digits, `-` or `_`), a name of 1 to 40 characters, at least one day with none repeated, `start` 0 to 1439 and `end` 1 to 1440 in whole minutes, not equal, and `enabled`.
It answers 400 with `bad_settings` and one plain sentence, and changes nothing, when any of that does not hold.
For the first app builds it still takes `{takeAll, days: [...]}` (seven days, Monday first, each up to four `{start, end}` windows that do not overlap) and saves it as schedules.
Both routes answer `{takeAll, schedules, days, saved, updatedAt, ringsNow, reason, message}`, where `days` are the ring windows of each weekday that the enabled schedules add up to.
`saved` is false while nothing is stored; `schedules` then holds one suggested schedule, "Ring me", every day, from the end of the server's quiet hours to their start.
`reason` is one of `off`, `dnd`, `take_all`, `in_hours`, `outside_hours`, `quiet_hours` or `open_hours`, and `message` is a sentence the app can show as it is, such as "Ringing you now." or "The receptionist is taking calls: outside your hours."

When the owner accepts, the call row gets route `human`, `answered_by` (`app` or `cell`), `app_ring_secs` and `cell_ring_secs`, and the usual final status and length from the caller's `call.hangup`.
Calls the owner takes are not recorded and get no email; they show on the call page (and in the Hub app) as "You answered on the app" or "You answered on your cell" with the ring times.
A call that fell through to the assistant also carries the ring times, which its summary email and call page show ("App rang 15 s").

### Every leg ends with the other side

- The caller hangs up while a phone rings or the prompt plays: the caller's `call.hangup` names the ringing leg (in its `client_state`, set with `client_state_update`, or in `calls.human_leg_control_id` when that is missing), and the Worker hangs that leg up at once.
- The owner hangs up after the bridge: the Worker hangs up the caller's leg too, so it is never left connected to nobody.
- The caller hangs up after the bridge: the owner's leg is hung up too.
- The owner's leg fails after the bridge: the caller's leg is hung up as above, and the assistant does not take over.
- A leg answered just as the caller left: the bridge fails, the leg is hung up, and nothing else rings.

### Ordering and duplicates

Only one event moves a call to its next step: the `call.hangup` of a leg that was never bridged.
Before ringing the next phone or answering with the assistant, the Worker checks that this leg is still the current one, that the call has no route yet and is not completed (D1), and that the caller's leg is still alive (`GET /calls/{call_control_id}`).
If neither D1 nor Telnyx can tell, it carries on: ringing once more is better than leaving a caller with nobody to answer.
So a repeated event, a late end of an earlier leg, or a hang-up racing an answer cannot ring a phone twice or attach the assistant twice.
Every command carries a `command_id` (`ring-app-<session>`, `ring-cell-<session>`, `ring-gate-<session>`, `bridge-<session>`, `ring-cancel-<session>`).
The owner's legs keep their state in `client_state` (`h_ring`, `h_gate`, `h_live`) and never get a call row of their own; the caller's leg carries `h_wait` while a phone rings.
If D1 fails while a phone rings, the call still completes from `client_state` alone.

### How long the caller waits

The ring times are clamped to 5 to 45 seconds each.
With the defaults the longest wait before the assistant answers is about 15 (app) + 20 (cell) + up to about 16 seconds of prompt, so under a minute; the hard ceiling is about 45 + 45 + 16 seconds.
How long an unanswered inbound leg may wait is not documented by Telnyx, so the bound keeps it short.
The Call Control application's "first command timeout" must stay off; `scripts/telnyx-setup-calling.mjs` checks it.

### The design, and what was rejected

The Worker uses Dial (`POST /calls`) for a new leg and `bridge`, not `transfer`.

- Dial plus bridge keeps the Worker in control after a no-answer: the leg ends with `call.hangup` (`hangup_cause` `timeout`, `user_busy`, `call_rejected` and so on), and the waiting caller is untouched.
  The Dial reference: "If the timeout is reached before an answer is received, the call will hangup and a `call.hangup` webhook with a `hangup_cause` of `timeout` will be sent." ([Dial](https://developers.telnyx.com/api-reference/call-commands/dial))
- It is the pattern of Telnyx's own "find me, follow me" tutorial: "Allow the incoming call to be parked. Execute dial function to the user's PSTN number. Present an IVR allowing them to Accept or Reject the call", and on "Press 1 to Accept the Call - The Parked Call and this Dialed call will now be Bridged." ([IVR demo](https://developers.telnyx.com/docs/voice/programmable-voice/ivr-demo))
- Only Dial lets the Worker speak to the cell before connecting: the "press 1" gate needs an answered leg that is not yet bridged.
- `transfer` was rejected: it connects the moment the far end answers, so a carrier voicemail would take the call, and it is billed "Call transfer $0.10 per invocation" ([pricing](https://telnyx.com/pricing/call-control)).
- Dial's `link_to`, `bridge_intent` and `bridge_on_answer` were not used: `bridge_on_answer` would skip the gate, and a shared call session id would mix the owner's legs into the caller's call row.
- A TeXML `<Dial>` can ring several numbers at once, but it would move the call out of this Call Control application; sequential ringing is what the owner asked for.
- Answering machine detection was not used: its standard mode decides "machine" after a long silence, which is what an owner does while listening to the prompt, and the press-1 gate already stops any voicemail.

Caller id: the legs show the caller's own number, with `diversion` set to the professional number.
The Dial reference: "`diversion`: The `to` number of an active inbound call ... If such a call exists, the `from` number is treated as verified (since it is already on an active inbound call to you) and can be used as the caller id for this outbound call."
A caller without a usable number shows the professional number instead.
If a real call shows the cell refusing the caller's number, set `CELL_CALLER_ID` to `line`.

The app's SIP address is the telephony credential's SIP username at `sip.telnyx.com` ("dial `[xxx]@sip.telnyx.com` where `xxx` is the `sip_username` of the telephony credential", [demo app](https://developers.telnyx.com/docs/voice/webrtc/js-sdk/demo-app)), so `APP_SIP_URI` is `sip:gencred...@sip.telnyx.com`.

### Which legs are billed

From Telnyx's pricing pages, pay as you go, as read on 2026-11-30 ([Voice API](https://telnyx.com/pricing/call-control), [SIP trunking](https://telnyx.com/pricing/elastic-sip)); rates "may vary by destination and volume tier":

- Make outbound calls: "$0.002 per minute", plus the SIP trunking fee for outbound calls (local: "Starting at $0.005 per minute").
- Local number (inbound): "$0.002 per minute", plus the SIP trunking fee for inbound calls (local: "Starting at $0.0032 per minute").
- Browser/app calling: "$0.002 per minute".
- Telnyx text to speech: "$0.000003 per character".

| Path | Billed |
| --- | --- |
| App answers | The caller's inbound leg from the bridge, and the app leg from its answer. |
| Cell answers and presses 1 | The caller's inbound leg from the bridge, and the outbound cell leg from its answer (so the prompt seconds too), plus the prompt's text to speech (about 45 characters per play). |
| Cell answers but does not press 1 | The outbound cell leg for those seconds and the prompt's speech; then the assistant path. |
| Nobody answers | Nothing for the ringing legs (assumed, see "Not settled"); then the assistant path. |

The outbound voice profile has a Telnyx-enforced daily spending cap of 5 USD (set by `scripts/telnyx-setup-calling.mjs`).

### What Telnyx needs

`scripts/telnyx-setup-calling.mjs` (run once, after reading it, in the deploy order below) is idempotent and reads everything back; every line must say `OK`.

1. An outbound voice profile, "<prefix> Outbound": US only, enabled, with the daily spending cap.
2. That profile attached to the Call Control application "<prefix> Calls".
3. A credential SIP connection for the app, "<prefix> App", with the same profile and `sip_uri_calling_preference` `internal`.
   Its own user name and password are required by the API but unused; the script makes random ones and never prints them.
4. A telephony credential, "<prefix> Phone App", on that connection.
   The script prints its SIP username and the matching `APP_SIP_URI`, never its password.
   `pass-env run -- node scripts/telnyx-setup-calling.mjs password | pass-env set comms-hub/APP_SIP_PASSWORD` stores the password for the phone app without showing it.
5. With `--android-push-credential <id>`: the Android push credential attached to the connection.

## Outgoing calls

The owner calls out from the Android app (dial pad, Call back, contacts) and the Hub's keypad.
Every such call goes through this Worker, which decides whether it may be placed, places it from the business number and stores it in the history (`src/outbound.ts`).

### What happens on a call

1. The app places the call to the credential connection "<prefix> App".
   With `call_parking_enabled` on, Telnyx does not route it: it parks it and sends `call.initiated` (direction `outgoing`, state `parked`) to the connection's webhook, `/telnyx/outbound`.
   Telnyx's outbound-dialer guide describes this flow: a parked app call, a Dial to the phone network from the backend, then a bridge on answer.
2. The Worker checks the number (`classifyDestination`, below) and stores the call (`direction` `outgoing`, `from` the business number, `to` the number in E.164).
   A number it refuses is turned away with a SIP answer the app can read (603), and the reason is stored.
3. It Dials the number with `from` set to `BUSINESS_NUMBER`, on the same connection, with a 60 second ring and a 4 hour limit, and the far leg's events coming back to `/telnyx/outbound`.
   The app leg gets a client state naming the far leg; the far leg gets one naming the app leg; neither carries a phone number.
4. When the far leg answers, the Worker bridges it to the app leg, and the app's call screen starts its timer.
5. Either side hanging up ends the other.
   A call that did not connect turns the app leg away with the closest SIP answer: 486 busy, 404 not in service, 603 declined or refused, 480 no answer or anything else.

The outcome is stored in `calls.end_reason` (`connected`, `no_answer`, `busy`, `declined`, `invalid_number`, `not_allowed`, `no_funds`, `failed`, `cancelled`, or `refused:<reason>`), and the far leg in `human_leg_control_id`, so no migration is needed.
The app asks `GET /api/calling/outgoing` for the outcome when a call did not connect, so it can say "Out of funds" or "Only US and Canada numbers" instead of a bare SIP code.

Calls the owner places are not recorded and send no email, the same rule as calls he answers himself.
They show in the history as kind `outgoing`, never as missed, and are marked seen.

### Which numbers are called

Only US and Canadian numbers, including toll-free.
The Worker refuses, and the Android app refuses before dialing (`call/DialPolicy.kt`, the same rules):

| Number | Reason | Why |
| --- | --- | --- |
| 911, 112, 999, 000, 933, 988 | `emergency` | An emergency call through a cloud line carries no location for the dispatcher. The app hands these to the phone's own dialer and never places them. |
| 411, 611 and the other N11 codes | `service_code` | They mean nothing on a business line. |
| `+` with a country code other than 1, or `011` | `international` | US and Canada only. |
| +1 numbers in the Caribbean and the US territories (876, 809, 787 and others) | `outside_us_ca` | Billed like international calls, and a common callback scam. |
| 900, 976 exchanges, 500, 52x, 533, 544, 566, 577, 588, 600, 622, 700, unassigned 8YY codes, 880 to 889 | `premium` | Special rates. |
| Anything else that is not a valid North American number | `invalid` | |

Telnyx enforces the same limit a second time: the outbound voice profile allows only the US and Canada, with a ceiling on the per-minute rate (`scripts/telnyx-app-outbound.mjs`), and keeps its daily spending cap.

### Caller id

The person called always sees the business number, set on the server side twice:

- the Worker's Dial sends `from` = `BUSINESS_NUMBER`;
- the credential connection's `outbound.ani_override` is the business number with `ani_override_type` `always`, so even a call that somehow skipped the Worker would show it.

The app's own caller number is never used, and the owner's cell number is not known to the app at all.

### What it costs

Read on telnyx.com on 2026-12-10, for a US number:

- [Call Control](https://telnyx.com/pricing/call-control): "Make outbound calls: $0.002 per minute + the SIP Trunking fee for outbound calls", and calls from the app: "$0.002 per minute".
- [Elastic SIP Trunking](https://telnyx.com/pricing/elastic-sip), United States: outbound local "Starting at $0.005 per minute", outbound toll-free "Free"; "Rates may vary by destination and volume tier."

So a call to a US local number costs about $0.009 per minute ($0.005 + $0.002 for the phone network leg, $0.002 for the app leg), about $0.54 an hour.
A call to a toll-free number costs about $0.004 per minute.
Canada is not on those pages; check the Telnyx portal's rate sheet before relying on it.

### What Telnyx needs for outgoing calls

`scripts/telnyx-app-outbound.mjs` shows the current values and what would change; it changes nothing without `apply`.

1. Deploy the Worker with `/telnyx/outbound` first.
   Once parking is on, an outgoing call waits for the Worker, so turning it on before the deploy makes every outgoing call from the app fail (incoming calls are not affected).
2. `pass-env run -- node scripts/telnyx-app-outbound.mjs` and read the "To change" line.
3. `pass-env run -- node scripts/telnyx-app-outbound.mjs apply https://<the Worker's workers.dev address>` sets, on "<prefix> App": `call_parking_enabled` on, `ani_override` the business number with type `always`, `webhook_event_url` `<worker>/telnyx/outbound` with API version 2; and on "<prefix> Outbound": destinations US and CA, `max_destination_rate` 0.05 USD.
   It reads everything back and fails if any other outbound setting of the connection moved.
4. To undo, turn "Park outbound calls" off in the portal; the app then places calls directly through the connection again, still with the business number as caller id, but without the Worker's checks or history.

### Not proven yet

No real call has been placed with this code.
These are taken from Telnyx's documentation and checked only against the fake Telnyx in the tests:

- that Dial accepts the credential connection's id as `connection_id` (the field is documented as the Call Control app or connection id);
- that `reject` works on a parked outgoing leg (the Worker falls back to `hangup` if it does not, and the app then shows "Call failed" until it asks the server);
- the form of `to` on a parked app call (the Worker strips `sip:` and the domain either way);
- whether the app hears ringback while the far leg rings (the connection's `instant_ringback_enabled` is on by default);
- the exact error Telnyx gives for a low balance (the Worker reads 402 or the words balance, funds or credit as `no_funds`);
- whether the connection's webhook also sends events for incoming calls to the app (they are ignored).

## Google contacts and calendar

The assistant can greet a known caller by name, offer real open times from the owner's Google Calendar, and pencil one in as a hold that the owner confirms.
Until the owner connects Google, every part degrades: callers are "unknown", and the calendar tools tell the caller the owner will get back to them.

### What it does

1. Caller card.
   At the start of an assistant call Telnyx asks `POST /telnyx/variables` who is calling.
   The Worker looks the number up in its own D1 cache of the owner's Google contacts (`contacts_cache`).
   It asks Google only when the cache is older than `CONTACTS_STALE_HOURS`, and then waits at most `CONTACTS_LOOKUP_BUDGET_MS`; if Google is slower, the call goes on as an unknown caller and the refresh finishes in the background.
   The cron job refreshes the cache whenever it is older than `CONTACTS_REFRESH_HOURS`.
   A call the owner answers himself never reaches the assistant, so it never asks for a caller card.
2. Open times.
   The tool `find_times` reads the owner's free/busy (never an event title) and returns at most three slots in words, such as "Thursday at 9:30 AM".
3. A hold, never a booking.
   The tool `hold_time` creates a tentative event with no guests and no notifications, and stores a pending booking.
   The summary email then has a "Proposed time" panel with Confirm (the email's main button) and Decline.
   Confirm turns the hold into a real event, invites the guest through Google and, for a call, adds a Google Meet link.
   Decline deletes the hold, and the caller is not told.
   A hold nobody decided on is deleted after `HOLD_EXPIRY_HOURS` by the cron job, and the owner gets one "Hold expired" email with a Call back button.
4. Contact links.
   The summary email offers "Save contact" for a caller who is not in the contacts and gave a name, and "Add this email to <name>" for a known contact who gave a different address, as quiet links.
   Save contact keeps everything known: the name, the company and the caller's job title (one `organizations` entry with `name` and `title`), the number they called from, a different callback number (typed "Callback"), the email (given, or said with the callback) and the label.
   Its confirm page lists exactly those fields.
   The job title comes from the summary's `caller_title` (or an older `job_title`), which the insight schema in `scripts/telnyx-setup-routing.mjs` asks for; it is empty until the routing setup has been run again (the recruiter `role` is the job discussed, not the caller's title, and is not used).
   The emails and the call page also show it beside the caller type ("Recruiter · Talent partner · Example Recruiting").
   Both are signed links: GET shows a page, only POST acts, and nothing is ever saved automatically.

### Cancel and reschedule from the app

The owner can cancel a confirmed meeting or move it to another time from the Meetings tab.
Both are owner API routes behind the same sign-in as Confirm and Decline (`cancelBooking` and `rescheduleBooking` in `src/google/bookings.ts`).
Neither one contacts the caller or the guest: Google is asked with `sendUpdates=none`, and no email, text or call goes out.
The answer carries `callerNotice`, "The caller is not told automatically. Call them back to let them know.", which the app shows with a Call back button.
The summary email is not sent again, and the owner gets no email from these routes.
Cancel deletes the calendar event (an event that is already gone counts as deleted) and then marks the booking `cancelled`, so a retry after a Google failure finishes the job.
Reschedule keeps the meeting's length, needs a start in the future, and refuses a time that overlaps another pending, confirming or confirmed booking (back to back is fine, and the buffer the assistant keeps is not applied to a time the owner picks).
It claims the new time with one `UPDATE` that also checks for a clash, then moves the event, and puts the old time back if Google refuses.
It does not look at the rest of the owner's Google calendar, only at the Hub's own bookings.
Asking for the time the meeting already has answers 200 and does nothing.

### What the assistant is given, and what it is not

Caller ID can be faked and an AI can be talked around, so the limits live in the Worker, not in the assistant's instructions.

- The caller card holds the first name, full name, organization, `email_on_file` (true or false), `is_personal`, `has_called_before` and `last_call_date`.
  It never holds an email address, any other contact field, or anything said on an earlier call.
  `caller_id_match_is_probable` is always `true`: a match is a guess and authorizes nothing.
- Tool requests are tied to the live call.
  The tool definition presets `call_control_id` (`{{call_control_id}}`), which the model can neither see nor set.
  The Worker accepts a request only when that id belongs to a call it holds as an assistant call in progress (route `assistant`, status `initiated` or `answered`, started in the last six hours), and takes the caller's number from its own call record.
  A call on the `human`, `voicemail` or `blocked` route, or one still ringing the owner, gets HTTP 403 and words to say, and Google is not asked.
- `find_times`: at most `FIND_TIMES_MAX_PER_CALL` lookups per call, only up to `MEETING_HORIZON_DAYS` ahead, never more than three slots, and nothing about why a time is missing.
- `hold_time`: only a time that `find_times` returned in the same call and for the same kind, at most `HOLD_MAX_PER_CALL` per call, `HOLD_MAX_PER_NUMBER` pending per caller number and `HOLD_MAX_PENDING` pending in total.
  The two pending limits are checked inside the one SQL statement that inserts the booking, so two calls at the same moment cannot both slip under them.
- A limit is answered with words ("I can't hold another time on this call, but I'll pass your preference to <OWNER_FIRST_NAME>.") and HTTP 200, not an error.
- The guest's email: a known contact's is the one on file, read on the Worker and never returned or spoken.
  A caller with none on file spells one out; it is stored, and Google sends nothing to it until the owner confirms.
- Interviews are never held.
  If the kind or the reason says interview, the tool says the owner arranges it himself, and the summary email has an "Interview request" panel.

### The owner's one-time Google setup

Do these on a computer, then finish on a phone.
They are step 11 of the deploy order below.

1. Open https://console.cloud.google.com/ and create a project (for example "Comms Hub").
2. In "APIs and services", then "Library", enable "Google People API" and "Google Calendar API".
3. Open "Google Auth Platform" (older consoles: "OAuth consent screen"), choose user type "External", give it a name and your email, and finish.
4. Under "Data access" add these three scopes: `https://www.googleapis.com/auth/contacts`, `https://www.googleapis.com/auth/calendar.freebusy` and `https://www.googleapis.com/auth/calendar.events.owned`.
5. Under "Audience" add your own Google account as a test user.
6. Press "Publish app" (status "In production").
   While the app is in "Testing", Google issues refresh tokens that expire in 7 days, and the calendar and contacts would stop working weekly.
   The app stays unverified, which is fine for one user: Google shows a warning once, and you choose "Advanced", then "Go to Comms Hub (unsafe)".
7. Under "Clients" create an OAuth client of type "Web application", with this authorized redirect URI exactly: `https://<your worker address>/google/callback`.
8. Store the client id and secret: `pass-env set comms-hub/GOOGLE_CLIENT_ID` and `pass-env set comms-hub/GOOGLE_CLIENT_SECRET`.
   Then uncomment those two lines in `../.env.pass`.
9. Give them to the Worker: `cd worker && pass-env pipe comms-hub/GOOGLE_CLIENT_ID -- npx wrangler secret put GOOGLE_CLIENT_ID`, and the same for `GOOGLE_CLIENT_SECRET`.
10. Make the connect link: `pass-env run -- node worker/scripts/google-connect-link.mjs https://<your worker address>`.
    It prints a link that works for one hour.
11. Open that link on your phone, sign in with your Google account and allow everything.
    The page that follows shows the refresh token once, with a Copy button.
12. On the computer run `pass-env set comms-hub/GOOGLE_REFRESH_TOKEN` and paste it, uncomment its line in `../.env.pass`, then `cd worker && pass-env pipe comms-hub/GOOGLE_REFRESH_TOKEN -- npx wrangler secret put GOOGLE_REFRESH_TOKEN`.
13. In Google Contacts make the three labels if they do not exist: Personal, plus one per line you want contacts labeled (see `LABEL_DEFAULT_LINE` and a line's `contact_label`).

### Which calendars the receptionist uses

Two settings, both optional secrets, because a calendar id is an account identifier and this repository is public.
Without them nothing changes: bookings go to `primary` and only `primary` is checked.

- `GOOGLE_CALENDAR_ID` is the calendar the receptionist writes to: holds, confirmed meetings, moves and deletes.
  It is always counted as busy too, even when it is not in the list below.
- `GOOGLE_BUSY_CALENDAR_IDS` is a comma-separated list of calendar ids whose busy times all count when times are offered and when a hold is made.
  Google answers all of them in one free/busy request, at most 50 calendars in one request (`calendarExpansionMax`), and the Worker refuses to offer times for a longer list.

If any listed calendar cannot be read (not found, no access), no times are offered, the same as when free/busy fails today.
The log line `find_times_failed` or `hold_time_failed` says which position failed, never the id.
Position 1 is the events calendar, positions 2 and up are the listed ones in order.
A booking remembers the calendar its event is on (`bookings.calendar_id`), so changing `GOOGLE_CALENDAR_ID` later never strands an existing booking.
A booking made before migration 0020 is treated as being on `primary`.
`/health/deep` reports `busy_calendars`, a count only.

To set them:

1. In Google Calendar, open the business calendar's settings and copy its calendar id from "Integrate calendar".
2. Run `pass-env set comms-hub/GOOGLE_CALENDAR_ID` and paste the id.
3. Run `pass-env set comms-hub/GOOGLE_BUSY_CALENDAR_IDS` and paste the ids separated by commas, the business calendar and the personal ones.
4. Uncomment both lines in `../.env.pass` and check with `pass-env check`.
5. Run `pass-env run -- node scripts/check-google-connection.mjs`: it says how many calendars answered free/busy and whether the events calendar accepts a write.
6. Deploy with `pass-env run -- node scripts/worker-deploy-with-secrets.mjs`, which sends both, after migration 0020 is applied.

If a token is revoked or expires, `find_times` says the owner will get back to the caller, and the log shows `invalid_grant`.
Open a new connect link to get a new token.

### If saving a contact says "needs contacts write permission"

The Worker asks Google for the full `https://www.googleapis.com/auth/contacts` scope, which includes writing.
`POST /api/contacts` answers 403 `needs_contacts_write` only when the stored refresh token was granted less (for example a read-only contacts scope from an earlier consent).
To grant it, the owner does these steps; the Worker never changes its own scopes:

1. In the Google Cloud console, under "Data access", check that `https://www.googleapis.com/auth/contacts` (not `contacts.readonly`) is listed.
2. Open https://myaccount.google.com/connections, find the Comms Hub app, and remove its access.
3. Make a new connect link (step 10 above) and open it on a computer.
   On the consent screen leave the contacts box ticked ("See, edit, download, and permanently delete your contacts").
4. Store the new refresh token as `GOOGLE_REFRESH_TOKEN` (step 12 above) and deploy.

### What the assistant is configured with

`scripts/telnyx-setup-receptionist.mjs` applies all of this to the assistant "<prefix> Receptionist" from `assistant/receptionist.json` and `assistant/receptionist-instructions.md`, and reads it back (every line must say `OK`).
Run it only on purpose: it changes the live assistant.

- `dynamic_variables_webhook_url`: this Worker's `/telnyx/variables`, with `dynamic_variables_webhook_timeout_ms` set to 2500.
  Telnyx signs this webhook like every other, and the Worker checks it.
  The default time allowed is 1.5 seconds and the most is 10; the Worker normally answers from its cache in a few milliseconds and waits at most `CONTACTS_LOOKUP_BUDGET_MS` for Google, so 2500 leaves room.
- `dynamic_variables`: the caller card names with the default shown, so a failed lookup never shows `{{name}}` to the caller.
  They are strings, like the Worker's own answers: `caller_known` ("false"), `first_name` ("unknown"), `full_name` ("unknown"), `organization` ("unknown"), `email_on_file` ("false"), `is_personal` ("false"), `has_called_before` ("false"), `last_call_date` ("unknown"), `caller_id_match_is_probable` ("true").
- Two webhook tools, `find_times` (`/telnyx/tools/find-times`) and `hold_time` (`/telnyx/tools/hold-time`), next to the hangup tool.
  `timeout_ms` sits beside `type` (Telnyx ignores it inside `webhook`).
  `preset_body_fields` is documented for webhook tools: "Body fields supplied by the assistant configuration rather than by the model. They are never advertised in the tool definition, so the LLM can neither see nor set them."
- The instruction text is the section "The caller card and meeting times" in `assistant/receptionist-instructions.md`.

The Worker address in the config is the public one in `wrangler.jsonc`; change it there too if the Worker ever moves.
The body of a tool call is the flat arguments object.
Every answer is `{ "status": ..., "say": "..." }`, plus `slots` for `find_times`; the assistant reads `say` aloud and uses `status` (`need_email`, `need_slot`, `limit`, `interview`, `unavailable`, `held`) to decide what to do next.

## What the owner reads

Every email and page uses the same tokens (`src/tokens.ts`: colors, type sizes, radii, tap size), so they read as one product.
Colors mean one thing everywhere: action blue for the thing to tap next, danger red only for Block and block-worthy flags, care violet for crisis and official calls, warn amber for things to look at, ok green for something done.
`test/tokens.test.ts` checks every text color against WCAG AA in light and dark.
Phone numbers go through `formatPhone` ("(555) 555-0142"), the assistant's name through `ASSISTANT_NAME`, and the line through `lineFor` (`src/lines.ts`).
Caller ID names sent in capitals read in title case.
Every value is untrusted text: links are removed, text is cut to a safe length and HTML is escaped, and the only links are the ones this Worker signs, the Hub's call history, and `tel:` links to checked E.164 numbers.
Money is always dollars and cents ("$0.17", never "17 cents"), in the emails, the plain text and the pages.

### The layout every call email shares

Emails are table-based HTML with inline styles (`src/emailkit.ts`) and a plain-text alternative, at most 560 px wide, checked at 390 and 320 px.
Top to bottom:

1. Brand row: the line's icon and its name, and the local time.
2. "Flagged", when there are flags: a block of its own with the heading first and the flags as pills under it, most serious first (filled for block and care flags, outlined for notes).
   It is red when a flag is block-worthy, violet for crisis and official calls, amber for notes only.
3. What happened ("Message taken", "Hazel ended the call early", "Caller hung up", "Hit the time limit", "Ended after silence", "No one spoke", "Voicemail: on your voicemail list", "Voicemail: daily spending limit reached", "You answered on your cell", ...), with the length, the estimated cost and how long the owner's phones rang.
4. Who called: the name (what the caller said, else the owner's contact name, else the caller ID name), the caller type and organization.
   - When the number is in the owner's Google contacts: "Number matches your contact: <name>", and "Caller said: <name>" when the caller gave one; when the two disagree, a mild outlined note "Name differs from your contact" (never a flag). This is for the owner only; Hazel is not told.
   - Then the contact details once, labeled: Callback (the number the caller asked to be called back on, or else the number they called from), Called from (only when different) and Email.
   - Beside the number the call came from, the carrier's verdict (see "Carrier verification"). When there is no name, the number is the heading, the verdict sits under it, and the number is not repeated.
5. The gist (for a silent call: "Hazel answered and greeted the caller, heard nothing back, and ended the call."), then "Next step" ("This number" when there is no step to suggest, as on a silent call).
   Inside it, always in the same place, the two number actions, Block and Send to voicemail (or their undo):
   - as outlined buttons with a plain line each on a flagged or silent call, possible spam, a voicemail flagged as spam, or a number already on a list;
   - as two quiet text links with one short sentence ("Block: never answered, no cost. Voicemail: skips Hazel, about $0.01 a call.") on an ordinary call.
6. Panels added by Google: "Proposed time" with Confirm and Decline inside it, or "Interview request".
7. The facts that were given (never "not given" rows), then "Still missing" when following up makes sense.
8. Listen and Read transcript, each with its icon (a play symbol, a page), always the same outlined equal-width pair, only for what exists, landing on `#recording` and `#transcript` of the call page.
   A voicemail email has Listen alone: its words, when there are any, are already in "What they said".
   A label never wraps under its icon: where the two do not fit side by side (on the narrowest phones), the second drops under the first.
9. "Open in call history": the call in the Hub when `HUB_URL` is set, otherwise the signed call page.
10. Quiet links: Save contact or Add this email.

The only filled button on an email is a decision: Confirm on a proposed time (and Call back on the hold-expired email). Listen and Read transcript are never filled.
On a narrow phone, text wraps cleanly: an email address breaks only at the @, values never break mid-word unless a single word is wider than the column, and the carrier's verdict and the contact match wrap under their own words (the icon has its own cell).
Fact values and detail lines are not glued together at their last words, since two glued words wider than the column would break mid-word or end a line early.
Fact values (Where, Type, Good times and the others) start with a capital, whatever the summary gave, at render time.
The inbox preview line is the line, "Flagged: ..." when there are flags, the outcome and the most useful next words (the proposed time when there is one).

### The emails

`CALL_EMAILS` decides which of these go out per call; see "Daily list of calls" below.

- Summary email, once per assistant call (claimed in `insights`).
  The subject is `<Caller type>: <Name> (<Organization>) <very short gist>`, cut at a word boundary to about 70 characters, with a flag prefix for block-first, crisis and official calls.
  A call where nobody spoke gets "No message: silent call from <number>", says what happened, and shows only the number actions.
- Voicemail email, once per saved voicemail of two seconds or more (claimed in `calls.voicemail_claimed_at`), with why it was voicemail when that says more than the outcome, "What they said" when `VOICEMAIL_TRANSCRIPTION` is on (see "Voicemail transcripts"), and "Listen to the message." as the next step with the number actions.
- Spending-limit email, once per period (claimed in `limit_alerts`), with "All lines" in place of the brand.
- Hold-expired email, once per cron run that expired holds (each hold is claimed by an atomic status change), with a panel per hold, a `tel:` Call back button and "Open in call history" for each call.
  It has no Block or Send to voicemail: these are people the owner chose to meet.
  The cron job has no request origin, so the brand icon and the call page link need `WORKER_URL`; without it the brand is text only and only the Hub can be linked.
- "Today's calls", once a day with `CALL_EMAILS` `daily` or `both` (see below).
- "This week's calls", once a week with `WEEKLY_SUMMARY` `on`, whatever `CALL_EMAILS` is (see "Weekly summary").

### Calls in another language

Hazel understands callers in other languages, and the summary is always in English.
The insight writes every field in English (it is told to translate faithfully and keep names, numbers and addresses as given), and names the caller's language in `spoken_language` as an English name ("Spanish").
When that is not English, the summary email shows "Spoken in Spanish, translated" as a quiet line right under the gist, in HTML and plain text; the call page shows the same line, and its transcript, which stays as spoken, starts with "As spoken, in Spanish. The summary above is in English."
The daily list shows the line under that call, and the owner API sends it as `summary.spokenLanguage`.
Only a language name is accepted (letters, spaces, hyphens, apostrophes, commas, at most 40 characters); English, "not given" and anything else show nothing, and a summary stored before the field existed reads as English.
A silent call never shows it.
Voicemail transcripts are not translated: Whisper writes them in the language spoken (see "Voicemail transcripts").

### Daily list of calls

The owner asked for "a daily list of summary emails at the end of the day ... as opposed to after each call", with a notification in the app for each call.
`CALL_EMAILS` (in `wrangler.jsonc`) chooses:

| Value | Per call | Daily list |
| --- | --- | --- |
| `each` (default) | The summary email and the voicemail email, as before. | No. |
| `daily` | Only flagged calls: any red, block-worthy flag (sales pitch, robocall, abusive, would not identify, possible AI caller) or a crisis or official call. Every other call and every voicemail waits for the list. | Yes. |
| `both` | Every call, as with `each`. | Yes. |

In `daily` the insight is still stored as always, so the call page, the Hub and the list have it; the insight webhook answers `deferred` instead of `emailed`.
Amber notes alone (off topic, silent, wrong number and the rest) do not make a call go out at once.
A voicemail carries no flags, so in `daily` it is always on the list.

The list is sent by the cron job (`daily_digest`, `src/digest.ts`) on its first run at or after `DIGEST_TIME` (default `18:00`, America/Los_Angeles, daylight time included).
It goes out exactly once a day:

1. The run claims the day in D1 (`call_digests`, migration 0011, one row per Los Angeles day, `INSERT OR IGNORE`), so a second run, at the same moment or later the same day, gets nothing.
2. A run that is late (any time before midnight) still sends it.
3. A failed email releases the claim and the next run, 15 minutes later, tries again; a claim left by a run that died is taken over after two minutes.
4. A day without calls is marked done (`call_count` 0) and sends nothing.

The list covers every incoming call with a route (assistant, voicemail, blocked, answered by the owner) received since the end of the previous list (at most seven days back; the first list covers 24 hours), up to ten minutes before the run, so a call that has just ended is listed the next day with its summary.
If a day's list could not be sent at all, the next one covers that day too.
At most 60 calls are shown; the rest are counted in a "More" panel.

What it looks like, with the same kit, brand and tokens as the call emails:

- Subject "Today's calls: 4 calls, 1 flagged"; the inbox preview names the line, the count and the first callers.
- The brand row and time, then "4 calls" with "Since Mon, Dec 7, 5:55 PM PST" and "about $0.34 in all".
- One panel per call, in the order they came in, titled with the time and what happened ("1:00 PM · Hazel ended the call early"; a call from an earlier day gets its weekday).
  Inside: the flags as pills (the panel red, violet or amber as the call's Flagged block would be), the name in bold, a one-line summary (the gist, a voicemail's first words in quotes, or what happened on a silent call), then a quiet line with the length and, for an answered assistant call, its estimated cost ("2 min 30 s call · about $0.17"), and "Spoken in Spanish, translated" when it applies.
- "Open in call history" under each panel: the Hub when `HUB_URL` is set, otherwise the signed call page, which needs `WORKER_URL` (the cron job has no request origin); without either there is no link, and without `WORKER_URL` the brand is text only.
- The plain text has the same blocks, one per call.

### Weekly summary

The owner asked for "daily / weekly summaries", with the details of every call in the app.
`WEEKLY_SUMMARY` (in `wrangler.jsonc`) adds the weekly one: a "This week's calls" email once a week.
It works with every `CALL_EMAILS` value (`each`, `daily` or `both`) and never changes which per-call emails go out.

| Setting | Default | Meaning |
| --- | --- | --- |
| `WEEKLY_SUMMARY` | `off` | `on` sends the weekly summary; anything else is off (an unreadable value is logged as `config_error`). |
| `WEEKLY_SUMMARY_DAY` | `monday` | The weekday it is sent, as a name (`monday`) or its first three letters (`mon`); anything else is Monday, logged. |
| `DIGEST_TIME` | `18:00` | The same time as the daily list, America/Los_Angeles, 24-hour. |
| `WEEKLY_SUMMARY` | `off` | `on` sends the weekly "This week's calls" email; anything else is off. Independent of `CALL_EMAILS`. See "Weekly summary". |
| `WEEKLY_SUMMARY_DAY` | `monday` | The weekday the weekly summary is sent (it covers the seven days before), sent at `DIGEST_TIME`. |

The Worker is set to `on` in `wrangler.jsonc` as requested by the owner on 2026-12-13; the default in code stays `off`, so a deployment without the setting changes nothing.

**Which week it covers.**
The seven Los Angeles calendar days before the send day, midnight to midnight.
On the default Monday that is the previous Monday to Sunday, and the send day's own calls are on the next summary.
The boundaries are local midnights, so a week with a daylight saving change is 167 or 169 hours long and no call is missed or counted twice.
Only incoming calls with a route count (assistant, voicemail, blocked, answered by the owner), as in the daily list.
The week before it is the comparison.

**When it is sent.**
On the first cron run at or after `DIGEST_TIME` on `WEEKLY_SUMMARY_DAY`, exactly once:

1. The run claims the week in D1 before it sends.
   The marker is a row in `call_digests` (migration 0011) with the key `week-<send day>`, such as `week-2026-12-14`, so no new migration is needed.
   The daily list ignores `week-` rows when it looks for where its window starts, and the weekly summary never looks at the daily rows.
2. A second run at the same moment, or later that day, gets nothing; a run that is late (any time before midnight) still sends it.
3. A failed email releases the claim and the next run, 15 minutes later, tries again; a claim left by a run that died is taken over after two minutes.
4. A week without calls is marked done (`call_count` 0) and sends nothing, as a day without calls does for the daily list.

**What it shows**, short enough for a phone and with no transcripts:

- Subject "This week's calls: 7 calls"; the brand row and time, then the count with the dates ("Dec 7 to Dec 13") and "about $0.46 in all" (the estimated cost of the answered assistant calls, as the daily list shows it).
- A "Totals" panel, each row with last week beside it: Calls, Answered by you, Taken by the assistant, Voicemails, Blocked, Flagged as likely spam, Meetings proposed and Meetings confirmed (a meeting counts when it was proposed, or confirmed, in the week; interview flags are not meetings).
  A row with nothing this week and nothing last week is left out; Calls is always there.
- One panel per person who called, most recent first, at most 30 (the rest are counted in a "More" line).
  The title says how many times they called and when the latest call was ("2 calls · latest Thu 11:00 AM"), with "New caller" first when the number had no incoming call before the week.
  The body is the name, the flags as pills, the summary line of their latest call and "Spoken in Spanish, translated" when it applies, then "Open in call history" (the Hub when `HUB_URL` is set, otherwise the signed call page, which needs `WORKER_URL`).
- Every caller-provided word goes through the same escaping and link stripping as the daily list.

The code is `src/weekly.ts`; the email kit, the call links and the claim are the daily list's.

The icons are small PNGs served by this Worker under `/brand/` (public, cached for a year); Gmail fetches them through its image proxy.

- The brand in emails is a square tile: the generic Comms Hub tile (a rounded teal square with a white ring and dot), `comms-tile-72.png` drawn at 24 px.
  Gmail's dark mode recolors an email's light backgrounds to dark but never touches images, and it does not reliably honor `prefers-color-scheme`, so one image has to read on white and on Gmail's dark gray.
  The tile carries its own background, so it does.
- The pages show the same tile, in light and dark (`comms-tile-*`, 24, 48 and 72 px), so the brand looks the same in an email and on the page it opens.
- To brand a line with your own mark, add an entry to `ICON_SETS` and its PNG files (24, 48 and 72 px, base64) to `ICONS` in `src/lines.ts`, then `node scripts/line-set.mjs <line> --icon <set>`.
- The line icons are drawn once, as SVG, in `src/icons.ts`. The pages show them inline in the text color; the emails show PNG renderings of the same drawings (`src/iconfiles.ts`, `icon-<name>-<color>.png`), because Gmail strips SVG and has no web fonts.
  - Action icons, 18 px drawn (54 px files): Listen (a play symbol), Read transcript (a page), Block (a ring with a slash, red #d23f31), Send to voicemail (the voicemail reels), Unblock (an undo arrow: a check would read as "confirm"), Let Hazel answer (a speech bubble), Call back (a handset), Save contact (a person with a plus, on the email link and the page's button), Add this email (an envelope). Blue #2f7ae5 on outlined buttons and links, white on filled ones.
  - Field icons, 16 px drawn (48 px files), in one muted gray #7d8798: Called from and Phone (a handset), Callback (a handset with an outgoing arrow), Email (an envelope), Company and Hiring company (a building), Role and Job title (a briefcase), Where (a map pin), Good times (a clock), Pay (a dollar sign), the contact match and Name (a person), and the title of a voicemail's "What they said" (a page, as on Read transcript).
  - The carrier's verdict, in the same gray: a shield with a check only for "Number verified by carrier", a plain shield for "Partly verified", and a shield with a slash for "Not verified" and "No verification sent".
  - The handset follows Feather Icons' "phone" (MIT) and the undo arrow Lucide's "undo-2" (ISC); the rest are drawn here. "Type" and "Wants" have none, because any picture there would be a guess; in a table where other labels have icons they are indented so the words line up.
  - The colors are fixed in the files and chosen to keep at least 3:1 on white and on Gmail's dark surfaces, since Gmail's dark mode never recolors images.

With images off, the brand's name and the button labels still say everything.
A second line is a row in the `lines` table (see "Lines" below).

### The call page

`GET /calls/<session id>/<expiry>/<signature>` shows one call in the same order and words as the email: the brand, Flagged, what happened, who called with the contact details, the gist and the next step with Block and Send to voicemail (and a link to both lists); then the recording (`#recording`), the details, and the transcript as a conversation (`#transcript`), or "What they said" for a voicemail; then "Open in call history" when `HUB_URL` is set.
The recording is offered as in the emails: an outlined Listen button with the play icon and the length, which plays and pauses the audio and shows a seek bar once playing.
A small script does that, allowed by the page's nonce; without it the browser's own player shows instead.
A call the owner answered shows "You answered on the app" or "on your cell" with the ring times, says there is no summary or transcript, and has no empty sections.
The section an email button points to is outlined when the page opens on it.
The link is signed with `LINK_SECRET` over `view`, the call session id and the expiry; email links last 30 days.
A wrong, expired or tampered link, a call that does not exist, and any method other than GET or HEAD all get the same plain 403.
`GET /audio/<session id>/<expiry>/<signature>` serves the recording from R2 for the player, with its own six-hour `audio` signature and range requests (206, 416); the bucket is never public.

### The pages behind the email links

Block and unblock, Send to voicemail and its undo, the lists page, Confirm and Decline, Save contact and Add email, and the Google connect pages use the same card, brand, tokens and buttons as the call page (`src/pagekit.ts`), light and dark, phone first.
Each shows a line's icon and name, a small label ("Block list", "Voicemail list", "Proposed time", "Google"), what it is about, and one full-width button; after the change, a green outcome and the undo.
A proposed time and a contact to save show the line of the call they came from; the lists, the Google connect pages and a link that is not valid belong to no single line and show the default one.
All of them send `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow` and a Content-Security-Policy with a per-response nonce (`default-src 'none'`, `form-action 'self'`, `frame-ancestors 'none'`).
Only the Google token page has a script (its Copy button), allowed by the same nonce.

### Transcripts, recordings and retention

`call.conversation.ended` carries `messages` (role, content, timestamp), stored in `transcript_messages`, one row per message, so a repeat changes nothing.
Roles are shown as Hazel (`assistant`) and Caller (`user`); system and tool messages are not shown.

When `call.recording.saved` arrives, the Worker answers the event and then, in the background, copies the audio into the R2 bucket bound as `RECORDINGS`, under `recordings/<call session id>.mp3` (`.wav` for wav).
`call_recordings` records the recording id, key, size, content type, the number of tries and the last error.
The links in the event are tried first, then the API (`GET /v2/recordings/{recording_id}`).
If every try fails, the event is still answered 200 and the failure is stored; the next time the call page is opened, a missing copy is tried again (at most every five minutes, ten tries in all).

How long audio, transcripts and summaries are kept is the owner's choice; see "Retention and storage" below.
The deploy order below also created an R2 lifecycle rule that deletes everything under `recordings/` after 90 days.
That rule deletes audio whatever the owner chose, including "Keep forever", so with retention in place it should be removed (see "The old 90-day R2 rule").
When a recording is gone, the call page and the app say so ("Recording removed after 90 days.") and keep the transcript if it is still kept.

### Retention and storage

The owner chooses how long the Worker keeps two things, in the Android app (Settings, Data and storage) or the Hub (Settings, Data and storage):
- **Recordings:** voicemail and call audio (the R2 copy under `recordings/` and the Telnyx copy).
- **Transcripts and summaries:** what was said (`transcript_messages`), the receptionist's summary (`insights.summary_json`) and its flags (`insight_flags`), the voicemail words (`calls.voicemail_transcript`), and the contact suggestions taken from a call (`contact_suggestions`).

The choices are 30 days, 90 days, 6 months, 1 year, 2 years and Keep forever.
The apps suggest recordings 90 days and transcripts and summaries 1 year, and say so as a suggestion.

**Nothing is deleted until the owner chooses.**
Migration 0023 adds the setting as `retention_settings`, which starts empty.
An empty table reads as Keep forever for both (`chosen: false`), and the cleanup then removes nothing the owner can see.
`test/retention.test.ts` proves it with old recordings and transcripts in place, both with no row and with an explicit Keep forever.

**What a period deletes.**
A call is old enough when it started before midnight (Los Angeles time) of the day that many days or months ago.
So with 90 days, on the evening of March 15 every call from before midnight of December 15 is removed, and none newer; the boundary follows the clock changes, and "6 months" from August 31 is February 28 (or 29).
The cleanup never removes a call row, so the call log is complete whatever the setting.
A removed recording keeps its `call_recordings` row with `removed_at` and `removed_after` (the period), and the call's audio link is cleared.
A removed transcript clears the fields above and sets `calls.transcript_removed_at` and `transcript_removed_after`.
`GET /api/calls/<id>` returns both as `recordingRemoved` and `transcriptRemoved` (`{removedAt, period, periodLabel}` or null), and the call page says "Recording removed after 90 days." and "Transcript and summary removed after 1 year.".

**What is never removed by a period.**
- The call log itself (`calls`): only "Delete this person's data" removes call rows.
- A call with a meeting still to come (a booking from that call that is pending, being confirmed, or confirmed and not yet over) keeps its recording and transcript until the meeting has passed, so the owner can still listen before it.
- Bookings, the block and voicemail lists, Google contacts and texting opt-outs.
- There is no "keep this one" marker on a call yet, so nothing else is exempt; the assistant's flags are not an owner's mark and are removed with the transcript.

**Internal logs are pruned after 30 days, always.**
`events` (webhook and job events), `push_sends` (notification claims) and `call_tool_state` (the assistant's per-call scratch state) older than 30 days are deleted on every run whatever the owner chose, because nothing reads them later.
They are not owner-visible: no screen, email or report shows them.

**The cleanup.**
The cron job `retention` runs every 15 minutes with the others.
Each run removes at most 50 recordings and 200 calls' transcripts, prunes at most 1,000 rows of each log table, and makes at most 20 Telnyx deletes, so it never runs long; a backlog shrinks over the next runs.
Every step is idempotent: what is removed is marked, a run that stops half way leaves the rest for the next run, and running twice changes nothing.
A recording is removed from R2 first; if R2 fails, nothing in D1 changes and the next run tries again.
The Telnyx copy is then deleted with `DELETE /v2/recordings/{recording_id}` (developers.telnyx.com/api-reference/call-recordings/delete-a-call-recording); a 404 counts as already gone, and a failure is queued in `recording_deletes` and tried again after an hour, up to 20 times.
The job logs counts and fixed step words only (`retention_run`, `retention_step_failed`), never a number, a name or a word of a call.
Each Los Angeles day's totals are kept in `retention_days` (runs, recordings and transcripts removed, Telnyx deletes, log rows pruned, people deleted, failures, the last failing step), which is the job's daily report:
`npx wrangler d1 execute comms-hub-calls --remote --command "SELECT * FROM retention_days ORDER BY day_key DESC LIMIT 14"`.

**Before a period is saved.**
`GET /api/settings/retention/preview?recordings=90d&transcripts=1y` counts what that choice would delete, with the same SQL as the cleanup, and changes nothing.
The apps ask first whenever the count is above zero ("This deletes 14 recordings and 3 transcripts older than 90 days. This cannot be undone.") and save only after the owner confirms; a choice that deletes nothing is saved at once.
The deletion itself happens in the next cleanup runs.

**Delete this person's data.**
`POST /api/people/<number>/delete` with `{"confirm": "<the same number>"}` removes everything about one caller: every call with them (in either direction) with its recordings (R2 and Telnyx), transcripts, summaries, flags, events, notification claims and the assistant's state, their contact suggestions, their meetings that are over, and while `TEXTING` is on their texts.
It keeps a meeting still to come (and says so), the block and voicemail lists, the Google contact, and a texting opt-out (that one is the law: a STOP must outlive the history).
While texting is off it never reads the texting tables.
It removes at most 500 calls per request and answers `done: false` when more are left; the Android app asks again until it is done.
The person screen of the Android app has the button, behind two questions.

**The storage view.**
`GET /api/storage` returns the database size, its share of the backup's 20 MB ceiling, the number of calls, recordings and transcripts with the oldest date of each, and the bytes of audio.
The database size is D1's own figure: every D1 result carries `meta.size_after`, "the size of the database after the query is successfully applied" (developers.cloudflare.com/d1/worker-api/return-object/).
The audio bytes are the sum of the sizes stored when each recording was copied (`call_recordings.size_bytes`); the bucket is never listed.
So one request is one D1 batch of three small queries, and no R2 call.
`attention` is true at 70% of the backup ceiling; the apps then show the size in amber (the Android app) or a red meter (the Hub).

**The old 90-day R2 rule.**
The lifecycle rule `expire-recordings-90d` from deploy step 4 deletes audio after 90 days on its own.
It makes "Keep forever" and the longer periods untrue for audio, and it removes objects behind the Worker's back, so the storage view counts audio that may already be gone.
Once migration 0023 and this Worker are live, the owner should delete that rule (`npx wrangler r2 bucket lifecycle remove comms-hub-recordings --name expire-recordings-90d`), and choose a period in the app.
The cleanup does not mind an object that is already gone.

### Voicemail transcripts

Off in the code: `VOICEMAIL_TRANSCRIPTION` is `off` in `wrangler.jsonc`, and then nothing is transcribed, nothing is written and nothing is billed.
The owner decided to have it on: the deploy sets it to `on` (step 8 of the deploy order).
With `on`, every saved voicemail of two seconds or more gets its words under "What they said" in the voicemail email and on the call page (`src/transcribe.ts`).

How it runs:

1. `call.recording.saved` for a voicemail is answered and the call hung up as always; then, in the background, the audio is copied into R2 and the transcription starts.
2. The transcription claims the call (`calls.voicemail_transcript_status` becomes `pending`), so a redelivered or concurrent event never transcribes twice.
3. It waits for the R2 copy, reads the audio from R2 and sends it to Workers AI, model `@cf/openai/whisper-large-v3-turbo`, with `vad_filter` on so silence is not turned into invented words.
4. The text is tidied (one paragraph, at most 5,000 characters) and stored in `calls.voicemail_transcript` with status `ready`; no words gives `empty`, and any error gives `failed`.
5. The voicemail email is claimed first, as before, and then waits for the transcript for at most 6 seconds (`TRANSCRIPT_WAIT_MS`).
   In time, the email shows the words under "What they said", titled with the gray transcript icon, and offers only Listen: a Read transcript button would repeat words that are already there.
   Late, it says "The transcript is not ready yet. Listen to the message instead." and goes out anyway; the call page shows the words once they are stored.
   Failed or empty, the email and the page show no block, only Listen.

A failure never reaches the call or the email: every step catches its own errors and logs `voicemail_transcript_failed`.
A run that stops part way (the Worker is cut off) leaves `pending`; after 5 minutes that counts as no transcript, and a later event for the call may claim it again.
The text is untrusted (it is what a caller said) and is escaped wherever it is shown.
The model page on Cloudflare lists the model as zero data retention.

The owner API sends it on every call record as `voicemailTranscript`: the text once `voicemailTranscriptOf(row)` from `src/transcribe.ts` says it is ready, otherwise `null` (`src/api/history.ts`).

#### What it costs

Prices from the providers' pricing pages and API reference on 2026-12-01.

| Option | Price | A 2-minute voicemail | 100 voicemails of 2 minutes a month |
| --- | --- | --- | --- |
| Workers AI `whisper-large-v3-turbo` (chosen) | $0.0005 per audio minute (46.63 neurons per minute, at $0.011 per 1,000 neurons) | about 93 neurons, $0.001 | about 9,300 neurons, $0.10 |
| Telnyx `record_start` with `transcription: true`, engine `B` (Telnyx STT) | $0.015 per minute (one Telnyx page and a support article say $0.025) | $0.03 | $3.00 |
| Same, engine `A` (Google STT, the default) | $0.017 per minute | $0.034 | $3.40 |
| Same, engine `deepgram/nova-3` | $0.005 per minute | $0.01 | $1.00 |

Workers AI also includes 10,000 neurons a day at no charge.
One day's voicemails would have to pass about 214 minutes before any of them is billed, so at 100 voicemails a month the expected bill is $0 as long as nothing else on the account uses Workers AI; the $0.10 above is the price with no allowance at all.
Voicemails are capped at 120 seconds (`VOICEMAIL_MAX_SECONDS`), so one voicemail never costs more than the 2-minute figure.
The Telnyx recording itself ($0.002 per minute) is paid either way.

Why not Telnyx's own transcription: it costs 10 to 34 times more per minute, it arrives as a separate event (`call.recording.transcription.saved`) whose payload the API reference does not describe, and switching it on means changing `record_start` on the live call path, which is the one place a transcript failure must never touch.
If Whisper's words turn out poor on phone audio, Workers AI also offers Deepgram Nova-3 (`@cf/deepgram/nova-3`, $0.0052 per audio minute); only `TRANSCRIBE_MODEL` and the input shape in `whisper()` would change.

#### Switching it on

1. Apply migration 0009 (step 7 of the deploy order).
2. Set `VOICEMAIL_TRANSCRIPTION` to `on` in `wrangler.jsonc` and deploy (step 8).
   The `AI` binding is already in `wrangler.jsonc`; no secret and no dashboard step is needed.
3. Check `transcription_config: true` in `/health/deep`.
4. Leave a voicemail (see "Test with real calls") and watch for `voicemail_transcribed` in `npx wrangler tail`.
5. Watch the use in the Cloudflare dashboard under Workers AI.

To switch it off, set it back to `off` and deploy; stored transcripts stay and still show.

## Phone notifications

The Android app wakes by itself only for incoming calls, through Telnyx's own push.
For everything else the owner had only email, so the Worker also tells his phone, through Firebase Cloud Messaging (FCM), in three places (`src/push/notify.ts`):

| When | Where in the code | Payload `hub_event` |
| --- | --- | --- |
| The receptionist's summary of a call where the caller spoke arrives, and the owner has not opened the call yet | `handleInsightRoute` in `src/index.ts`, after `handleInsight` | `message` with `call_id` |
| The same moment, for each meeting hold of that call still waiting for his OK (the summary email is where its Confirm and Decline live today) | the same | `meeting_hold` with `call_id` and `booking_id` |
| A voicemail of two seconds or more is saved | `onRecordingSaved` in `src/events.ts`, beside `emailVoicemail` | `voicemail` with `call_id` |
| A text arrives, while `TEXTING` is on, from a number that is not blocked | `storeIncoming` in `src/texting/webhook.ts` | `text` with `text_id` (claimed as `text:<id>`) |

"The caller spoke" is the Messages rule of `GET /api/calls?filter=messages` (a transcript line from the caller), so a silent call notifies nothing.
The phone is told whatever `CALL_EMAILS` says: the daily list replaces the emails, not the notifications.

What is sent:

- A data message with the type and ids only, `{"hub_event", "call_id", "booking_id"}`, never a name, a number or words from the call.
  The app fetches what it shows over its authenticated API, so nothing private rides through Google.
- Android priority `HIGH` (the app always shows a notification for it) and a time to live of one day.
- To every signed-in phone that registered its FCM id (`PUT /api/push/token`, stored in `device_tokens.push_token`, migration 0017).
  Signing the phone out, or removing it in the Hub, deletes the row and the id with it.

Once only: each event is claimed in `push_sends` before anything is sent (`message:<call>`, `voicemail:<call>`, `hold:<booking>`), as the emails are claimed, so a redelivered webhook notifies once.
If FCM fails for every phone, the claim is released so a redelivery tries again; a claim older than two minutes counts as abandoned.
Rows older than 30 days are deleted when a new event is claimed.

Unregistered ids: an answer of 404 `UNREGISTERED` ("App instance was unregistered from FCM") or 403 `SENDER_ID_MISMATCH` deletes that phone's id; the app registers a new one the next time it opens.

Authentication (`src/push/fcm.ts`), checked against Google's "Using OAuth 2.0 for Server to Server Applications" and the FCM v1 reference on 2026-12-12:

1. The secret `FCM_SERVICE_ACCOUNT` is the service account JSON key; the Worker reads `client_email`, `private_key` and `project_id` from it.
2. It signs a JWT with RS256 (WebCrypto): `iss` the account's email, `scope` `https://www.googleapis.com/auth/firebase.messaging`, `aud` `https://oauth2.googleapis.com/token`, `iat`, and `exp` one hour later.
3. It trades it at `https://oauth2.googleapis.com/token` (`grant_type` `urn:ietf:params:oauth:grant-type:jwt-bearer`) for an access token, kept in memory until five minutes before it expires.
4. It sends `POST https://fcm.googleapis.com/v1/projects/<project_id>/messages:send` with `{"message": {"token", "data", "android": {"priority": "HIGH", "ttl": "86400s"}}}`.
   FCM marks `token` deprecated in favor of `fid` (Firebase Installation IDs), and says `token` also accepts a FID during the move, so it works for either kind of id the app sends.

Neither the key nor the access token is ever logged; the logs say `push_sent`, `push_failed` or `push_token_removed` with the type and a device id.
Without the secret nothing is sent or claimed, and `/health/deep` shows `push_config: false` without failing.

### Switching it on

These change live systems, so the owner runs them.

1. Firebase console, the project the app's `google-services.json` comes from: gear icon, "Project settings", "Service accounts", "Generate new private key".
   This can be the same kind of key Telnyx was given for call pushes, but a key of its own is better, so either can be revoked alone.
2. Store it in pass as `comms-hub/FCM_SERVICE_ACCOUNT` as downloaded, then delete the downloaded file (done on 2026-12-12).
   `../.env.pass` maps it with `multiline:`, because the key spans several lines; the deploy script puts it in a JSON secrets file, so the newlines arrive intact.
3. Apply migration 0017 (after 0016 from the hours work): `npx wrangler d1 migrations apply comms-hub-calls --remote`.
4. Deploy with the secrets (step 8 of "Deploy the whole batch"); the script sends `FCM_SERVICE_ACCOUNT` once it is in pass.
5. Check `/health/deep`: `ok` true with `migrations` and `push_config` true.
6. Install the app build from the same pull request and open it once, so it registers its id.

## Texting (built, switched off)

Texting (SMS) on the business number is built and tested on the server, and switched off.
The owner asked for it on 2026-12-13: build it out completely, keep it disabled in the code and hidden in the apps, and let him see his whole history with a person, calls and texts together.

### What exists

- `POST /telnyx/messaging`, the messaging profile's webhook, signed and checked exactly like the call webhooks (`src/texting/webhook.ts`).
- Incoming texts stored in D1 (`text_messages`, migration 0021), once each: Telnyx's message id is unique, so a redelivered webhook changes nothing.
- Delivery statuses (`message.sent`, `message.finalized`) stored on the outgoing text, the newest status kept even when events arrive out of order.
- Picture messages (MMS): only how many pictures came and their types are stored, never the pictures; the API shows "Picture message" where the words would be.
- Opt-outs: a STOP-type keyword records the number in `text_opt_outs`, START clears it, and the Worker then refuses to text that number.
- Sending from the owner's apps: `POST /api/texts`, owner only, with guard rails (below).
- Reading: conversations, one conversation, read marks, the unread count in `GET /api/counts`, texts in `GET /api/search`.
- `GET /api/people/<number>/history`: one feed of calls and texts with one person.
- A phone notification for each incoming text (type `text`, ids only), claimed once like the others.
- `scripts/telnyx-setup-texting.mjs`: reports, and on request sets up, the Telnyx side.
- The API contract for the Android app: `../docs/texting-api.md`.

Nothing sends a text on its own: the receptionist has no texting tool, and no job, schedule or email ever sends one.
No email is sent for a text.

### The switch

`TEXTING` in `wrangler.jsonc`, `off` today; anything but `on` is off.
While it is off:

- `POST /telnyx/messaging` checks the signature, then answers 200 `texting_off` and stores nothing (no text, no opt-out, no push).
- Every `/api/texts/**` route answers 404 `texting_off`, so nothing can send.
- `GET /api/status` says `texting: false`; the apps hide every texting screen and button on that.
- `GET /api/counts` says `texts: 0`, search finds no texts, and the person history holds calls only (`texting: false`).
- No texting table is read anywhere, so the Worker runs without migration 0021, and `/health/deep` checks 0021 only while texting is on.

### Receiving

Telnyx's payloads, as documented on [Receiving webhooks](https://developers.telnyx.com/docs/messaging/messages/receiving-webhooks) (checked 2026-12-13):

- `message.received`: `data.payload` has `id`, `direction` `inbound`, `type` `SMS` or `MMS`, `text`, `parts`, `from.phone_number`, `to[].phone_number`, `media[]` (`url`, `content_type`, `size`, `sha256`; the links expire after 30 days), `received_at`, and on a keyword `autoresponse_type`.
- `message.sent` and `message.finalized`: the outgoing text with `to[0].status` (`queued`, `sending`, `sent`, `delivered`, `sending_failed`, `delivery_failed`, `delivery_unconfirmed`) and `errors[]` (`code`, `title`, `detail`).
- Telnyx retries a failed delivery at most twice per address and may send an event twice or out of order, so the Worker stores by message id and orders statuses by rank and `occurred_at`.
- A 5xx answer (D1 failed) makes Telnyx try again; a payload that is not an event gets 400.

A text to another number on the same profile is ignored (`not_ours`).
A text from a number on the block list is kept for the record, marked read, and sends no push.
A status for an outgoing text the Worker did not send (from the portal, or a send whose answer was lost) is stored as an outgoing text when it came from the business number.

### Opt-outs

Telnyx handles STOP itself at the messaging profile level ([Advanced opt-in/out](https://developers.telnyx.com/docs/messaging/messages/advanced-opt-in-out)):
its default opt-out keywords (STOP, STOPALL, STOP ALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPT OUT, OPTOUT, OPT-OUT) create a block rule for the sender on the whole profile, START and UNSTOP remove it, and a send to a blocked number fails with error 40300 "Blocked due to STOP message".
The incoming keyword still reaches the webhook, with `autoresponse_type`.
The Worker keeps its own list as well: the same keywords, as the whole text in any case (so "please stop calling" is not an opt-out), record the number in `text_opt_outs`, START and UNSTOP clear it, and a 40300 from Telnyx records it too.
The keyword takes effect in the same transaction that stores the text, so a late redelivery of an old STOP cannot undo a later START.
Sending to an opted-out number is refused with 403 `opted_out` before Telnyx is asked.

### Sending and its guard rails

`POST /api/texts {to, text}` with an `Idempotency-Key` header, behind the same sign-in as every owner route (`src/texting/send.ts`), checked in this order:

1. The messaging profile (`TELNYX_MESSAGING_PROFILE_ID`) and `BUSINESS_NUMBER` are set; otherwise 503 `texting_not_set_up`.
2. US and Canada only, with the outgoing-call rules (`classifyDestination` in `src/outbound.ts`): no emergency, service, premium, Caribbean, US territory or international numbers (400 `number_not_allowed`).
3. At most 4 SMS parts: 612 plain characters, or 268 when the text holds an emoji or another character outside the GSM-7 alphabet (400 `text_too_long`).
4. Not on the block list (403 `number_blocked`) and not opted out (403 `opted_out`).
5. At most `TEXT_DAILY_CAP` (50) texts in any 24 hours and `TEXT_HOURLY_PER_NUMBER_CAP` (10) to one number in any hour (429 `daily_cap_reached`, `number_cap_reached`), checked in the same SQL statement that claims the send, so two sends at once cannot both slip under.

Once only: the client's key is stored on the text (unique) with a hash of the request, and passed to Telnyx as its own `Idempotency-Key` ([Send a message](https://developers.telnyx.com/api-reference/messages/send-a-message), kept 24 hours).
The same key again answers the same text (200, `replayed: true`); the same key for different words is 422 `idempotency_key_reused`.
When Telnyx's answer is lost (timeout, 5xx, 429), the text stays `sending` and the answer is 502 `send_unconfirmed`; a retry with the same key asks Telnyx again, and Telnyx replays its first answer instead of sending twice.
A retry more than 23 hours later is refused (the text is marked failed) because Telnyx no longer remembers the key.
A send Telnyx refuses is stored as failed with Telnyx's code and reason (502 `telnyx_refused`).
The setup script also sets a daily spending cap of 2 USD on the messaging profile, so Telnyx refuses past that whatever the Worker does.

### Turning it on (the owner, in this order)

These cost money or change the live line, so the owner does each one.

1. Carrier registration, for a sole proprietor ([Sole proprietor 10DLC](https://developers.telnyx.com/docs/messaging/10dlc/sole-proprietor), [guide](https://support.telnyx.com/en/articles/13545282-guide-to-sole-proprietor-10dlc-brand-and-campaign-registration)).
   US carriers block texts from an unregistered business number.
   In the Telnyx portal (Messaging, Compliance): create a brand of type Sole Proprietor with his own name, address, email and mobile number.
   Telnyx texts a PIN to that mobile; entering it verifies the brand (the brand fee is charged then).
   Create the one campaign a sole proprietor may have, use case `SOLE_PROPRIETOR`, with a description, how people opt in (they text the number first, or ask on a call), a HELP reply, a STOP reply and two sample messages.
   Assign the business number to the campaign (a sole proprietor campaign takes exactly one number).
   Sole proprietor campaigns are usually approved at once; check that the campaign is `ACTIVE`.
2. Deploy this code first if it is not live yet (texting stays off), then run the setup script, read-only, and read what it reports: `pass-env run -- node scripts/telnyx-setup-texting.mjs`.
3. Run it with `apply https://comms-hub-calls.<your-subdomain>.workers.dev`: it creates the profile "Comms Hub texting" (US and Canada, webhook `/telnyx/messaging`, API version 2, 2 USD a day) and attaches the business number.
4. Store the profile id: add `TELNYX_MESSAGING_PROFILE_ID=comms-hub/TELNYX_MESSAGING_PROFILE_ID` to `../.env.pass`, then `pass-env run -- node scripts/telnyx-setup-texting.mjs profile-id | pass-env set comms-hub/TELNYX_MESSAGING_PROFILE_ID`.
5. Set `TEXTING` to `on` in `wrangler.jsonc` (and the caps, if 50 a day and 10 an hour per number do not suit), in a pull request.
6. Apply migration 0021: `npx wrangler d1 migrations apply comms-hub-calls --remote`.
7. Deploy with the secrets (step 8 of "Deploy the whole batch"); the script sends `TELNYX_MESSAGING_PROFILE_ID` once it is in pass.
8. Check `/health/deep` (`migrations` true), `GET /api/status` (`texting: true`), then text the number from a phone and answer from the app.

To switch it off again, set `TEXTING` back to `off` and deploy; the stored texts stay, unseen, until it is on again.

### What it costs

Telnyx's list prices ([SMS pricing](https://telnyx.com/pricing/messaging), page dated 2026-08-10), per message part, US:

| | Telnyx | Carrier fee |
| --- | --- | --- |
| Outgoing SMS (10DLC) | 0.004 USD | AT&T 0.0035, T-Mobile 0.0045, Verizon 0.005, U.S. Cellular 0.005, others none |
| Incoming SMS | 0.004 USD | AT&T 0.0035, T-Mobile 0.0025, Verizon and others none |
| Incoming MMS | 0.005 USD | AT&T 0.009, T-Mobile 0.01, others none |
| Outgoing MMS (not built) | 0.015 USD | AT&T 0.009, T-Mobile 0.01, Verizon 0.007, U.S. Cellular 0.01 |

Sole proprietor registration ([10DLC fees](https://support.telnyx.com/en/articles/5634625-10dlc-fees-and-charges), [sole proprietor docs](https://developers.telnyx.com/docs/messaging/10dlc/sole-proprietor)): the brand 4.50 USD once (one Telnyx page says 4.00), campaign vetting 15 USD per submission, and 2 USD a month for the campaign.
These are carrier fees Telnyx passes on and may change; the portal shows the price before each step.
The number itself is already paid for (calls); the pricing page lists no extra monthly fee for texting on it.
As an example, 100 texts out and 100 in a month, one part each, cost about 0.85 + 0.70 = 1.55 USD, plus the 2 USD campaign fee.
Canadian rates are not on the pricing page.

### Not proven yet

- Nothing has run against the live Telnyx account: no profile exists, no number is attached, no text was sent or received. The payloads are from Telnyx's documentation, and the tests use them.
- The 10DLC list endpoints and field names the setup script reads (`/10dlc/brand`, `/10dlc/campaign`, `/10dlc/phone_number_campaigns`) are from the documentation; the script reports "not shown by the API" when they answer differently.
- Whether Telnyx's own HELP reply is set up by the campaign's HELP message or needs an auto-response on the profile (`/messaging_profiles/<id>/autoresp_configs`); carriers expect a HELP reply.
- Whether a status webhook can arrive before Telnyx's answer to the send (the Worker merges the two if it does; tested with a fake).
- Telnyx's `Idempotency-Key` on `POST /v2/messages`, replaying the first answer, is from the API reference, not observed.
- Texting Canadian numbers from a US 10DLC number, and its price.
- The Android app's texting screens (a later lane) and the Hub (no texting there yet).

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | Returns `ok`. No data, no authentication. |
| `GET /health/deep` | Authenticated check of D1, migrations and configuration (see "Deep health check"). |
| `GET`, `POST /blocklist` | Signed links for the block list and the voicemail list. GET shows a confirmation page, POST changes the list. |
| `GET /lists/<exp>/<sig>` | Both lists, each number with its undo. Signed link only. |
| `GET /calls/<id>/<exp>/<sig>` | The private page for one call. Signed link only, otherwise 403. |
| `GET /audio/<id>/<exp>/<sig>` | The recording of one call, with range requests. Signed link only. |
| `GET /brand/<file>` | The line icons. Public, cached. |
| `POST /telnyx/events` | The Call Control application's webhook. Every call event arrives here. Signed by Telnyx. |
| `POST /telnyx/outbound` | The app connection's webhook: the parked calls the owner places, and the far legs the Worker dials for them. Signed by Telnyx. See "Outgoing calls". |
| `POST /telnyx/insight` | The insight group's webhook. Stores the summary and emails it once. Signed by Telnyx. |
| `POST /telnyx/messaging` | The messaging profile's webhook: incoming texts and delivery statuses. Signed by Telnyx. While `TEXTING` is off it answers 200 `texting_off` and stores nothing. See "Texting (built, switched off)". |
| `POST /telnyx/variables` | The assistant's dynamic variables webhook (the caller card). Always 200. Signed by Telnyx. |
| `POST /telnyx/tools/find-times` | Webhook tool `find_times`. Signed by Telnyx. |
| `POST /telnyx/tools/hold-time` | Webhook tool `hold_time`. Signed by Telnyx. |
| `GET /google/connect/owner/<exp>/<sig>` | The one-time consent link (made by `worker/scripts/google-connect-link.mjs`). Redirects to Google. |
| `GET /google/callback` | Where Google sends the owner back. Shows the refresh token once. |
| `GET`, `POST /google/confirm/<id>/<exp>/<sig>`, `/google/decline/...` | Confirm and Decline a proposed time. GET shows a page, POST acts. |
| `GET`, `POST /google/save-contact/<id>/<exp>/<sig>`, `/google/add-email/...` | Save contact and Add this email. GET shows a page, POST acts. |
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

1. The app asks `GET /api/auth/google` for a one-time nonce: `{nonce, expiresAt}`.
   The nonce is 32 random bytes, valid for five minutes and for one sign-in, and stored only as a SHA-256 hash (`google_nonces`, migration 0012).
   At most 200 unexpired nonces exist at once, and the route shares the sign-in's rate limit.
2. The app runs Credential Manager's "Sign in with Google" with that nonce (`setNonce`), so Google puts it in the ID token's `nonce` claim, and gets a token issued for `GOOGLE_SERVER_CLIENT_ID`.
3. It sends `POST /api/auth/google` with `{idToken, deviceName}`, once.
4. The Worker checks the token in `src/google-signin.ts`: an RS256 signature against Google's keys at `https://www.googleapis.com/oauth2/v3/certs` (cached, refreshed for an unknown key id), the issuer `accounts.google.com` or `https://accounts.google.com`, the audience `GOOGLE_SERVER_CLIENT_ID`, the authorized party (`azp`) `GOOGLE_ANDROID_CLIENT_ID`, the expiry with one minute of tolerance, `email_verified`, and the email, which must equal `OWNER_EMAIL`.
   The owner check is the browser's own (`readOwnerEmail` and `isOwnerEmail` in `src/access.ts`), so both apps follow one identity rule.
   Last, the token's `nonce` claim must be one the Worker issued and has not used: the nonce is deleted in the same statement that finds it, so a captured token cannot be replayed.
   A token with no nonce, an unknown or already used one gets 401 `google_nonce_invalid`, an expired one 401 `google_nonce_expired`.
   A token that fails any earlier check does not use its nonce up.
5. When it passes, the Worker creates a device token named after the phone and answers `{session: {token, device: {id, name}}, account: {email}, businessNumber, assistantName, calling: {configured}}`.
   The app keeps the token in its Keystore-encrypted storage.
6. Whenever the app needs to register with Telnyx (opening, coming back online, woken by a call push, declining a pushed call), it asks `POST /api/calling/token` with its device token for a Telnyx login token (valid 24 hours) and logs the Telnyx SDK in with it.
   It may keep that login token until shortly before it expires; it never holds the SIP password.
7. Sign-out in the app calls `DELETE /api/devices/<its id>`, which deletes the session at once.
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
Codes include `unauthorized`, `session_expired`, `cross_site`, `not_found`, `bad_filter`, `bad_cursor`, `bad_number`, `calling_not_configured`, `calling_unavailable`, `web_session_required`, `too_many_devices`, `no_suggestion`, `in_progress`, `no_booking`, `already_decided`, `cannot_confirm`, `google_not_connected`, `google_refused`, `hold_not_deleted`, `bad_query` and `server_error`.
The app's sign-in adds `native_only`, `rate_limited`, `sign_in_not_configured`, `google_token_invalid`, `google_token_expired`, `not_allowed` and `unavailable`.

### Routes

| Route | Answer |
| --- | --- |
| `GET /api/auth/google` | A one-time nonce for the app's next sign-in (no session needed). 200 `{nonce, expiresAt}`; see "Google sign-in for the Android app". |
| `POST /api/auth/google` | The Android app's sign-in, the one route that needs no session. Body `{idToken, deviceName?}`; the token must carry the nonce from the GET. 201 with a new device token; see "Google sign-in for the Android app". |
| `GET /api/session` | `{signedInAs, assistantName, calling: {configured}, businessNumber}`. `signedInAs` is `{kind: "access", email}` or `{kind: "device", id, name}`. `businessNumber` is `BUSINESS_NUMBER` in E.164, or null. |
| `GET /api/calls?filter=&cursor=&limit=` | `{calls: CallListItem[], nextCursor}`, newest first, 30 per page by default (at most 100). `filter` is `all`, `missed`, `voicemail`, `assistant`, `human`, `blocked`, `flagged` or `messages` (the receptionist's calls plus recorded voicemails, for the Android app's Messages tab). |
| `GET /api/calls/<id>` | `{call: CallDetail}`, or 404. |
| `GET`, `HEAD /api/calls/<id>/audio` | The recording from R2, with range requests (206, 416). 404 when there is none. |
| `GET /api/blocked` | `{blocked: [{number, note, createdAt, lastCallAt, calls}]}`. |
| `POST /api/blocked` | Body `{number, note?}`. 201 when added, 200 when it was already blocked. The number may be typed as people write it; it is stored as E.164. |
| `DELETE /api/blocked/<E.164, URL-encoded>` | 204, or 404 when it was not blocked. |
| `GET /api/search?q=&limit=&cursor=` | `{results: [{id, who, when, kind, matched, snippet: {text, start, end}}], nextCursor}`: one search across the calls, newest first, 20 per page by default (1 to 50). `q` is 2 to 100 characters (400 `query_too_short`, `query_too_long` or `bad_query` otherwise), `cursor` is the one `/api/calls` uses. It looks in the contact's name and organization, the name the caller gave, the caller id name, the caller's number (typed in any format, from 3 digits, for a query made only of digits and `+ - ( ) .`), the receptionist's summary (gist, wants, role, next step), the conversation lines (caller and receptionist) and the voicemail's words once they are ready. `matched` is where the first match was, in this order: `name`, `number`, `summary`, `conversation`, `voicemail`. `kind` is `receptionist`, `voicemail`, `answered`, `missed`, `outgoing` or `blocked`. While `TEXTING` is on, texts are searched too: a text hit has `kind` and `matched` both `text`, `id` the text's id and `number` the conversation's number, merged with the calls under the same cursor. `snippet.start` and `snippet.end` are character offsets into `snippet.text` (end exclusive); the text is plain, never HTML. `%` and `_` are plain text. Matching is `LIKE`, so it ignores case for A to Z only. No email address is sent: no email column is read, and an address in a conversation shows as `[email hidden]`. Read-only. |
| `GET /api/contacts?q=&limit=` | `{contacts: [{id, name, organization, personal, numbers}], total}`: the owner's Google contacts from `contacts_cache`, one entry per person with all their numbers (E.164), sorted by name. `q` matches the name, organization or number (wildcards are plain text); `limit` is 1 to 1000 (default 500), and `total` counts all matches. `id` is the Google resource name without `people/`. The email address is never sent. Read-only; used by the Android app. |
| `GET /api/contacts/<id>` | `{contact: {id, name, organization, personal, numbers, blockedNumbers, recentCalls: [{id, startedAt, kind, durationSecs}]}}`: `blockedNumbers` are the contact's numbers on the block list now, `recentCalls` the latest 10 calls from any of the numbers. 404 for an unknown id. |
| `POST /api/contacts` | Body `{name, number, company?}`: saves a new contact to Google Contacts (label from the line, see "Lines") and puts it in `contacts_cache` at once, so the next call list shows the name. The name is required (up to 100 characters, no links), the number must be E.164 exactly (`+15555550100`), the company is optional (up to 100). Answers 201 `{contact: {name, organization, personal}, created: true}`, or 200 with `created: false` and the existing contact when the number already belongs to one (nothing is sent to Google). 400 `bad_name`, `bad_number`, `bad_company` or `bad_body`; 503 `google_not_connected`; 403 `needs_contacts_write` when Google refuses because the stored token has no contacts write permission (nothing is saved); 502 `google_refused` for any other Google refusal. Used by the Android app, "Save as contact". |
| `GET /api/status` | `{status: LineStatus}`. Read-only. `status.dataControls: true` tells the apps the retention, storage and person-delete routes exist. |
| `GET /api/settings/ringing`, `PUT /api/settings/ringing` | The owner's ringing hours (see "Ringing hours set from the app"). |
| `GET /api/settings/retention`, `PUT /api/settings/retention` | How long recordings and transcripts are kept: `{retention: {recordings, transcripts, chosen, recommended}}`; the PUT takes `{recordings, transcripts}` (each `30d`, `90d`, `6m`, `1y`, `2y` or `forever`). See "Retention and storage". |
| `GET /api/settings/retention/preview?recordings=&transcripts=` | What that choice would delete now, counted with the cleanup's own SQL; changes nothing. |
| `GET /api/storage` | Database size, its share of the backup ceiling, counts, audio bytes and the oldest item; one D1 batch, no R2 call. |
| `POST /api/people/<number>/delete` | Body `{"confirm": "<the same number>"}`. Removes everything about one caller, at most 500 calls a request; answers what was removed and `done`. |
| `POST /api/calling/token` | `{token, expiresAt}`: a Telnyx WebRTC login token. 503 `calling_not_configured` without a credential. |
| `GET /api/calling/outgoing?to=&since=` | `{call: {id, outcome, status} \| null}`: the newest outgoing call to `to` (E.164) stored at or after `since` (ISO time, at most 6 hours back). `outcome` is null while the call is still going. 400 `bad_number` or `bad_since`. See "Outgoing calls". |
| `GET /api/devices` | `{devices: [{id, name, prefix, createdAt, lastUsedAt, current}]}`. |
| `POST /api/devices` | Body `{name}`. 201 `{device, token}`; the token is never shown again. Browser session only. |
| `DELETE /api/devices/<id>` | 204. |
| `POST /api/calls/<id>/seen` | 204. Marks the call seen; only the first time counts. 404 for an unknown call. |
| `POST /api/calls/<id>/contact` | Saves the call's "Save contact" (or "Add this email") suggestion to Google, as the email's link does. 200 `{contact: {name, organization, personal}}`, also when it was saved before. 409 `no_suggestion` or `in_progress`, 503 `google_not_connected`, 502 `google_refused`. |
| `GET /api/bookings?upcoming=1` | `{bookings: Booking[]}`: holds waiting for a decision and confirmed meetings still to come, soonest first. Interview requests are left out. 400 without `upcoming=1`. |
| `POST /api/bookings/<id>/confirm`, `/decline` | 200 `{booking}`, also when the same decision was made before. The same steps as the email's Confirm and Decline links (`decideBooking` in `src/google/bookings.ts`). 404 `no_booking`, 409 `already_decided` or `cannot_confirm`, 503 `google_not_connected`, 502 `google_refused` or `hold_not_deleted` (declined, but the hold is still on the calendar). |
| `POST /api/bookings/<id>/cancel` | Cancels a confirmed meeting that has not ended: the calendar event is deleted with `sendUpdates=none` and the booking becomes `cancelled`. 200 `{booking, callerNotice}`, also when it was cancelled before (Google is not asked again). 404 `no_booking`, 409 `not_confirmed` (a hold is declined, not cancelled) or `meeting_over`, 503 `google_not_connected`, 502 `google_refused` (nothing changed, retry). See "Cancel and reschedule from the app". |
| `POST /api/bookings/<id>/reschedule` | Body `{startsAt}`, an ISO 8601 time with `Z` or an offset. Moves a confirmed meeting that has not ended to that start, with the same length. 200 `{booking, callerNotice}`, also for a repeat of the same request. 400 `bad_body`, `bad_time` or `time_in_past`; 404 `no_booking`; 409 `not_confirmed`, `meeting_over`, `time_taken` (another held or confirmed meeting overlaps), `changed_meanwhile` or `event_missing`; 503 `google_not_connected`; 502 `google_refused` (the old time is put back). |
| `GET /api/voicemail-list` | `{numbers: [{number, note, createdAt, lastCallAt, calls}]}`: numbers sent straight to voicemail. |
| `POST /api/voicemail-list` | Body `{number, note?}`. 201 when added, 200 when it was already on the list. Takes the number off the block list, as the signed links do. |
| `DELETE /api/voicemail-list/<E.164, URL-encoded>` | 204, also when it was not on the list. |
| `GET /api/app/latest` | The newest Android app build: `{versionCode, versionName, sizeBytes, sha256, notes, publishedAt}`, or 404 `{"error": "no_build"}` when none is published. See "App builds". |
| `PUT /api/push/token` | Body `{token}`: this phone's Firebase Cloud Messaging id, for phone notifications. 204. Device session only (403 `device_required` for the browser); 400 `bad_token`. The same id on another device row moves to this one. See "Phone notifications". |
| `DELETE /api/push/token` | 204. This phone gets no more notifications; its session stays. |
| `GET /api/counts` | `{counts: {messages, meetings, texts}}`: Messages not opened yet (receptionist calls where the caller spoke and recorded voicemails, as `filter=messages`, with `seen` false), holds waiting for the owner's decision, and incoming texts not opened yet (always 0 while `TEXTING` is off). Read-only; the app's tab badges. |
| `POST /api/texts`, `GET /api/texts/<id>`, `GET /api/texts/conversations`, `GET /api/texts/conversations/<number>`, `POST /api/texts/conversations/<number>/read` | Texting. Every one answers 404 `texting_off` while `TEXTING` is off. See "Texting (built, switched off)" and `../docs/texting-api.md`. |
| `GET /api/people/<number>/history?cursor=&limit=` | One feed of everything with one person, newest first: their calls always, their texts while `TEXTING` is on. See `../docs/texting-api.md`. |
| `GET`, `HEAD /api/app/download/<versionCode>` | The APK from R2 (`application/vnd.android.package-archive`, `Content-Length`, `Content-Disposition: attachment; filename="comms-hub-<versionName>.apk"`), with range requests. 404 for an unknown version. |

The search (`src/api/search.ts`) uses `LIKE` with escaped wildcards, not SQLite FTS5, on purpose.
An FTS5 table needs a migration, triggers to keep it current and a backfill, and the nightly backup (`src/backup.ts`) dumps every table in `sqlite_master`, including the FTS shadow tables, as rows that cannot be restored.
The database is small, so a bounded `LIKE` (query length, page size and a two character minimum) is exact and fast enough.
Move to FTS5 when the call history reaches tens of thousands of calls or the conversation lines hundreds of thousands, which is when a search starts to take noticeably over 100 ms; the backup would then need to skip the shadow tables and rebuild the index after a restore.

Filters: `all`, `missed` (the voicemail route, with or without a message), `voicemail` (with a recording), `assistant`, `human` (answered by the owner, once the human-first routing is deployed), `blocked`, `flagged` (any flag in `insight_flags`).
The cursor is opaque; it encodes the last row's time and id, so pages never repeat or skip a call.

A `CallListItem` has: `id`, `from` (E.164), `callerIdName`, `name` (the name the caller gave, else the caller id name), `organization`, `callerType` and `callerTypeLabel`, `gist`, `startedAt`, `durationSecs`, `route`, `kind` (`assistant`, `human`, `voicemail`, `missed`, `blocked` or `outgoing`), `direction` (`incoming` or `outgoing`), `to` (the number called, on an outgoing call), `outgoingResult` (the outcome of an outgoing call, or null), `fallbackReason`, `flags` (`[{code, label}]`, empty when there are none), `isSpam`, `audio` (`ready`, `saving` or `none`), `recordingSecs`, `contact` (the Google contact for the number from `contacts_cache`, `{name, organization, personal}`, or null), `booking` (the meeting the assistant proposed or held on the call, matched by call control id, or null), `seen` (false until the owner opens the call; a call he answered himself is seen), `callerAttestation` (`A`, `B`, `C` or null) with `callerAttestationValidated`, and `voicemailTranscript` (the voicemail's words, or null).
A `CallDetail` adds `to`, `answeredAt`, `screening`, `endedBy`, `summary` (`{gist, nextStep, facts: [{label, value}], missing, blockFirst, spokenLanguage}` or null; a callback number and email the caller gave come first in `facts`; `spokenLanguage` is the caller's language when it was not English, such as `"Spanish"`, and the summary is then a translation, otherwise null), `transcript` (`[{role: "assistant" | "caller" | "other", text, at}]`, without system and tool messages), `blocked` (whether the number is blocked now) and `contactSuggestion` (`{kind: "new" | "email", name, organization, hasEmail, status: "open" | "done"}` or null: the suggestion made for the number within three hours after the call, since a suggestion stores the number, not the call).
A `Booking` has `id`, `status` (`pending`, `confirmed`, `declined`, `expired`, `cancelled` or `interview`; one being confirmed reads `pending`), `kind` (`call`, `in_person` or `interview`), `startsAt`, `endsAt`, `guestName`, `hasGuestEmail`, `emailIsNew`, `reason`, `expiresAt` (while it is a hold), `callId` and `callerNumber`.
The guest's and the caller's email addresses never leave the server.
Every text field is the caller's or a model's words, cleaned as in the emails; clients must show it as text, never as HTML.
When a detail is opened for a call whose recording copy failed, the copy is retried in the background, as the call page does.

`LineStatus` has `worker` (`versionId`, `versionTag`, `deployedAt`, from the version metadata binding), `telnyx` (`lastEventAt`, `seenRecently` for an event within 24 hours), `spend` (`today` and `month` with calls, minutes, cents, limit and `over`, and `limitReached`), `ringing` (`mode`, `quietStart`, `quietEnd`, `doNotDisturb`, each null when this version has no such setting, and `ownHours`, true once the owner saved his own hours, which then replace the quiet hours), `calling.configured`, and `google`: `connected` (the three Google secrets are set), `contacts` (`{count, refreshedAt}` from the contacts cache, or null before the first refresh), `calendar` (`{name}`, where holds go) and `meetings` (`{timeZone, days, callWindow, inPersonWindow, holdExpiryHours}`, the meeting rules), and `texting` (true only while `TEXTING` is `on`; clients hide every texting screen and button while it is false). Nothing in it asks Google.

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
7. It reads `GET /api/lines`; with more than one line it shows each item's `line`, offers the line filter, shows which line is ringing and asks which line to call from (see "Lines").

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

Which credential: the telephony credential that the human-first routing lane creates ("<prefix> Phone App", on the credential connection "<prefix> App", see `scripts/telnyx-setup-calling.mjs` on `feat/ring-human-first`).
Its id is the secret `WEBRTC_CREDENTIAL_ID`:

```sh
pass-env set comms-hub/WEBRTC_CREDENTIAL_ID
cd worker && pass-env pipe comms-hub/WEBRTC_CREDENTIAL_ID -- npx wrangler secret put WEBRTC_CREDENTIAL_ID
```

Without it, `POST /api/calling/token` answers 503 `calling_not_configured`, and the Hub shows calling as "not set up yet" while everything else works.

How an inbound call reaches the browser: the human-first routing dials `APP_SIP_URI`, which is `sip:<that credential's sip_username>@sip.telnyx.com`, and bridges the caller when it is answered.
A browser registered with a login token for the same credential receives that call as an inbound call; the Hub shows its incoming-call sheet with Answer and Decline.
So the two lanes meet at one value: `APP_SIP_URI` names the credential whose id is `WEBRTC_CREDENTIAL_ID`.

Outbound calls from the dial pad and "Call back" go out through the same credential connection, parked and placed by the Worker; see "Outgoing calls".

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
3. Deploy as before: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs`; the app is built first.
4. Check that `curl <workers.dev url>/health` prints `ok` and `curl -i <workers.dev url>/api/calls` answers 401.
5. Set up Access as above, then the four optional secrets.

### App builds

The owner installs the Android app directly, not from a store, so new builds are kept here and the app and the Hub fetch the newest one.
Both routes need a session like every other `/api` route: the app's device token, or the Hub's Access login.
Without one they answer 401.

- Files: the R2 bucket `comms-hub-app-builds` (binding `APP_BUILDS`), one object per build, `builds/<versionCode>.apk`.
- Descriptions: the D1 table `app_builds` (migration 0013).
  D1 was chosen over KV because every other small record this Worker keeps is a D1 row, the newest build is one indexed `ORDER BY version_code DESC` query, and a build is inserted in one statement after its file is uploaded, so a build is never advertised before its file exists.
- Routes: `GET /api/app/latest` and `GET`/`HEAD /api/app/download/<versionCode>` (see "Routes"), in `src/api/appbuilds.ts`.
  Download answers range requests, so an interrupted download can resume.
- The Hub: Settings, "Get the app" (`/settings/app`) shows the newest version, size in MB, date and notes, and one Download button.
  The browser's own Access session covers the download link, so it works from the phone browser.
- Publishing: `node scripts/publish-app-build.mjs <apk> [--notes "text"] [--dry-run]` from the repository root.
  It reads versionCode and versionName from the APK with `aapt2 dump badging` (newest `build-tools` under `ANDROID_HOME`, or `~/.local/share/android/sdk`; it stops with a clear message when `aapt2` is missing), refuses a versionCode that is not higher than the newest published one, uploads the APK, then inserts the row.
  Afterwards it prints which builds beyond the newest 3 would be removed.
  It removes nothing; delete those objects and rows by hand once you are sure (`npx wrangler r2 object delete comms-hub-app-builds/builds/<code>.apk --remote`, then `DELETE FROM app_builds WHERE version_code = <code>`).
  The script handles no secrets: wrangler uses the Cloudflare login it already has.

Go live, run by the owner, in this order (the bucket must exist before a deploy that binds it, and the migration before the deploy because the deep health check probes the new table):

1. `cd worker && npx wrangler r2 bucket create comms-hub-app-builds`
2. `npx wrangler d1 migrations apply comms-hub-calls --remote`
3. `pass-env run -- node scripts/worker-deploy-with-secrets.mjs` (from the repository root)
4. Check: `curl -i <workers.dev url>/api/app/latest` answers 401, and `curl <workers.dev url>/health/deep` with the health token has `migrations` true.
5. `node scripts/publish-app-build.mjs <path to the APK> --dry-run`, then the same without `--dry-run` and with `--notes "..."`.
6. Open the Hub on the phone, Settings, Get the app: the version shows and Download fetches the APK.

Cost: nothing new while the owner stays inside R2's free allowance.
Cloudflare's R2 pricing page (https://developers.cloudflare.com/r2/pricing/, read 2026-12-09) lists a monthly free tier on Standard storage of 10 GB-month storage, 1 million Class A operations and 10 million Class B operations, and free egress.
Three builds of about 100 MB are 0.3 GB, a publish is a handful of Class A operations, and each download is one Class B read.
It would only cost money beyond 10 GB stored (then $0.015 per GB-month), 1 million writes a month, or 10 million reads a month (then $4.50 and $0.36 per million), none of which one owner and one phone come near.
The bucket must stay Standard storage, because Infrequent Access has no free tier.
The free allowance is shared with the recordings bucket (call audio, kept 90 days), which also counts against the 10 GB.
`wrangler r2 object put` uploads in one request, which suits an APK of this size; a build of several hundred MB would need a multipart upload instead.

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
- Calls placed from the browser or the app are parked and sent to `/telnyx/outbound` once `scripts/telnyx-app-outbound.mjs apply` has run; the Worker then stores them (see "Outgoing calls").
  The Hub already refreshes the list after every call, so they appear as soon as the server has them.
- The exact signaling hosts of the SDK beyond `rtc.telnyx.com`; the policy allows `wss://*.telnyx.com`.

## Lines

The account can answer more than one business number: for example a main line (the default line) and a second business, on the same Telnyx account, the same Worker and the same app.
Each line has its own icon, its own receptionist and settings of its own; everything else is shared.
The code is `src/lines.ts` (the model and the icons), `src/linesettings.ts` (per-line settings over the shared ones) and `src/api/lines.ts` (the API).

### The model

Migration `0024_lines.sql` adds the `lines` table, one row per number, and `line_settings`, one row per line that has settings of its own.
It also adds `line_id` to `calls`, `bookings` and `contact_suggestions`, and fills it for every row already stored: a call by its number (the number called, or the number called from for an outgoing call), else the default line.
It creates only the default line (with the id and name of the first deployment, and no number; run `node scripts/line-set.mjs --list` to see it and rename it with `--name`; the id is only a key, nothing reads it), so with one line every call, email and API answer is what it was before.
A call whose `line_id` is null (written before the column was filled, or while the `lines` table could not be read) is shown, emailed and called back on the line whose number it has, else on the default line.
The call list's line filter, the spending per line, the pushes and the meetings read only the column, so there such a call counts as the default line's.
`account_id` is reserved for an account that owns lines later; nothing reads it yet.

| Per line | Shared by every line |
| --- | --- |
| The number, the name and the icon (or chip colors when there is no icon) | The block list and spam screening |
| The receptionist (`assistant_id`; one Hazel per line, same name and voice) | The spending limit (one total; spend is shown per line) |
| Ring hours and "the receptionist takes every call" | Retention, storage and backups |
| Meeting settings, and the calendar holds are written to (`booking_calendar_id`) | Google contacts (one list; a contact saved from a call gets its line's label) |
| Where its call emails go (`summary_email`, else `EMAIL_TO`) | Devices, push, alerts and the daily and weekly emails |
| The caller id of its outgoing calls | Free and busy: every line's calendar is checked |
| `texting` (always off; texting per line is not built) | |

A call to a number no line has is the default line's.
A line other than the default without an assistant takes a message (`no_assistant_configured`), never another line's receptionist.
Free and busy times are read from the shared busy calendars plus every line's booking calendar, so a meeting on one line blocks that time on the other.
A contact saved from a call gets `lines.contact_label`, else the `LABEL_DEFAULT_LINE` var on the default line, else the line's name; Google creates the label if it is missing.

### Settings per line

Each per-line setting is either the line's own value or "Same as all lines" (null), which follows the shared setting (`owner_settings` and the variables).
`GET /api/lines/<id>/settings` answers the line's own values, the shared ones and what applies (`effective`).
Owner actions from the app (confirming, declining, cancelling or moving a meeting) use the shared meeting rules; the receptionist's lookups and holds use the line's.

### The emails

A call email, a voicemail email and a hold email show the line's icon and name at the top and go to the line's `summary_email` (a verified Email Routing destination), else to `EMAIL_TO`.
The daily list and the weekly summary are one email each: with calls on one line they look as before, with several lines they have a section per line, its icon first, default line first.

### Owner API

Every call, meeting, search hit and person-history item carries `line: {id, name, numberLast4, icon}`.
`icon` is `{x1, x2, x3}`, the tile's URLs on this Worker at 24, 48 and 72 px (`/brand/comms-tile-*.png`), or null for a line without an icon: show `name` then, in the line's chip colors from `GET /api/lines`.
Only the last four digits of a number are ever sent.

```json
{
  "id": "v3:session-0001",
  "from": "+15555550101",
  "kind": "assistant",
  "line": { "id": "second", "name": "Second line", "numberLast4": "0188", "icon": null }
}
```

| Route | Answer |
| --- | --- |
| `GET /api/lines` | `{lines: [{id, name, numberLast4, icon, isDefault, position, chip: {bg, fg}, configured: {number, assistant, bookingCalendar, summaryEmail}, texting}]}`, default first. `configured` says only whether a value is set, never the value. |
| `GET /api/lines/<id>/settings` | `{line, ringing: {takeAll, schedules, effective}, meetings: {own, shared, effective}, updatedAt}`. `takeAll`, `schedules` and `own` are null for "Same as all lines". 404 for an unknown line. |
| `PUT /api/lines/<id>/settings/ringing` | Body `{takeAll, schedules}`, both required, each a value or null. `schedules` has the shape of `PUT /api/settings/ringing`. 400 `bad_settings`. |
| `PUT /api/lines/<id>/settings/meetings` | Body `{meetings: {minutes?, bufferMinutes?, callWindow?, inPersonWindow?, days?} \| null}`; windows are minutes after midnight, days 1 (Monday) to 7. 400 `bad_settings`. |
| `GET /api/calls?line=<id>` | The call list of one line (with every filter). 400 `bad_line` for an unknown line. |
| `GET /api/calls/ringing` | `{calls: [{id, from, callerIdName, receivedAt, line}]}`: incoming calls ringing the owner now (started in the last 3 minutes, not answered, not ended), newest first. |
| `POST /api/contacts` | Takes an optional `line` (a line id): the new contact gets that line's label. 400 `unknown_line`. |

`GET /api/status` adds `spend.byLine: [{line: {id, name}, today, month}]`, one entry per line; the limit stays one total.

### Which line is ringing (for the Android app)

The app learns the line of an incoming call three ways, the first that arrives wins:

1. The SIP INVITE of the app's leg carries `X-Hub-Line: <line id>` and `X-Hub-Call: <call id>` (Telnyx `custom_headers` on the Dial).
   The Telnyx Android SDK hands INVITE headers to the app once the call is up on its socket, on the push path and the socket path alike.
   The headers are sent only while the account has more than one line, so a single line rings exactly as before.
2. Before the socket is up (a push woke the app), `GET /api/calls/ringing` lists the calls ringing now with their line; match the push's caller number to `from`.
3. Push notifications about a call (message, voicemail, meeting hold) carry `line_id` in their data, again only with more than one line.

The app shows the line's icon (or name) on the incoming call screen, in the call list and on each call, and can filter the list with `?line=`.

### Which line a call goes out on

The app (or the Hub) names the line in the outgoing call's `X-Hub-Line` custom header: a line id, or a line's number.
Without the header the Worker uses the line the person last called (a call back), else the default line.
The caller id is the line's number, or `BUSINESS_NUMBER` on the default line while it has none.
A header naming no line of the account is refused before anything is dialed, with the outcome `refused:unknown_line` (the app should word it as "That line is not one of yours").

### Setting up a line (the owner, in this order)

Nothing here runs on its own; every step changes the live account and waits for the owner's word.

1. Apply migration 0024 on its own, the same way as 0022 and 0023: `migrations apply` would also apply 0021, which must stay unapplied.
   `npx wrangler d1 execute comms-hub-calls --remote --file migrations/0024_lines.sql`, then record it so a later `migrations apply` skips it: `npx wrangler d1 execute comms-hub-calls --remote --command "INSERT INTO d1_migrations (name) VALUES ('0024_lines.sql')"`.
   Then deploy the Worker; with one line it behaves as before.
2. Create the line's receptionist: `pass-env run -- node scripts/telnyx-assistant-sync.mjs --dir assistant/local` (a copy of `assistant/examples/` with your own facts; try `--dry-run` first; it changes no number).
3. Add the line with its number and that assistant id, and move its past calls onto it:
   `pass-env run -- node scripts/line-set.mjs second --create --name "Second line" --number env:<NAME> --assistant-id <id> --backfill --dry-run`, then again without `--dry-run`.
   `env:<NAME>` reads a value from the environment, so a real number never appears on the command line or in the repository.
4. Optionally set `--calendar-id` (where its holds go), `--summary-email` (a verified Email Routing destination) and `--contact-label`.
5. Point the number's Telnyx connection at this Worker's Call Control app (the same one as the default line's number), and add any other calendar of that business to `GOOGLE_BUSY_CALENDAR_IDS` (a line's booking calendar already counts as busy).
6. Optionally give the line its own icon with `--icon <set>` (see `brand/README.md`); without one it shows its name.

`node scripts/line-set.mjs --list` shows each line and what is set on it, never the values.

## Events

State between events travels in `client_state` (base64 JSON), so the flow also works while D1 is down.

| Event | What the Worker does |
| --- | --- |
| `call.initiated` (incoming) | Stores the call, then the decision above: `reject`, `answer` for voicemail, Dial the first phone (with `client_state_update` on the caller's leg), or `answer` with `assistant.id`. |
| `call.answered` (caller) | Voicemail step only: `speak` the greeting. |
| `call.speak.ended` | Voicemail step only, and only if the greeting completed: `record_start` (mp3, beep, 120 seconds). After the failover Worker's apology: `hangup`. |
| `call.recording.saved` | Stores the recording link and length, then `hangup` on the voicemail path; in the background, copies the audio to R2, and for a voicemail emails the owner. |
| `call.conversation.start_failed` | Marks the call as voicemail (with the reason) and speaks the greeting. |
| `call.conversation.created`, `.ended` | Stores the conversation id; on `.ended` also the transcript and why it ended, then `hangup` unless the assistant handed the call on. |
| `call.hangup` (caller) | Stores the final status, length (from the answer when known) and hangup cause; hangs up a leg that is still ringing the owner. |
| `call.answered` (owner's leg) | App: `bridge`. Cell: `gather_using_speak` with the prompt. |
| `call.gather.ended` (cell prompt) | A 1: `bridge`. Anything else: `hangup` of the cell leg. |
| `call.hangup` (owner's leg, never bridged) | Dial the next phone, or `answer` the caller with the assistant. |
| `call.hangup` (owner's leg, bridged) | `hangup` of the caller's leg. |

Every Telnyx command goes through `src/telnyx.ts` with a `command_id`, such as `answer-<session id>`, so a repeated event cannot repeat a command (Telnyx keeps them for 60 seconds).
A failing command makes the route answer 500, so Telnyx redelivers the event; the `events` table skips an event that was already handled.
Other 4xx errors that mean the call is already gone are ignored for `hangup` only.

## Cron

One trigger, `*/15 * * * *`, runs every scheduled job side by side (`src/scheduled.ts`).
A job that throws is logged as `scheduled_job_failed` with its name and never stops the others.

| Job | What it does |
| --- | --- |
| `contacts_refresh` | When Google is connected and the contacts cache is older than `CONTACTS_REFRESH_HOURS`, refreshes it. |
| `hold_expiry` | Deletes calendar holds nobody decided on within `HOLD_EXPIRY_HOURS`, and sends one "Hold expired" email. |
| `daily_digest` | With `CALL_EMAILS` `daily` or `both`, sends "Today's calls" once a day at or after `DIGEST_TIME` (see "Daily list of calls"). Does nothing with `each`. |
| `weekly_summary` | With `WEEKLY_SUMMARY` `on`, sends "This week's calls" once a week on `WEEKLY_SUMMARY_DAY` at or after `DIGEST_TIME` (see "Weekly summary"). Does nothing when it is off. |
| `db_backup` | Once a day at or after `BACKUP_TIME`, writes a compressed SQL dump of every table to the `comms-hub-db-backups` bucket and removes copies beyond `BACKUP_KEEP_COPIES` (see "Nightly database backup"). |
| `balance_check` | Once a day at or after `BALANCE_CHECK_TIME`, reads the Telnyx balance and emails once per low period when it is below `LOW_BALANCE_DOLLARS` (see "Low-balance alert"). |
| `retention` | Removes recordings and transcripts older than the owner's chosen periods (nothing until he chooses), retries failed Telnyx deletes, and prunes internal logs older than 30 days, a bounded amount per run (see "Retention and storage"). |

## Authentication

Telnyx signs call events, insights, the variables webhook and the tools with Ed25519 (headers `telnyx-signature-ed25519` and `telnyx-timestamp`; the signed message is the timestamp, a pipe and the raw body).
The public key is shown in the Telnyx Mission Control Portal.
Timestamps more than five minutes away from now are rejected.
Every `/telnyx/` route requires a valid signature, with no token or other way in.
The owner's links are signed with HMAC-SHA256 and `LINK_SECRET`, checked in constant time.

## Spam flag detection

Telnyx documents `call_screening_result: "spam_likely"` on the `call.initiated` event (a support article also shows an object form).
The caller name "SPAM LIKELY" is checked as a secondary signal, and a missing field means not flagged (`src/screening.ts`).

## Data and migrations

D1 database `comms-hub-calls`.
Times are UTC ISO-8601 strings, phone numbers are E.164.
The `calls` table has one row per call, keyed by the Telnyx call session id; any event may create the row, a later event only fills what is missing, and the status only moves forward (initiated, answered, completed).
The `events` table lists every handled event by Telnyx's event id, with the sorted names (never the values) of its payload fields.
An insight is matched to its call by call session id, call control id or conversation id; if none match, the most recent assistant call from the last three hours without a summary is used, and the email says the match is by time.

Migrations are never edited once applied; each one only adds.
Apply them in order with `npx wrangler d1 migrations apply comms-hub-calls --remote`.

| Migration | What it does |
| --- | --- |
| `0001_init.sql` | `calls`, `events`, `insights`. Applied to the live database. |
| `0002_guardrails.sql` | `blocked_numbers`, `limit_alerts`; rebuilds `calls` (same columns and rows) so `route` may be `blocked`. Applied to the live database. |
| `0003_transcripts_recordings.sql` | `transcript_messages`, `call_recordings`; adds `calls.caller_name`, `voicemail_claimed_at`, `voicemail_emailed_at`. |
| `0004_ring_human_first.sql` | Rebuilds `calls` again (same columns and rows) so `route` may be `human`, and adds `answered_by`, `app_ring_secs`, `cell_ring_secs`, `human_leg_control_id`. |
| `0005_contacts_calendar.sql` | `contacts_cache`, `google_state`, `bookings`, `contact_suggestions`, `oauth_states`, `call_tool_state`. |
| `0006_call_flags.sql` | `insight_flags` (one row per flag); adds `insights.ended_by`. |
| `0007_device_tokens.sql` | `device_tokens` (the Android app's revocable tokens, stored as hashes); changes nothing else. |
| `0008_voicemail_list_caller_checks.sql` | `voicemail_numbers` (the voicemail list); adds `calls.caller_attestation` and `caller_attestation_validated` (the carrier's verdict), and `contact_suggestions.job_title` and `callback_phone`. |
| `0009_voicemail_transcript.sql` | Adds `calls.voicemail_transcript`, `voicemail_transcript_status` (`pending`, `ready`, `empty` or `failed`) and `voicemail_transcript_at`, all NULL while voicemail transcripts are off. |
| `0010_call_seen.sql` | Adds `calls.seen_at` (when the owner first opened the call in the Hub) and sets it to `received_at` for every call already stored, so the history does not open as all new. |
| `0011_call_digests.sql` | `call_digests` (one row per Los Angeles day: the claim, when the daily list was sent, its window and how many calls it held); changes nothing else. |
| `0012_google_nonces.sql` | Adds `google_nonces` (hash and expiry of the one-time nonces for the app's Google sign-in). |
| `0013_app_builds.sql` | Adds `app_builds` (one row per published Android build: versionCode, versionName, size, SHA-256, notes, time, R2 key). |
| `0014_db_backups.sql` | Adds `db_backups` (one row per Los Angeles day: the claim, its result, the copy's key and size, and when the failing-backup email went out). |
| `0015_balance_checks.sql` | Adds `balance_checks` (one row per Los Angeles day: the claim, the balance read in cents, a fixed error word) and `balance_alerts` (one row per low-balance period, so the owner is emailed once per period). |
| `0016_owner_settings.sql` | Adds `owner_settings` (at most one row: the "receptionist takes everything" switch and the weekly ring schedule as JSON, set from the Android app). |
| `0017_push_notifications.sql` | Adds `device_tokens.push_token` and `push_token_at` (the phone's FCM id, for phone notifications) and `push_sends` (one row per notification event, claimed before sending so it goes out once). |
| `0021_texting.sql` | Adds `text_messages` (one row per text, both directions, Telnyx's message id unique) and `text_opt_outs` (numbers that texted STOP). Apply it only when texting is switched on; nothing reads these tables while `TEXTING` is off, and `/health/deep` checks them only while it is on. 0018 to 0020 belong to other branches. |
| `0019_booking_cancelled.sql` | Widens `bookings.status` to take `cancelled` (the table is rebuilt, every row kept) and adds `bookings.rescheduled_at` (when the owner last moved a confirmed meeting from the app). Number 0018 belongs to another branch, so the numbers rise with a gap until it lands. |
| `0020_booking_calendar.sql` | Adds `bookings.calendar_id` (the calendar the booking's event is on; null for bookings made before, which the Worker treats as `primary`). |
| `0022_assistant_started.sql` | Adds `calls.assistant_started_at` (when the Worker gave the call to the assistant, see "Spending limit") and an index on it. Apply it before deploying the code that uses it: without the column every claim fails, so every caller gets voicemail (`limit_unavailable`) and `/health/deep` reports `migrations` false. |
| `0023_retention.sql` | Adds `retention_settings` (empty until the owner chooses, which reads as Keep forever), `call_recordings.removed_at` and `removed_after`, `calls.transcript_removed_at` and `transcript_removed_after`, `recording_deletes` (Telnyx deletes still to retry), `retention_days` (the cleanup's daily report) and `storage_alerts` (when the database-size email last went out). It needs nothing from 0021. Apply it before deploying the Worker that carries it: the call list reads its columns and `/health/deep` checks it. |
| `0024_lines.sql` | Adds `lines` (one row per business number; only the default line is created, with no number) and `line_settings`, and `line_id` on `calls`, `bookings` and `contact_suggestions`, filled for every row already stored (see "Lines"). It needs nothing from 0021 and applies on a database with 0020, 0022 and 0023 only. Apply it before deploying the Worker that carries it: new calls, holds and suggestions are written with `line_id`, and `/health/deep` checks it. |

`test/migrations.test.ts` applies them one by one on an empty database and on one that already holds rows, and proves that every row and column survives both rebuilds of `calls`.
The code that is live now keeps working against the new schema, so the migrations can be applied before the new code is deployed.

## Configuration

### Variables

Plain values in `wrangler.jsonc`, all text.
A missing or unusable value falls back to its default and is logged.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ASSISTANT_NAME` | `Hazel` | What the emails and pages call the assistant. Empty reads "the assistant". |
| `ASSISTANT_CENTS_PER_MINUTE` | `5.7` | Estimated cost of one assistant minute, US cents. |
| `DAILY_LIMIT_CENTS`, `MONTHLY_LIMIT_CENTS` | `300`, `2500` | Spending limits, US cents. |
| `MAX_OPEN_ASSISTANT_CALLS` | `3` | Assistant calls open at the same time, at most; the next caller gets voicemail. A whole number; `0` sends every call to voicemail. |
| `RING_MODE` | `off` | `off`, `app`, `app_then_cell` or `cell`. Anything else is `off`. |
| `VOICEMAIL_TRANSCRIPTION` | `off` | `on` writes each voicemail's words into its email and call page with Workers AI; anything else is `off`. Costs money past the daily free allowance: see "Voicemail transcripts". |
| `CALL_EMAILS` | `each` | `each` (an email per call and voicemail), `daily` (only flagged calls at once, the rest in one daily list) or `both`. Anything else is `each`. See "Daily list of calls". |
| `DIGEST_TIME` | `18:00` | When the daily list goes out, America/Los_Angeles, 24-hour. |
| `RING_APP_SECS`, `RING_CELL_SECS` | `15`, `20` | How long each phone rings, 5 to 45. Keep the cell shorter than its carrier's voicemail delay. |
| `QUIET_START`, `QUIET_END` | `21:00`, `08:00` | No ringing in this window, America/Los_Angeles, 24-hour. Equal values mean never quiet. |
| `DND` | `off` | `on` skips ringing always. |
| `TEXTING` | `off` | The one switch for texting. Anything but `on` is off. See "Texting (built, switched off)". |
| `TEXT_DAILY_CAP` | `50` | Outgoing texts in any 24 hours, in total (1 to 1000). |
| `TEXT_HOURLY_PER_NUMBER_CAP` | `10` | Outgoing texts to one number in any hour (1 to 1000). |
| `CELL_CALLER_ID` | `caller` | `caller` shows the caller's number on the cell, `line` the professional number. |
| `RING_PROMPT_VOICE` | empty | The prompt's voice; empty means the receptionist's voice. |
| `LABEL_PERSONAL`, `LABEL_DEFAULT_LINE` | `Personal`, empty | Google contact labels. Personal contacts are `is_personal`; Save contact on the default line uses `LABEL_DEFAULT_LINE` (empty: the line's name). Another line's label is its `contact_label`. |
| `CONTACTS_REFRESH_HOURS`, `CONTACTS_STALE_HOURS`, `CONTACTS_LOOKUP_BUDGET_MS` | `6`, `24`, `800` | Cache refresh by cron, the age after which a call asks Google, and how long a call waits for it. |
| `OWNER_FIRST_NAME` | empty ("the owner") | Used in the words the assistant says. |
| `OWNER_NAME` | empty | Your name as callers know it: "You've reached <name>" before the voicemail tone and "Call for <name>" on the cell. Empty leaves it out. |
| `MEETING_TIME_ZONE` | `America/Los_Angeles` | |
| `CALL_WINDOW_START`, `CALL_WINDOW_END` | `08:00`, `12:00` | When calls are offered. |
| `IN_PERSON_WINDOW_START`, `IN_PERSON_WINDOW_END` | `17:00`, `20:00` | When meetings in person are offered. |
| `MEETING_DAYS` | `1,2,3,4,5` | Weekdays, 1 is Monday. |
| `MEETING_MINUTES`, `MEETING_BUFFER_MINUTES` | `30`, `15` | Slot length and the free time kept around other events. |
| `MEETING_EARLIEST_DAYS_AHEAD`, `MEETING_HORIZON_DAYS` | `1`, `14` | The earliest day offered (1 is tomorrow) and how far ahead anything may be offered or held. |
| `FIND_TIMES_MAX_PER_CALL`, `HOLD_MAX_PER_CALL`, `HOLD_MAX_PER_NUMBER`, `HOLD_MAX_PENDING` | `2`, `1`, `2`, `5` | The tool limits. |
| `HOLD_EXPIRY_HOURS` | `24` | A hold nobody decided on is deleted after this. |
| `GOOGLE_CALENDAR_ID` | `primary` | The calendar bookings are written to. May be set as a secret instead, which replaces this value; see "Which calendars the receptionist uses". |
| `BACKUP_TIME` | `03:00` | When the nightly backup is written, America/Los_Angeles, 24-hour. |
| `BACKUP_KEEP_COPIES` | `14` | How many daily copies are kept, 1 to 90. |
| `BACKUP_ALERT_AFTER_DAYS` | `2` | Failed days in a row before the owner gets one email, 1 to 30. |
| `LOW_BALANCE_DOLLARS` | `4` | The Telnyx balance, in dollars, below which the owner gets one email per low period. `0` is off. See "Low-balance alert". |
| `BALANCE_CHECK_TIME` | `09:00` | When the balance is read, America/Los_Angeles, 24-hour. |
| `HUB_URL` | empty | The Hub web app's address (`https://...`). When set, every email and the call page link "Open in call history" to `<HUB_URL>/call/<session id>`, and the lists link goes to `<HUB_URL>/blocked`; empty means the emails link the signed call page. |
| `WORKER_URL` | empty | This Worker's own address (`https://...`), for the cron job's "Hold expired" email only: its brand icon and the call page link. Empty means a text-only brand there. |

After changing `wrangler.jsonc`, run `npm run types` to regenerate `worker-configuration.d.ts`.

### Secrets

Worker secrets, never committed; names only in `../.env.pass`, values in pass.

| Name | Required | What it is |
| --- | --- | --- |
| `TELNYX_API_KEY` | yes | Telnyx API key, for Call Control commands and recording lookups. |
| `TELNYX_PUBLIC_KEY` | yes | The account's webhook public key from Mission Control (base64, 32 bytes). |
| `ASSISTANT_ID` | yes | The id of the assistant "<prefix> Receptionist" (the prefix is `RESOURCE_PREFIX`, default "Comms Hub"). |
| `EMAIL_TO` | yes | Where the owner's emails go. |
| `EMAIL_FROM` | yes | The sender address, on a domain onboarded to Cloudflare Email Sending. |
| `LINK_SECRET` | yes | Signs every owner link. Create with `pass-env generate comms-hub/LINK_SECRET`. Changing it makes older links stop working. |
| `HEALTH_TOKEN` | yes | Bearer token for `/health/deep`; the failover Worker needs the same value. Create with `pass-env generate comms-hub/HEALTH_TOKEN`. |
| `APP_SIP_URI` | no | The phone app's SIP address, `sip:<sip_username>@sip.telnyx.com`. |
| `OWNER_CELL` | no | The owner's cell number, E.164. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | no | The OAuth client from the Google Cloud console. |
| `GOOGLE_REFRESH_TOKEN` | no | The refresh token shown once by `/google/callback`. |
| `ACCESS_TEAM_DOMAIN` | no | `https://<team>.cloudflareaccess.com`. Without all three Access values, the Hub and its API refuse everyone (see "Owner API and the Hub"). |
| `ACCESS_AUD` | no | The Access application's Application Audience (AUD) tag. |
| `OWNER_EMAIL` | no | The one address that may use the Hub. Never in the repository. |
| `WEBRTC_CREDENTIAL_ID` | no | The telephony credential the browser and the Android app call with. Without it, calling shows "not set up yet". |
| `GOOGLE_SERVER_CLIENT_ID` | no | The Google OAuth client of type "Web application" made for the Android app's sign-in; its id is the `aud` of the app's Google ID tokens. Not the client Access uses, and not `GOOGLE_CLIENT_ID` (contacts and calendar). |
| `GOOGLE_ANDROID_CLIENT_ID` | no | The Google OAuth client of type "Android" for the app's application id (`app.commshub` unless you set another) and the signing certificate; its id is the token's `azp`. |
| `BUSINESS_NUMBER` | no | The professional number in E.164 (`+1...`), shown on the app's outgoing calls. Never in the repository. |
| `FCM_SERVICE_ACCOUNT` | no | The Firebase service account key (the whole JSON file, on one line) that may send FCM messages for the app's Firebase project. Without it, no phone notifications are sent and `/health/deep` shows `push_config: false`. See "Phone notifications". |
| `TELNYX_MESSAGING_PROFILE_ID` | no | The Telnyx messaging profile texts are sent with (`scripts/telnyx-setup-texting.mjs profile-id` pipes it into pass). Without it, or without `BUSINESS_NUMBER`, `POST /api/texts` answers 503 `texting_not_set_up`. See "Texting (built, switched off)". |

The required ones are listed in `wrangler.jsonc` under `secrets.required`, so a deploy fails while one is missing on the Worker.
The optional ones are declared once in `src/optional-secrets.d.ts` and switch a feature on when set.
In `../.env.pass` the optional names are commented out until their entries exist in pass, because `pass-env run` fails for every command when a listed entry is missing; uncomment each line after `pass-env set` (check with `pass-env check`).

`scripts/worker-deploy-with-secrets.mjs` deploys with the secrets in one step.
It refuses to run while a required secret is missing, or when its required list differs from `secrets.required`.
It sends an optional secret only when it is set in pass.
`wrangler deploy --secrets-file` keeps every secret that is not in the file: the Wrangler docs say "Existing secrets not included in the file are preserved from the previous version" and "Secrets are never deleted by a deployment".
So an optional secret already set on the Worker (for example with `wrangler secret put`) is not removed by a deploy, with one exception.
`GOOGLE_CALENDAR_ID` is also a variable in the config file, and a variable replaces a secret of the same name: a deploy that does not send the secret deletes it, and bookings go to `primary` again.
So keep the calendar's id in pass and deploy with the script, never with a plain `npx wrangler deploy`.
To remove a secret, use `npx wrangler secret delete <NAME>`.

### Bindings

| Binding | What it is |
| --- | --- |
| `DB` | D1 database `comms-hub-calls`. |
| `RECORDINGS` | R2 bucket `comms-hub-recordings` (90-day lifecycle rule on `recordings/`). |
| `APP_BUILDS` | R2 bucket `comms-hub-app-builds`: the Android app's APKs (`builds/<versionCode>.apk`). See "App builds". |
| `DB_BACKUPS` | R2 bucket `comms-hub-db-backups`: the nightly database copies (`daily/<day>.sql.gz`). A bucket of its own, so the job cannot reach recordings or app builds. See "Nightly database backup". |
| `EMAIL` | Cloudflare Email Sending. |
| `AI` | Workers AI, for voicemail transcripts. Used only while `VOICEMAIL_TRANSCRIPTION` is `on`; marked `remote` because Workers AI always runs on Cloudflare. |
| `ASSETS` | The built Hub web app (`web/dist`). No setup. |
| `CF_VERSION_METADATA` | The running Worker version, for the Hub's status screen. No setup. |
| `AUTH_LIMITER` | Workers Rate Limiting for the Android app's sign-in, 10 a minute per client address. No setup. |

The failover Worker has its own: `STATE` (KV namespace `comms-hub-failover-state`) and `EMAIL`.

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

Tests run inside the Workers runtime with local D1 databases and R2, a fake Telnyx API, a fake Google and a fake Workers AI, so they need no network and no secrets.
`vitest.config.ts` sets `remoteBindings: false`, so the `AI` binding never opens a connection to the Cloudflare account during tests.
`test/seams.test.ts` drives whole calls across the three features (a call the owner answers, a call that falls through to the assistant, the tools on every route, the cron jobs).
`npm run dev` starts the Worker locally on port 8790.

## Deploy the whole batch

These steps change live systems, so the owner runs them, in this order.
The Worker is already live with migrations 0001 and 0002; skip a step whose result already exists (each step says how to check).

1. Merge the batch and update the local copy: `git switch main && git pull`, then `cd worker && npm ci && npm test`.
2. Log in: `npx wrangler whoami` (or `npx wrangler login`).
3. Back up the database before its `calls` table is rebuilt: `npx wrangler d1 export comms-hub-calls --remote --output ~/backups/comms-hub-calls-before-batch.sql`, to a folder outside the repository.
   Also note the current bookmark for a point-in-time restore: `npx wrangler d1 time-travel info comms-hub-calls`.
4. Create the recordings bucket and its 90-day rule:
   `npx wrangler r2 bucket create comms-hub-recordings`, then `npx wrangler r2 bucket lifecycle add comms-hub-recordings expire-recordings-90d recordings/ --expire-days 90`.
   Check with `npx wrangler r2 bucket lifecycle list comms-hub-recordings`.
5. Create the failover Worker's KV namespace (skip if `../failover/wrangler.local.jsonc` already has a real id): `npx wrangler kv namespace create comms-hub-failover-state`.
6. Fill the placeholders in your local copies (never commit them): the printed KV id into `kv_namespaces[0].id` in `../failover/wrangler.local.jsonc`, and this Worker's address into `vars.MAIN_URL` there.
   `database_id` in `wrangler.local.jsonc` is the live database.
7. Apply the migrations: `npx wrangler d1 migrations apply comms-hub-calls --remote` (every one not applied yet, up to 0011, in order).
   The running code keeps working against the new schema.
   Check with `npx wrangler d1 migrations list comms-hub-calls --remote`: nothing left to apply.
8. Switch voicemail transcripts on (the owner's decision): set `VOICEMAIL_TRANSCRIPTION` to `on` in `wrangler.jsonc` before deploying.
   The code's default stays `off`, so a later deploy from a checkout where it is still `off` switches transcripts off again; keep the change for every deploy (see "Voicemail transcripts").
   Then deploy this Worker with its secrets: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs` (from the repository root).
   It prints the names it sends; `RING_MODE` is `off` and Google is not connected, so callers notice nothing new except the emails.
9. Check it: `curl <url>/health` prints `ok`, `curl <url>/health/deep` answers 401, and the same request with `Authorization: Bearer <HEALTH_TOKEN>` answers `{"ok":true,...}` with `migrations`, `ring_config` and `transcription_config` true.
   Use your own copy of the token, and never paste it into a chat or a file.
10. Deploy the failover Worker: `pass-env run -- node scripts/worker-deploy-with-secrets.mjs failover` (see `../failover/README.md`).
11. Run the routing setup, which updates the insight schema (the flags, `caller_title`, `spoken_language` and English-only summaries), switches on the carrier's SHAKEN/STIR data and sets the failover webhook: `pass-env run -- node scripts/telnyx-setup-routing.mjs <url> <last 4 digits> <failover url>`.
    Every line of its read-back must say `OK`.
12. Test the emails, the call page and the recordings with real calls (below).
13. Ringing the owner: run `pass-env run -- node scripts/telnyx-setup-calling.mjs` (every line `OK`), store `OWNER_CELL` (and later `APP_SIP_URI`) with `pass-env set comms-hub/OWNER_CELL`, uncomment its line in `../.env.pass`, and send it with `cd worker && pass-env pipe comms-hub/OWNER_CELL -- npx wrangler secret put OWNER_CELL`.
    Set `RING_MODE` to `cell` in `wrangler.jsonc` (until the app is ready), deploy again (step 8), check `ring_config: true`, and run the ring tests below.
14. Google: do the owner's one-time Google setup above, add the variables webhook, the two tools and the instruction text to the assistant, and run the Google tests below.
    Deploying is not needed for Google: the secrets take effect when set.

The setup scripts and their order: `telnyx-setup-routing.mjs` (step 11, after the Worker is live), `telnyx-setup-calling.mjs` (step 13, needs the application from step 11), `google-connect-link.mjs` (step 14, after the Google client secrets are on the Worker).

## Roll back

- The phone number straight to the assistant, bypassing this Worker: `pass-env run -- node scripts/telnyx-setup-receptionist.mjs <last 4 digits>`.
- Stop ringing the owner: set `RING_MODE` to `off` (or `DND` to `on`) and deploy.
- Stop Google: the features degrade on their own when the token is revoked at myaccount.google.com/permissions; `npx wrangler secret delete GOOGLE_REFRESH_TOKEN` stops every Google request.
- The previous code: `npx wrangler rollback` (choose the version before this batch).
  It keeps working against the new schema, because the migrations only add columns and tables and widen a CHECK; leave the migrations in place.
- The database, only if the migrations themselves went wrong: `npx wrangler d1 time-travel restore comms-hub-calls --bookmark=<the bookmark from step 3>`.
  This overwrites everything written since, so it is the last resort; the export from step 3 is the copy of the data from before the batch.
- The spending limit: set both limits to a very high number and deploy.
  The block list: `npx wrangler d1 execute comms-hub-calls --remote --command "DELETE FROM blocked_numbers"`.

## Test with real calls

Watch `npx wrangler tail` during the tests, and check the call row each time with `npx wrangler d1 execute comms-hub-calls --remote --command "SELECT route, answered_by, app_ring_secs, cell_ring_secs, status, duration_secs, end_reason FROM calls ORDER BY received_at DESC LIMIT 1"`.

### Guardrails

- Block list: make a link with `scripts/comms-block.mjs block <your test phone's number> <url>` and open it on your phone.
  The page must ask to confirm, and nothing changes until you press Block.
  Call from that phone: the call must be rejected at once, and the row must say `blocked`.
  Press Unblock on the result page, call again, and the assistant must answer.
- Voicemail list: from a call email of your test phone, press Send to voicemail, then the button on the page.
  Call from that phone: no phone of yours may ring, you must hear the voicemail greeting, and the row must say `voicemail` with `fallback_reason` `voicemail_list`.
  Leave a message: the voicemail email must say "Voicemail: on your voicemail list" and offer "Let Hazel answer".
  Press it, call again, and the assistant must answer.
  Open "See your block and voicemail lists" from a result page: both lists, each number with its undo.
- Spending limit: temporarily deploy with `DAILY_LIMIT_CENTS` set to `1`, place one call to the assistant, then a second one.
  The second call must hear the voicemail greeting, the row must have `fallback_reason` `daily_limit`, and exactly one "daily spending limit reached" email must arrive.
  Put the real limit back and deploy again.
- Open assistant calls: temporarily deploy with `MAX_OPEN_ASSISTANT_CALLS` set to `1` (and `RING_MODE` `off`), call from one phone and stay on with the assistant, then call from a second phone.
  The second call must hear the voicemail greeting, with `fallback_reason` `open_calls_limit` and no limit email; after the first call hangs up, a third call reaches the assistant.
  Put the real value back and deploy again.
- Deep health: call `/health/deep` without the token (401), and with it (200).

### Emails, call page and recordings

- Summary: call, talk to Hazel as a recruiter would (name, company, role, pay, a callback number), and hang up.
  The email must open with the line's icon and name, the outcome, length and cost in dollars, then the contact details once, the gist, the next step with Block and Send to voicemail, the facts given and what is missing, with a subject of about 70 characters at most.
  Check it in Gmail on the phone in light and in dark mode: the icon must read on both.
  Call and say nothing: the email must say "No one spoke".
- Flags: call as a salesperson pitching a service: the subject must have the block prefix, the "Flagged" pills must show, and Block must be the red button inside Next step.
  Run the routing setup first (step 11), or the insight has no flags.
- Voicemail: temporarily set the `ASSISTANT_ID` secret to a made-up id, call, leave a message of a few seconds and hang up.
  One voicemail email must arrive with the reason and Listen.
  Hang up without speaking after the beep: no email.
  Put the real id back.
- Voicemail transcript (only with `VOICEMAIL_TRANSCRIPTION` `on`): leave a voicemail of about 20 seconds with a name and a callback number.
  The email must arrive within a few seconds of hanging up, with "What they said" holding the words (or "not ready yet"), and the call page must show them.
  `SELECT voicemail_transcript_status, voicemail_transcript_at FROM calls ORDER BY received_at DESC LIMIT 1` says `ready`; the log line `voicemail_transcribed` gives the time Whisper took (`ms`).
  Leave a full 2-minute message once and check the email still came within a few seconds.
- Another language (after the routing setup, step 11): call and leave a message in Spanish.
  The summary email must be in English with "Spoken in Spanish, translated" under the gist, and the call page must show the same line and the transcript as spoken.
- Daily list: set `CALL_EMAILS` to `daily` (and `DIGEST_TIME` a little ahead for the test) and deploy.
  An ordinary call and a voicemail must send no email; a sales pitch must still email at once.
  On the first cron run after `DIGEST_TIME`, one "Today's calls" email must list both calls (and the pitch), and no second one may come that day; `SELECT * FROM call_digests` shows the day with `sent_at` and `call_count`.
  Put `DIGEST_TIME` back to the time you want.
- Weekly summary: set `WEEKLY_SUMMARY` to `on`, `WEEKLY_SUMMARY_DAY` to today's weekday and `DIGEST_TIME` a little ahead, and deploy.
  On the first cron run after `DIGEST_TIME`, one "This week's calls" email must come with the totals and the people of the last seven days, and no second one that day; `SELECT * FROM call_digests WHERE day_key LIKE 'week-%'` shows the week with `sent_at` and `call_count`.
  Put the settings back to the values you want.
- Call page: press Read transcript, then go back and press Listen: the page opens on each section, outlined, and the audio plays and seeks.
  Open the link with one character changed: a plain 403.
- Recording copy: `SELECT call_session_id, size_bytes, stored_at, attempts, last_error FROM call_recordings ORDER BY created_at DESC LIMIT 5` shows the copies and any failure.
- Hang up after the assistant stops: when Hazel ends the conversation, the line must drop within a second or two.

### Ringing the owner

1. With `RING_MODE` `cell`, call the professional number from another phone.
   The caller must hear ringback, the cell must show the caller's number, answering must play the prompt, and pressing 1 must connect the two.
   Hang up on the cell side: the caller's line must drop too.
   The row must say `human`, `cell`, with `cell_ring_secs`, and no email may arrive.
   Open its call page with `pass-env run -- node worker/scripts/call-link.mjs <session id> <url>` (or from the Hub app): "You answered on your cell" with the ring time.
   If the cell shows nothing or the call fails at once, look for `ring_not_accepted` with `sip` 403 and set `CELL_CALLER_ID` to `line`.
2. Call again, answer the cell and press 2: the cell must hang up and the caller must reach the assistant.
   The summary email must show "Cell rang ..." in its meta line, and its length must not include the ringing.
3. Call again and let the cell ring out: after `RING_CELL_SECS` the assistant must answer, and the carrier's voicemail must never pick up first.
4. Call again, answer the cell and stay silent: after two prompts the cell must hang up and the assistant must answer.
5. Call again and hang up the calling phone while the cell rings: the cell must stop ringing within a second or two, and nothing else may ring.
6. With the app installed, set `RING_MODE` to `app_then_cell`, store `APP_SIP_URI` as in step 13, and answer in the app: connected at once, no prompt, the row says `app`.
   Decline in the app: the cell must ring next.
   With the app signed out or the phone off: the cell must ring after the app's ring time at most.
7. Set `DND` to `on`: the assistant must answer at once.

### Google contacts and calendar

1. Open the connect link on the phone: Google's consent screen, then the token page with a Copy button.
2. Within a quarter hour the cron job fills the contacts cache: the logs show `contacts_refresh` with `ok: true`.
3. Call from a number in the owner's contacts: the assistant greets the caller by first name and does not ask for the name.
   Call from a number that is not in the contacts: no name is used.
4. Ask to meet: three times in words, matching the calendar.
   Choose one and give an email address: a tentative event "HOLD: <name> (call)" appears, with no guests, and nobody gets an email.
5. The summary email has the Proposed time panel with Confirm as its only filled button.
   Open Confirm on the phone, press the button: the event becomes confirmed with the guest invited and a Meet link, and the page shows a green "Confirmed".
   Repeat with Decline: the hold disappears.
6. Call from a new number and give a name: the summary email has the quiet "Save contact (<label>)" link; saving it creates the contact with the label, and the next call greets the caller by name.
7. Leave a hold alone for `HOLD_EXPIRY_HOURS` (or set it to 1 for the test): the hold is deleted and one "Hold expired" email arrives with Call back.
8. Say "interview" on a call: no time is offered, and the summary email has an "Interview request" panel.
9. Ask for times three times (the third is refused in words), and ask for a second hold on the same call (refused).
10. With `RING_MODE` on, answer a call yourself: the logs show no `/telnyx/variables` or tool request for that call.

## Not settled by the documentation

Telnyx:

- Whether `shaken_stir_attestation` arrives on every inbound `call.initiated` once `shaken_stir_enabled` is on, and in which case (the schema's example is `A`; conversation metadata uses `a`); the Worker accepts either and shows "No verification sent" when it is missing. The stored payload field names in `events.payload_keys` show whether it arrives.
- How long Telnyx keeps an unanswered inbound leg waiting, for the assistant's `answer` and while the owner's phones ring; the wait is bounded as above.
- What the caller hears while their leg waits unanswered; the caller's own carrier normally plays ringback.
- Whether `bridge` may be sent to a caller's leg that was never answered; Telnyx's own tutorial does it, and if a real call shows it refused, the leg is hung up and the caller gets the assistant.
- Whether `client_state_update` works on an unanswered inbound leg; if not, it is logged (`ring_state_update_failed`) and D1 is used to cancel.
- Whether a Dial to the app's SIP address needs `sip_uri_calling_preference` on its connection; the script sets `internal`.
- Whether an unanswered outbound leg is billed, and the exact SIP causes for declined, unregistered and push-timeout cases; every cause is treated the same: next step.
- Whether Telnyx fills `{{call_control_id}}` in `preset_body_fields`; if the placeholder arrives unfilled, the Worker answers 403 and no hold is made.
- Whether `call.conversation.start_failed` can arrive before `call.answered`; if so, the speak command fails and the event is retried.
- Whether `call.recording.saved` echoes the `client_state` of `record_start`; if not, the Worker uses the stored route.
- Whether a flagged call carries `call_screening_result` on `call.initiated`, and in which form; the stored payload field names will show it.
- Whether the download URLs from `GET /v2/recordings/{id}` need the API key; the Worker tries without a key first, then with it for a telnyx.com host that answered 401 or 403.
- The shape of `messages` in `call.conversation.ended`; the Worker accepts `role`, `content` and `timestamp` and skips anything else.
- Whether the Telnyx insight accepts the long `description` text in the schema; the setup script prints Telnyx's error if it is refused.
- The insight webhook shape (`call.conversation_insights.generated` inside `data`, or `conversation_insight_result`); the Worker accepts both.
- Whether the daily and monthly estimate matches the invoice; the rate is the owner's figure.

Google:

- Whether a tentative event counts as busy in free/busy; the Worker also treats its own pending holds as busy.
- Whether `calendar.events.owned` allows patching an event it created; if the first Confirm fails with a permission error, change the scope in `src/google/oauth.ts` to `calendar.events` and connect again.
- PKCE for a web application client: the Worker sends `code_challenge` with the client secret; if Google rejects the exchange, remove the PKCE fields in `src/google/oauth.ts` and `src/google/client.ts`.
- The exact scope list of the People API contact group endpoints; this Worker uses `contacts` for reading and saving.

## Things to know

- If the database is unavailable, the call is still answered and the flow still works; ringing the owner is skipped.
- If `ASSISTANT_ID` is missing, callers get the voicemail instead of silence.
- If this Worker answers 5xx for an event, Telnyx also tries the failover URL, which answers the call; that is why a failed block or a failed limit check answers 200.
- The recording link in `calls.recording_url` expires after ten minutes; the audio is copied to R2 at once, so use the call page instead.
- The Hub web app (branch `feat/hub-web-app`) reads the same tables and already knows the `human` route.
