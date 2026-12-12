import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config({ path: path.resolve(import.meta.dirname, '.env.test') });

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './test-results',
  timeout: 30_000,
  retries: process.env['CI'] ? 2 : 0,
  // Always run with a single worker: all specs share one seeded SQLite database and one
  // auth session, so running them concurrently across multiple workers causes race
  // conditions (e.g. a test that renames a shared seeded page racing with tests reading it).
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: process.env['PLAYWRIGHT_BASE_URL'] ?? 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /global\.setup\.ts/,
      // The setup test does more than a typical spec: it seeds the database, signs in via a
      // real HTTP round-trip, and then warms up Turbopack's on-demand compilation for two
      // sidebar/page routes (see the comment in global.setup.ts). That cold compile alone can
      // take longer than the default 30s spec timeout on slower/CI runners, so give this
      // project a larger budget rather than racing the warmup against the default timeout.
      timeout: 120_000,
    },
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'tests/e2e/.auth/user.json',
      },
      dependencies: ['setup'],
    },
  ],
  webServer: {
    // Runs the same full-stack development harness used locally (`pnpm dev`, see root
    // `scripts/dev.mjs`): builds `@thoth/database`/`@thoth/storage`/`@thoth/job-protocol`, runs
    // the standalone migration CLI once (THOTH-058), starts `@thoth/jobs` against a harness-
    // owned, isolated `JOB_SOCKET_PATH`, waits for a validated ping, then starts `next dev`.
    // This is the same dual-process (web + jobs) topology as production, so `/api/health` and
    // any future job-backed flow behave the same under Playwright as they do in Docker.
    // The test database is deliberately a fixed path so the jobs process, web process, and
    // Playwright setup project share it. Clear its SQLite sidecars before booting those
    // processes: the seed script is an upsert and otherwise pages created by a prior run remain
    // behind, making supposedly isolated E2E cases depend on earlier invocations.
    command: 'cd ../.. && rm -f /tmp/thoth-e2e.db /tmp/thoth-e2e.db-shm /tmp/thoth-e2e.db-wal && pnpm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env['CI'],
    timeout: 120_000,
    env: { NODE_ENV: 'test', PAGES_MCP_ENABLED: 'true' },
  },
});
