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
            // The weekly summary is pinned off the same way (CALL_EMAILS, below): tests set their own value.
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
            // Pinned the same way: the burst tests in test/limits-open.test.ts assume 3 open calls at most.
            MAX_OPEN_ASSISTANT_CALLS: "3",
            // Pinned at today's values because tests were found to depend on them (each one changed alone in
            // wrangler.jsonc made tests fail): the cron times (backup, balance), the meeting rules and tool
            // limits (google-flow, owner-api, seams), the calendar id, the owner's first name and a label.
            BACKUP_TIME: "03:00",
            BALANCE_CHECK_TIME: "09:00",
            GOOGLE_CALENDAR_ID: "primary",
            OWNER_FIRST_NAME: "Nathan",
            LABEL_PERSONAL: "Personal",
            // The two line labels (test/lines.test.ts, contacts-save): a contact saved from a line's call gets its label.
            LABEL_N8BUILDS: "N8 Builds",
            LABEL_TECHFORPROS: "TechForPros",
            MEETING_TIME_ZONE: "America/Los_Angeles",
            CALL_WINDOW_START: "08:00",
            CALL_WINDOW_END: "12:00",
            IN_PERSON_WINDOW_START: "17:00",
            IN_PERSON_WINDOW_END: "20:00",
            MEETING_DAYS: "1,2,3,4,5",
            MEETING_MINUTES: "30",
            MEETING_BUFFER_MINUTES: "15",
            MEETING_EARLIEST_DAYS_AHEAD: "1",
            MEETING_HORIZON_DAYS: "14",
            FIND_TIMES_MAX_PER_CALL: "2",
            HOLD_MAX_PER_CALL: "1",
            HOLD_MAX_PER_NUMBER: "2",
            HOLD_MAX_PENDING: "5",
            HOLD_EXPIRY_HOURS: "24",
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
