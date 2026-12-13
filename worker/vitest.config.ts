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
        // Never reach the Cloudflare account from tests. The AI binding (Workers AI is remote only) would
        // otherwise open a remote connection; tests pass a fake AI instead (test/helpers.ts, FakeAi).
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // The settings that change which emails go out are pinned, so tests never follow the live values.
            CALL_EMAILS: "each",
            WEEKLY_SUMMARY: "off",
            WEEKLY_SUMMARY_DAY: "monday",
            // Obviously fake values for the secrets; tests set their own where it matters.
            TELNYX_API_KEY: "test-api-key",
            ASSISTANT_ID: "assistant-test-0000",
            EMAIL_TO: "owner@example.test",
            EMAIL_FROM: "calls@example.test",
            TELNYX_PUBLIC_KEY: "",
            LINK_SECRET: "test-link-secret-0123456789",
            HEALTH_TOKEN: "test-health-token",
            // Pinned so the suite does not change with the owner's live choice in wrangler.jsonc: the tests
            // that check an email per call assume `each`, and the daily list tests set their own value.
            CALL_EMAILS: "each",
          },
          // An empty database of its own for test/migrations.test.ts, which applies the migrations one
          // by one (DB itself has them all applied by test/apply-migrations.ts).
          d1Databases: { MIGRATION_DB: "migration-test-db" },
        },
      }),
    ],
    // The web app (web/) has its own tests and runner.
    test: { setupFiles: ["./test/apply-migrations.ts"], include: ["test/**/*.test.ts"] },
  };
});
