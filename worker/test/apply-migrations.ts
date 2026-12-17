import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS);

// Migration 0024 seeds the default line with the id and name of the first deployment. The tests run against
// neutral values, so the seeded row is renamed here (worker/test/migrations.test.ts checks the migration itself).
await env.DB.prepare("UPDATE lines SET id = 'main', name = 'My line', icon = 'default', chip_bg = '#0b5e5a' WHERE is_default = 1").run();
