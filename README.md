# Comms Hub

Comms Hub is a small, low-cost phone system for a professional identity that does not depend on an employer, a personal phone number or any single app.
A dedicated Telnyx number takes calls.
A Cloudflare Worker screens each one, then sends it to an AI receptionist, to voicemail, or rejects it.
Every call is stored in a database the owner controls, and a summary email arrives within seconds of hanging up.
N8 Builds comes first.
The same patterns are meant to be reused for TechForPros later, and personal communication stays separate.

Contact: contact@n8builds.dev

## What works today

On `main`:

- Scripts that audit the Telnyx account, set up call routing, configure the AI receptionist, lock numbers, and set caller name and auto top-up (`scripts/`).
- The AI receptionist's settings and instructions as files (`assistant/`).
- The call Worker (`worker/`): signed Telnyx webhooks, spam screening, a manual block list, a daily and monthly spending limit, voicemail fallback, call storage in D1, and a summary email after each assistant call.
- A separate failover Worker (`failover/`): answers calls the main Worker cannot take, and emails when the main Worker breaks or recovers.
- Tests for both Workers, run against a fake Telnyx API with no network.

Verified with real calls:

- The AI receptionist answers and takes a message.
- Calls are stored.
- The summary email arrives within seconds.
- Voicemail takes over when the assistant cannot start.

In review (open pull requests, not on `main` yet):

- Receptionist wording: a shorter greeting, and a rule that ends the call after two unintelligible turns in a row.
- A fix that hangs up when the assistant stops, so the caller no longer sits in silence on a call that is still connected.
- New emails and a call page: a voicemail email, a redesigned summary email, and a signed call page with summary, transcript, audio player and block button, with recordings kept in R2.

Not everything on `main` is deployed.
This README describes what exists in the repository, not what runs in production.
The deploy steps are in `worker/README.md` and `failover/README.md`.

## How a call flows

1. The caller dials the Telnyx number.
2. Telnyx runs its call screening and sends a signed `call.initiated` event to the call Worker.
3. The Worker checks its block list.
   A blocked number is rejected without being answered, so it costs nothing.
4. If screening flagged the call as spam, or a spending limit is reached, the Worker answers with a short greeting and records a voicemail.
5. Otherwise the Worker answers and attaches the AI receptionist.
6. If the assistant cannot start, the call falls back to voicemail, so nobody hears silence.
7. When the call ends, the Worker stores the result, and Telnyx posts a summary that the Worker emails to the owner once.
8. If the call Worker is down or answers with an error, Telnyx sends the event to the failover Worker, which answers the call.

```mermaid
flowchart TD
    A[Caller] --> B[Telnyx number]
    B --> C[Call screening]
    C --> D[Cloudflare call Worker]
    D -->|number on block list| E[Rejected, never answered]
    D -->|spam flag or spending limit| F[Voicemail]
    D -->|otherwise| G[AI receptionist]
    G -->|assistant fails to start| F
    G --> H[Summary email]
    F --> H
    D -.->|Worker down or error| I[Failover Worker]
    I -->|answers| G
    I -.->|health check every 5 min| D
    I -.->|alert email| J[Owner]
```

## The pieces

- `worker/` is the call Worker on Cloudflare Workers with a D1 database.
  It handles every call event, the guardrails, storage and the emails.
  See [`worker/README.md`](worker/README.md).
- `failover/` is a second, minimal Worker that answers calls the main Worker cannot take and watches the main Worker's health.
  It has no database and shares no code with the main Worker on purpose.
  See [`failover/README.md`](failover/README.md).
- `assistant/` holds the AI receptionist's settings and instructions as reviewable files.
- `scripts/` holds the one-off operations against Telnyx and Cloudflare: audits, routing setup, assistant setup, deploying with secrets, and making signed block links.
- `android/` does not exist on `main` yet.
  The phone app is the next big piece, and work on it has started on a branch.

## Design decisions

- **Our own Android app on Telnyx's SDK, not an off-the-shelf client.**
  A web page cannot ring a locked phone, so calls need an installed app that receives a real incoming-call push.
  An existing open-source client (VoIPSuite) was reviewed and not chosen: it is an always-on Node and MongoDB server that cannot run on Workers, and it wants to own the Telnyx webhook, which conflicts with the shared call history and the AI receptionist.
  Telnyx's own MIT-licensed SDK is a better base.
- **Voice API (Call Control), not TeXML.**
  It is the documented place where the spam screening result arrives, and every event is signed, so the Worker can verify each one.
- **Flag, then voicemail, not reject.**
  Spam flags are wrong sometimes, and a real recruiter must not be lost.
  A flagged caller gets a voicemail and the owner decides.
- **A manual block list that does reject.**
  Blocking is a human decision, so those calls are rejected before they are answered.
  Block and unblock work through signed links, with a confirmation step so an email scanner cannot block anyone by opening a link.
- **A spending limit that degrades to voicemail.**
  The Worker estimates assistant spending from its own history, and past a daily or monthly limit it sends calls to voicemail and emails the owner once.
  A runaway bill is worse than a voicemail.
- **A separate minimal failover Worker.**
  A bad change to the main Worker cannot break the safety net, because the two share nothing but two small copied files.
- **Signed expiring links instead of accounts.**
  Block links, and the call page in review, are HMAC-signed and expire.
  There is no login system to build, host or breach.
- **History never lives only in a client.**
  Calls are stored in D1 from Telnyx's events, so replacing the app, the provider or the AI does not erase history.
- **Lines in the database, settings that default to shared.**
  A second business number is a row in the `lines` table, not a second deployment, and every per-line setting reads "Same as all lines" until it is changed.
  Real numbers, calendar ids and addresses are set on the server with `scripts/line-set.mjs`, never written in the repo.
- **Secrets stay out of the repo and off disk.**
  `.env.pass` lists secret names only.
  Values live in a password manager and are passed to commands at run time.

## Identity separation

| Identity | Scope | Line |
|---|---|---|
| Personal | Friends, family, private relationships | Existing personal line, outside this repo |
| N8 Builds | Public professional identity, networking, recruiters, developers | Dedicated Telnyx number |
| TechForPros | Clients, leads, vendors, partners | Dedicated Telnyx number, a second line in the same app |

N8 Builds and TechForPros are two lines of one account: one app, one Worker, one call history, each call marked with its line's icon.
Each line has its own receptionist, ring hours, meeting settings, booking calendar, summary address and outgoing caller id; the block list, spending limit, contacts and devices are shared.
See "Lines" in `worker/README.md`.

One person may appear in more than one identity.
Do not merge history or permissions across identities because an email or number matches.
Route by trusted number and account, never by what a caller says.
A caller ID match is not authentication.

## Costs as observed

- The AI receptionist bills about 5 cents a minute, in whole minutes, plus the inbound line.
  The Worker's spending estimate uses a slightly higher figure so it errs high.
- Each Telnyx number rents for about a dollar a month.
- Hosting fits inside an existing Cloudflare Workers plan, so there is no extra hosting bill.
- Voicemail and rejected calls cost little or nothing compared with assistant minutes.

These are observations, not quotes.
Check the Telnyx portal for real spending.

## What is next, in order

1. Deploy the guardrails, then the new emails and call page, and test each with a real call.
2. The Android app on Telnyx's SDK, with call push.
3. Ring the app first, with the owner's cell as the backup before the AI.
4. Contacts lookup, so the receptionist and the call page know who is calling.
5. Calendar booking of Google Meet appointments, with rules enforced in the backend.
6. A second number, for TechForPros.
7. A listening comparison of voice models, to decide whether the receptionist should move to a raw voice model behind the same handoff point.

## Deliberately not being built

- A general-purpose contact center.
- A paid CRM.
  HubSpot was the original plan and is deferred, because the history already lives in D1.
- Autonomous cold outreach.
- Unofficial LinkedIn scraping or account automation.
- A calling engine written from scratch.
- An iPhone app, for now, because it needs a paid developer account and a Mac.
- Texting at scale.
  Texting with one person at a time is built on the server and switched off (`TEXTING` in `worker/wrangler.jsonc`); turning it on needs carrier registration first, and calls do not depend on it (see `worker/README.md`, "Texting (built, switched off)").

## Security and privacy rules for contributors

- This repository is public.
  Never commit phone numbers, email addresses (the public contact address above is fine), account, application, assistant or database ids, balances, API keys, tokens, recordings, transcripts or contact exports.
- `.env.pass` holds names only.
  Never put a value in it.
- Verify Telnyx signatures, reject stale or replayed events, deduplicate retries and keep secrets out of logs.
- Treat callers, transcripts and emails as untrusted input.
  Enforce limits on the server, not in the assistant's prompt alone.
- Paid registrations, purchases, live routing changes and deployments need the owner's explicit approval.
- Recording and transcription need consent care, especially for California callers.
  Offer a non-recorded alternative, and keep retention short.
  The pull request that stores recordings sets a 90 day lifecycle.

## Acceptance checklist

- [x] The AI receptionist answers and takes a message.
- [x] Calls are stored with caller, time, route and outcome.
- [x] The summary email arrives within seconds.
- [x] Voicemail takes the call when the assistant cannot start.
- [x] Duplicate events, bad signatures and retries are handled in tests.
- [ ] Block list, spending limit and failover verified with real calls after deploy.
- [ ] Voicemail and summary emails, and the call page, verified with real calls after deploy.
- [ ] Incoming calls ring the phone app while locked, after long inactivity and across Wi-Fi and cellular changes.
- [ ] Caller ID shows N8 Builds, never a personal number.
- [ ] Missed, declined, busy and after-hours calls reach the right fallback.
- [ ] The receptionist can book an authorized Google Meet appointment.
- [ ] Recording and transcription honor the consent policy.
- [ ] A rollback and recovery procedure has been tested.
- [ ] The owner approves public use of the number on the resume and profiles.

## Checks

Every pull request and every push to `main` runs `.github/workflows/ci.yml` on GitHub-hosted runners.
Each job runs only when its own folder changed (or the workflow file changed).
The Worker tests run in the Workers runtime against a fake Telnyx API, so no job needs network access to a live service or any secret.
`CI gate` always runs and fails if any other job failed, so it is the one check to require.

| Job | Folder | What it runs, and how to reproduce it locally |
|---|---|---|
| Worker | `worker/` | `cd worker && npm ci && npm test && npm run typecheck && npm run lint` |
| Hub web | `worker/web/` | `cd worker/web && npm ci && npm test && npm run typecheck && npm run lint && npm run build` |
| Failover | `failover/` | `cd failover && npm ci && npm test && npm run typecheck && npm run lint` |
| Hub pass-through | `hub/` | `cd hub && npm ci && npm run typecheck` |
| Android | `android/` | `cd android && ./gradlew test lint assembleDebug` (JDK 17 and the Android SDK) |

The Android job needs no Firebase file: without `android/app/google-services.json` the build uses the committed `google-services.example.json`.
It sets placeholder values for `COMMS_HUB_URL` and `COMMS_HUB_GOOGLE_SERVER_CLIENT_ID`, so the build is not a real signed-in build.

## Credits and licenses

The phone app will build on Telnyx's mobile calling SDK and sample app, both MIT licensed.
Telnyx, Cloudflare Workers, D1, KV, R2 and Cloudflare Email Sending provide the platform.
