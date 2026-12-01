# Comms Hub

> Planning repository · N8 Builds first · Proposed architecture, not implemented

## 1. Vision

Build a reliable, low-cost communications system for a professional identity that is independent of any employer, personal phone number, or individual application. The long-term goal is a personal AI assistant with a permission-controlled memory of professional relationships and the ability to coordinate calls, messages, meetings, and follow-ups.

Start with N8 Builds. Reuse the same architectural patterns for TechForPros when it becomes operational. Keep personal communication separate and optionally add a lightweight personal relationship manager later.

This repository is a design and implementation outline only. It does not contain application code, deployed infrastructure, credentials, or production configuration.

## 2. Goals and boundaries

- Make and receive calls and carrier SMS/MMS from desktop and mobile using the existing Telnyx number.
- Keep the personal cellular number private when communicating professionally.
- Provide a shared, persistent communication history across devices, including messages sent by automation.
- Ring the owner first when available; route unanswered calls to an AI receptionist. During quiet hours or manual DND, route directly to the AI.
- Let the AI take messages, create follow-up tasks, and book approved Google Meet appointments.
- Organize contacts in one Google Contacts account while maintaining independent N8 Builds and TechForPros CRM environments.
- Capture professional email, calls, SMS, meetings, and permitted LinkedIn activity in a contact timeline.
- Prefer free, open-source, or existing services; avoid paid subscriptions and continuously running containers unless justified by observed needs.
- Make the communications provider, client, CRM, and AI implementation replaceable. Keep exportable records and stable identity mappings.
- Make the system useful before attempting to commercialize it.

### Non-goals for the initial release

No new phone numbers, no provider migration, no paid CRM, no Google Workspace purchase, no custom native dialer, no dedicated 24/7 CRM hosting, no full personal CRM, no TechForPros rollout, no autonomous cold outreach, and no unofficial LinkedIn scraping or account automation. Do not turn the first release into a general-purpose contact center.

## 3. Identity and ownership model

| Identity | Scope | Communications | Contact/CRM arrangement |
|---|---|---|---|
| Personal | Friends, family, private relationships | Existing T-Mobile line; personal messaging and Signal | Personal Google Contacts label; optional private relationship manager later |
| N8 Builds | Public professional identity, networking, employment, recruiters, developers, online relationships | Dedicated professional Telnyx number | N8 Builds Google Contacts label; dedicated HubSpot Free CRM |
| TechForPros | Clients, leads, vendors, partners, business operations | Dedicated business Telnyx number | TechForPros Google Contacts label; separate HubSpot CRM when needed |

One person may belong to more than one identity. Do not merge the interaction history or permissions of separate identities simply because the same email address or phone number appears in both. Google labels are for organization, not access control. CRM account separation, scoped integration credentials, and backend authorization enforce the boundary.

Use one HubSpot user login with access to independent CRM accounts where supported. Create only N8 Builds initially; add TechForPros later. If a new account cannot be created with the existing login, use a separately registered account and invite the original login. Verify the free-tier account and API limits at implementation time.

## 4. Technology decisions

| Layer | Preferred initial solution | Status |
|---|---|---|
| Voice, SMS/MMS, phone numbers | Telnyx | Two numbers already purchased; voice and messaging profiles need configuration |
| Desktop communications | VoIPSuite web | First candidate to evaluate; not yet adopted or audited |
| Mobile texting | VoIPSuite Mobile | Evaluate synchronization, notifications, MFA and supported devices |
| Mobile calling | Existing VoIPSuite capabilities first; Linphone only as fallback | Native background calling remains an unresolved requirement |
| Native cellular calling | Telnyx Mobile Voice/VoLTE | Research only; optional if existing number, SMS and AI fallback are compatible |
| AI receptionist | Native Telnyx AI Assistant | Preferred; validate routing, tools and retention |
| CRM | HubSpot Free | N8 Builds first; independent TechForPros CRM later |
| Contact directory | Existing Google Contacts, three labels | Approved design; selective synchronization to be implemented |
| Calendar / meeting | Existing Google Calendar, free booking page and Google Meet | Use directly; no Calendly subscription |
| Email | Current Cloudflare Email Routing to personal Gmail | Keep for now; outbound custom-domain email and logging must be assessed |
| Professional mailbox | Google Workspace Starter | Deferred until real correspondence justifies it; no second seat by default |
| Integration / hosting | Existing Cloudflare Workers paid plan | Prefer event-driven Workers, Queues, D1, KV and R2 where useful |
| Personal messaging | Signal | Separate; optional selective integration with existing personal messaging workflow later |
| Future custom client | Lightweight web/PWA; native mobile only if justified | Deferred until the evaluation demonstrates a real gap |

VoIPSuite is an evaluation choice, not a permanent architectural dependency. Its Node/MongoDB deployment requirements may not fit Workers directly. Check security, maintenance, hosting cost, mobile support, and API/webhook extensibility before connecting production credentials. Avoid paying for a persistent server merely to satisfy the preference for an existing app. If it is unsuitable, use its appropriately licensed ideas as a reference and evaluate a minimal API-first web client or another provider-compatible interface.

## 5. Target architecture

- **Telnyx:** owns the numbers and provides SIP/WebRTC voice, programmable call routing, AI voice, SMS/MMS and provider event records.
- **Communications client:** desktop and mobile interfaces for human calls, texts, contact search and line selection. The interface must not be the sole owner of communication history.
- **Cloudflare integration layer:** authenticated endpoints, webhook verification, event normalization, idempotency, routing rules, authorization, message delivery tracking, retries, scheduling and synchronization. Use the existing paid plan before considering additional compute.
- **D1 / optional object storage:** canonical normalized SMS records, event references, provider-to-CRM identity mappings, synchronization checkpoints and configuration. Store attachments and permitted recordings only when needed and with retention controls. Do not duplicate entire CRM and Gmail databases without a clear reason.
- **HubSpot:** relationship history, companies, professional opportunities, notes, call and message activities, meetings and follow-up tasks. It is the human-facing relationship workspace, not the only durable copy of telecom records.
- **Google:** basic contacts, email, calendar availability and calendar events with Google Meet links. Keep personal calendar details private; expose only availability to the voice assistant.
- **AI assistant:** narrowly scoped tools backed by server-side authorization. It must not receive raw admin credentials or unrestricted access to mail, contacts and all CRM accounts.

### Key architectural principle

All manual and automated messages should pass through a single logical messaging service, or be reconciled into it via verified events. Telnyx's API is the transport; the shared message store is the cross-device record. Do not assume that a text sent through the API automatically appears in a third-party inbox. Test that behavior explicitly.

Likewise, local SIP call logs are not guaranteed to synchronize between clients. Build centralized call history from supported Telnyx call records/events, reconcile duplicate call legs, and record the outcome in the correct CRM. A dialer replacement must not erase communication history.

## 6. Final user experience

### Calls

- Select N8 Builds or TechForPros as the outgoing identity; confirm the active line before dialing. Default to a contact's appropriate identity where feasible.
- Incoming N8 Builds calls ring the available desktop/mobile endpoint(s) for a configurable period (initial proposal: 20 seconds).
- If answered, connect the human call. If unanswered, declined, unavailable, or during quiet hours/manual DND, connect the caller to the AI receptionist.
- Avoid personal carrier voicemail intercepting forwarded calls. Test busy, rejected, no-answer, app-offline and network-loss cases.
- Record a normalized call activity, caller identity if known, timestamp, duration, answer outcome and permitted summary in N8 Builds CRM.
- Preserve caller ID privacy. A callback from the professional interface must use the professional number, not the personal T-Mobile line.

### Texting

- A shared conversation list, selectable professional line, contact search, inbound notifications, SMS/MMS, delivery status and mobile/desktop synchronization.
- Manual messages, approved AI messages and scheduled texts use the same logical record and are distinguishable by origin.
- Optional automated appointment confirmations and missed-call replies only after consent, registered use-case and opt-out requirements are satisfied.
- No unsolicited mass messaging. Validate 10DLC eligibility, approval, fees, campaign scope, opt-out handling and sender identity before outbound testing.

### AI receptionist

- Clearly identify itself as an AI assistant; use a distinct voice, not an impersonation of the owner.
- Ask for the caller's name, organization, callback details and reason for calling when needed.
- Take a message, identify the relevant professional context, provide approved public portfolio information, and offer scheduling within authorized rules.
- Provide a short summary, suggested follow-up and notification to the owner.
- Do not negotiate compensation, accept offers, commit to a client project, disclose private information, or contact third parties without the necessary approval.
- If unavailable, offer a reliable fallback (message-taking, voicemail or callback workflow) rather than silently losing the call.

### Scheduling

- A branded redirect to a Google appointment booking page can be used on the portfolio, resume and email signature.
- Use Google Calendar availability and event APIs for AI-assisted scheduling. Generate Google Meet links, invite the guest at their email address, and log the meeting in the CRM.
- Enforce allowed days, hours, time zone, meeting length, minimum notice, buffers, conflict checking and double-booking protection in the backend.
- A guest need not be a Google Calendar user. Verify the actual invitation and guest-join behavior during testing.
- Never reveal calendar event titles or descriptions to callers. Canceling or rescheduling existing commitments requires explicit approval unless a later policy explicitly authorizes it.
- Do not automatically join job interviews with an AI meeting bot. Any recording or meeting participation requires appropriate notice and approval.

### Relationship history

- Each contact has a searchable chronological record of calls, texts, professional emails, meetings, notes and relevant permitted social interactions.
- Preserve direction (incoming/outgoing), channel, timestamp, identity, source reference, author (human/automation), and delivery/outcome where available.
- Distinguish confirmed last outgoing interaction from last incoming interaction and last synchronized time.
- LinkedIn notification emails are a partial inbound feed, not a complete message archive. Use official data export for historical sent and received messages and deduplicate imports; manually log missing messages when needed. No unapproved scraping or automated LinkedIn login.
- X and other public professional channels are future integrations; verify official access, policy and price first.
- Until a dedicated professional mailbox exists, use carefully filtered forwarding or logging and avoid granting the CRM unrestricted access to the personal mailbox. Gmail and Cloudflare email functionality may change; verify actual sending options before changing MX records or publishing a new address.

## 7. Implementation roadmap

| Phase | Agent responsibilities | Owner responsibilities | Completion gate |
|---|---|---|---|
| 0. Read-only audit | Review official docs; inventory existing Telnyx resources; confirm number capabilities; inspect pricing and API access; document proposed changes | Securely provision dedicated API access; complete outstanding account verification | Reviewed inventory, no production changes |
| 1. Voice and SMS foundation | Propose outbound profiles, SIP/WebRTC architecture, caller ID, separate messaging profile, spending controls; prepare 10DLC registration | Approve billable settings and registration; provide accurate registration info, complete identity/OTP verification | Valid voice configuration and messaging registration submitted/approved as applicable |
| 2. Client evaluation | Audit VoIPSuite license/security/deployment; evaluate hosted vs self-hosted options; validate voice routing, webhook ownership and cross-device history | Approve any hosting cost; install/sign in on mobile; test actual notifications | Selected client with documented limitations, no unaudited credential sharing |
| 3. Communications integration | Design and deploy approved event-driven backend; implement verified webhook handling, shared records, deduplication, API texting, delivery events and retries | Authorize scoped Cloudflare access; approve production deployment and test messages | Real calls and texts recorded correctly; manual/API messages reconcile |
| 4. AI routing | Configure native Telnyx AI; implement ring-first/no-answer/DND routing, tools, summaries and fault recovery | Approve greeting, voice, hours, consent policy and spending limits; test real calls | Human-first routing and AI fallback reliably verified |
| 5. CRM and contacts | Configure N8 Builds CRM, scoped access, contact categories, selective sync, activity logging, identity matching and duplicate handling | Create free CRM account; authorize Google/HubSpot integration; review imported contacts | Correct contact and activity records; personal/other brand data excluded |
| 6. Scheduling | Implement Google free/busy, booking policy and Meet invitations; connect AI tools and CRM records | Authorize OAuth; approve schedule rules; test guest invitation | A live test call successfully books a correct Google Meet event |
| 7. Production release | Run acceptance tests; document configuration and rollback; prepare resume/portfolio updates | Test real devices and approve public rollout; update external profiles | Public number can reliably receive calls and texts |
| 8. Improvements | LinkedIn export/notification import, AI relationship summaries, follow-up drafts, selective email logging, app improvements, cross-account search | Approve additional permissions, data imports, and any recurring costs | Add features only when useful and compliant |

Voice setup and client evaluation may proceed in parallel with carrier registration. Do not let a registration delay prevent safe voice testing. Do not publish the number before critical voice and SMS acceptance tests pass.

## 8. Agent organization

One orchestrator maintains decisions, status, dependencies, approval requests and acceptance results. Four specialist workstreams can operate in parallel against mocks or read-only configuration:

| Workstream | Scope |
|---|---|
| Telnyx infrastructure | Number inventory, voice/messaging configuration, registration preparation, call routing, AI assistants |
| Communications client | VoIPSuite due diligence, licensing/security, deployment options, desktop/mobile reliability and alternative evaluation |
| Cloudflare integration | Event ingestion, persistence, programmable messaging, scheduling, authorization, monitoring and recovery |
| CRM and Google | HubSpot accounts and activities, contact labels and synchronization, calendar and meeting integrations |

Only one agent may make production Telnyx routing changes at a time. Other agents must coordinate webhook endpoints and resource ownership before deploying. Use read-only audits, proposed changes, repeatable operations, rollback snapshots and a shared decision log.

Most technical work can be delegated (previous rough planning estimate: 80–85% of technical workload, not a measured time forecast). Human involvement is necessary for account verification, credential creation/authorization, payment or registration approvals, external account setup, real-device tests, privacy decisions, and public release. Carrier approvals and platform reviews are external dependencies, not agent tasks.

## 9. Security, privacy and operating rules

- This public repository contains planning documentation only. Keep operational configuration and private data in a separate private environment. Store no API keys, SIP passwords, OAuth tokens, phone-number inventories, recordings, transcripts or contact exports in Git. Use secret managers, scoped tokens and per-environment credentials; prefer temporary setup credentials and rotate/revoke them after use.
- Do not give production Telnyx credentials to a public third-party application before assessing its storage, encryption, authentication, isolation and revocation behavior. Never disable MFA to accommodate a client.
- Verify Telnyx webhook signatures using official verification requirements; reject invalid or replayed events, deduplicate retries, and redact sensitive logs. Limit message destinations and spending where supported.
- Explicitly approve paid registrations, purchases, live routing changes, deletions, production deployments and real test communications. No agent should silently incur charges or change a live number.
- Treat callers, SMS messages, CRM notes and emails as untrusted input. Apply server-side checks and least-privilege tools rather than relying on the assistant prompt alone.
- Separate N8 Builds, TechForPros and personal data in storage and API permissions. Route by trusted number/account IDs, not by an untrusted message's assertion of identity. A caller ID match is not authentication.
- California confidential-call recording and transcription rules require particular attention; obtain appropriate consent, provide a non-recorded alternative, and verify that recording/transcription actually follows the policy. Get legal guidance for commercial deployment where needed.
- Proposed retention defaults for evaluation: raw audio up to 30 days, transcripts up to 90 days, necessary relationship summaries longer with deletion controls. These are proposals, not legal requirements. Avoid retaining data unnecessarily; verify Telnyx settings and retention capabilities.
- Enforce registered SMS campaign purpose, consent/opt-out rules, quiet hours and reasonable frequency. Keep recurring personal recurring messaging separate from professional campaign traffic and respect Signal's platform rules and participant privacy.
- Do not copy an entire personal inbox or private Signal conversations into a business CRM. Selective access and explicit consent are preferable to blanket ingestion.

## 10. Cost strategy

| Cost item | Initial position |
|---|---|
| Cloudflare Workers | Existing $5/month plan; target no additional hosting bill |
| Telnyx numbers | Already purchased; verify actual recurring rental and taxes |
| Telnyx voice, SMS and AI | Pay as used; verify current rates and account charges before approving changes |
| 10DLC registration | One-time and recurring fees possible; verify eligibility, campaign fees and applicable use case |
| HubSpot | Free plan initially; test API and record/user limits |
| Google Contacts / Calendar / Meet | Existing free services initially |
| Google Workspace | Deferred; one seat if and when professional email volume justifies it |
| VoIPSuite | Open-source software; hosting, deployment and security costs still possible |
| Mobile Voice/eSIM | Optional; only after pricing and feature compatibility are confirmed |
| Paid alternatives | Consider only after a tested limitation justifies the cost |

Estimates discussed previously are not quotes. The first agent should prepare a real cost breakdown from current Telnyx billing and provider pricing, identify recurring vs one-time costs, and propose a monthly spending ceiling before applying any chargeable configuration.

## 11. Open decisions and verification gates

| Question | Why it matters |
|---|---|
| Can VoIPSuite be deployed securely and economically without a continuously running paid server? | Determines whether to reuse it or choose a smaller client |
| Does VoIPSuite support reliable native mobile calling or only web calling and native messaging? | Determines whether an additional mobile calling app or eSIM is necessary |
| Does VoIPSuite retain messages sent by external API calls? Can it forward or share webhook events? | Determines synchronization architecture and source of truth |
| Can desktop and mobile endpoints ring together with a controllable no-answer fallback? | Critical to not missing recruiter calls |
| Can existing Telnyx numbers be used with Mobile Voice/eSIM, and can native SMS coexist with programmable SMS? | Optional simplification; not a prerequisite |
| Which Telnyx call-routing interface supports the chosen client and AI fallback? | Avoid incompatible TeXML/Call Control commands and conflicting number assignments |
| What are the exact registration requirements for N8 Builds? | Determines legal outbound SMS use and fees |
| Which HubSpot Free authentication/scopes and activity types are available? | Determines CRM integration design |
| Can Google Contacts labels sync selectively without leaking personal information? | Protects identity separation |
| How should current email replies and professional email history be handled before Workspace? | Avoid accidentally exposing personal sender identity or personal inbox contents |
| What retention and consent controls are actually available in Telnyx and the chosen client? | Required before enabling recording or storing transcripts |
| What license applies to each reused component? | GPL permits commercialization but distributed derivative code has source obligations; verify MIT/no-license repository status before reuse |

No item above is resolved by this outline alone. The implementation agent should capture current documentation, actual API responses and real-world test results in the decision log before marking a gate complete.

## 12. Acceptance checklist

- [ ] Both existing Telnyx number identities are documented and protected from accidental changes.
- [ ] N8 Builds incoming and outgoing calls work from desktop and the chosen mobile setup.
- [ ] Caller ID displays N8 Builds, not the personal number.
- [ ] Mobile incoming calls work while locked, after extended inactivity, and during Wi-Fi/cellular transitions.
- [ ] SMS/MMS can be sent and received after required registration; delivery failures are visible.
- [ ] Manual and API-generated messages appear in a shared history and notify the owner appropriately.
- [ ] Missed, declined, busy and after-hours calls reach the correct AI or fallback path.
- [ ] The AI can take a message, notify the owner and book an authorized Google Meet appointment.
- [ ] Recording and transcription honor the configured consent policy; refusal is handled safely.
- [ ] Calls, texts and meetings associate with the correct CRM contact without exposing other identity data.
- [ ] Duplicate webhooks, retries, bad signatures and partial failures are handled safely.
- [ ] The system works without the owner's desktop running.
- [ ] A rollback and recovery procedure has been tested; cost limits and monitoring are documented.
- [ ] Owner approves public use of the professional number before updating the resume, portfolio and profiles.

## 13. Future final version

After the N8 Builds foundation is proven, the final version could offer a single communications interface with explicit identity selection, searchable contact and interaction history, desktop/mobile calls and SMS, shared notifications, AI-drafted replies, approved scheduling and follow-up automation. Add a personal relationship manager only if the existing contact directory and personal messaging application need it. Add TechForPros as an independent data and permission environment, not merely another label in N8 Builds.

A future TechForPros offering could package the proven routing, AI receptionist, CRM and automation infrastructure as a managed service. Keep the first implementation personal and modular; evaluate commercial licensing, multi-tenancy, privacy, support, billing and reliability separately before selling it. Prefer permissively licensed components when distributing proprietary modifications; GPL components remain useful where the corresponding-source obligations fit the business model.

## 14. Research and implementation references

These are starting points from the planning discussion, not a current audit or certification of compatibility. Recheck the official docs and repository licenses before implementation.

- Telnyx developer documentation: https://developers.telnyx.com/
- Telnyx dashboard: https://portal.telnyx.com/
- Telnyx agent tooling: https://github.com/team-telnyx/ai
- Telnyx sole proprietor 10DLC registration: https://support.telnyx.com/en/articles/13545282-guide-to-sole-proprietor-10dlc-brand-and-campaign-registration
- VoIPSuite web: https://github.com/0perationPrivacy/VoIP
- VoIPSuite mobile: https://github.com/0perationPrivacy/VoIPSuite-Mobile
- VoIPSuite documentation: https://github.com/0perationPrivacy/VoIP/wiki
- Telnyx contact-center reference: https://github.com/team-telnyx/telnyx-contact-center-shared
- Linphone: https://www.linphone.org/
- Cloudflare Workers: https://developers.cloudflare.com/workers/
- Cloudflare D1: https://developers.cloudflare.com/d1/
- HubSpot developer documentation: https://developers.hubspot.com/
- HubSpot account switching: https://knowledge.hubspot.com/account-management/manage-multiple-hubspot-accounts
- Google People API: https://developers.google.com/people
- Google Calendar API: https://developers.google.com/workspace/calendar/api
- LinkedIn official data export: https://www.linkedin.com/mypreferences/d/download-my-data
- Community report of Linphone and VoIPSuite use: https://discuss.grapheneos.org/d/17677-legit-kyc-voipsms-app-for-sim-less-user
- VoIPSuite Telnyx webhook troubleshooting: https://github.com/0perationPrivacy/VoIP/discussions/152

## 15. First assignment (when implementation is authorized)

Perform a read-only Telnyx account audit and a VoIPSuite due-diligence review. Confirm the two existing numbers, current voice/messaging assignments, supported operations, registration requirements and actual fees. Compare the application deployment options and determine how its routing and webhooks will coexist with an AI assistant and the central messaging service. Deliver proposed changes, security risks, cost estimates, dependencies, human approval requests and rollback steps. Do not implement application code or modify production resources until the owner authorizes the next phase.