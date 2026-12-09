# Hub address

A Worker named `hub` that gives the Hub web app an address of its own on the account's free `workers.dev` subdomain.
It passes every request to the call Worker (`comms-hub-calls`) over a service binding and holds no data and no secrets.

Cloudflare Access is switched on for this address, so only the owner's account reaches it.
The call Worker still checks the Access token on every `/api` request (`worker/src/access.ts`), so this Worker adds an address, not trust.
The call Worker's own address stays without Access: Telnyx's webhooks, the signed links in the emails and the Android app use it.

## Set up

1. Deploy: `cd hub && npm ci && npx wrangler deploy`.
2. In the Cloudflare dashboard open Workers and Pages, the Worker `hub`, Settings, Domains and Routes, and press "Enable Cloudflare Access" beside `workers.dev`.
3. Press "Manage Cloudflare Access" and make sure the policy allows only the owner's email address.
4. Copy the application's audience (AUD) tag and the team domain, and store them with the owner's email as the call Worker's `ACCESS_AUD`, `ACCESS_TEAM_DOMAIN` and `OWNER_EMAIL` (see `worker/README.md`, "Setting up Cloudflare Access").
5. Set `HUB_URL` in `worker/wrangler.jsonc` to this address and deploy the call Worker, so the emails link into the Hub.

Until step 4 is done the Hub shows its signed-out screen and its API answers 401.

## Undo

`npx wrangler delete --name hub` removes the address; the call Worker is not affected.
