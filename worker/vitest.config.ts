import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Silences the "missing secrets" notice; the real values below are fake test values.
for (const name of ["TELNYX_PUBLIC_KEY", "TELNYX_API_KEY", "ASSISTANT_ID", "EMAIL_TO", "EMAIL_FROM", "LINK_SECRET", "HEALTH_TOKEN"]) {
  process.env[name] ??= "test";
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Obviously fake values for the secrets; tests set their own where it matters.
            TELNYX_API_KEY: "test-api-key",
            ASSISTANT_ID: "assistant-test-0000",
            EMAIL_TO: "owner@example.test",
            EMAIL_FROM: "calls@example.test",
            TELNYX_PUBLIC_KEY: "",
            LINK_SECRET: "test-link-secret-0123456789",
            HEALTH_TOKEN: "test-health-token",
          },
          // An empty database of its own for test/migrations.test.ts, which applies the migrations one
          // by one (DB itself has them all applied by test/apply-migrations.ts).
          d1Databases: { MIGRATION_DB: "migration-test-db" },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
