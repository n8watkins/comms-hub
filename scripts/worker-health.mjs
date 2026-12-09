// Checks a deployed Worker: /health, /health/deep without a token (must be 401), and with the token.
// Run with: pass-env run -- node scripts/worker-health.mjs https://<worker address>
// Prints the deep check's JSON, which holds no secrets. The token is never printed.

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
const token = process.env.HEALTH_TOKEN;
if (!base.startsWith("https://") || !token) {
  console.error("Usage: pass-env run -- node scripts/worker-health.mjs https://<worker address>");
  process.exit(1);
}

const plain = await fetch(`${base}/health`);
console.log(`/health -> ${plain.status} ${(await plain.text()).slice(0, 40)}`);

const closed = await fetch(`${base}/health/deep`);
console.log(`/health/deep without a token -> ${closed.status} (expected 401)`);

const deep = await fetch(`${base}/health/deep`, { headers: { Authorization: `Bearer ${token}` } });
const body = await deep.text();
console.log(`/health/deep with the token -> ${deep.status}`);
console.log(body.slice(0, 2000));

let ok = false;
try {
  ok = JSON.parse(body).ok === true;
} catch {}
process.exit(plain.ok && closed.status === 401 && deep.ok && ok ? 0 : 1);
