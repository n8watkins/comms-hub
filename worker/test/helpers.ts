import { env } from "cloudflare:workers";

export interface SentEmail {
  to: string;
  from: { email: string; name: string };
  subject: string;
  text: string;
  html: string;
}

export interface TestKeys {
  publicKeyBase64: string;
  sign: (timestamp: string, body: string) => Promise<string>;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export async function makeKeys(): Promise<TestKeys> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  return {
    publicKeyBase64: toBase64(raw),
    sign: async (timestamp, body) =>
      toBase64(
        new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(`${timestamp}|${body}`))),
      ),
  };
}

export function makeEnv(keys: TestKeys, sent: SentEmail[], opts: { failSend?: () => boolean } = {}): Env {
  const EMAIL = {
    send: (message: SentEmail) => {
      if (opts.failSend?.()) return Promise.reject(new Error("email down"));
      sent.push(message);
      return Promise.resolve({ messageId: `m${sent.length}` });
    },
  };
  return {
    DB: env.DB,
    EMAIL: EMAIL as unknown as SendEmail,
    TELNYX_PUBLIC_KEY: keys.publicKeyBase64,
    WEBHOOK_TOKEN: "test-token",
    ASSISTANT_ID: "assistant-test-0000",
    EMAIL_TO: "owner@example.test",
    EMAIL_FROM: "calls@example.test",
  };
}

export function form(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}

export function formRequest(path: string, params: Record<string, string>, headers: Record<string, string> = {}): Request {
  return new Request(`https://hub.example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: form(params),
  });
}

export async function resetDb(): Promise<void> {
  await env.DB.batch([env.DB.prepare("DELETE FROM insights"), env.DB.prepare("DELETE FROM calls")]);
}

export const nowSeconds = (): string => String(Math.floor(Date.now() / 1000));
