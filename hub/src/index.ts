// The Hub's own address. This Worker holds no data and no secrets: it passes every request, unchanged, to
// the call Worker over a service binding. Cloudflare Access sits in front of this address and adds the
// signed-in owner's token (Cf-Access-Jwt-Assertion), which the call Worker verifies before answering.
// The call Worker's own address stays without Access, for Telnyx's webhooks, the signed email links and
// the Android app.

interface Env {
  CALLS: { fetch(request: Request): Promise<Response> };
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.CALLS.fetch(request);
  },
};
