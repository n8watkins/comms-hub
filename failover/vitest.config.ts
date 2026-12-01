import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Silences the "missing secrets" notice; the real values below are fake test values.
for (const name of ["TELNYX_PUBLIC_KEY", "TELNYX_API_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM", "HEALTH_TOKEN"]) {
  process.env[name] ??= "test";
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // Obviously fake values for the secrets; tests set their own where it matters.
          TELNYX_API_KEY: "test-api-key",
          ASSISTANT_ID: "assistant-test-0000",
          EMAIL_TO: "owner@example.test",
          EMAIL_FROM: "calls@example.test",
          TELNYX_PUBLIC_KEY: "",
          HEALTH_TOKEN: "test-health-token",
          MAIN_URL: "https://main.example.test",
        },
      },
    }),
  ],
});
