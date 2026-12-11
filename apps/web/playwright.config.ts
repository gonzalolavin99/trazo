/**
 * End-to-end tests (TZ-26, PLAN §11): the real web app and sync server, with
 * several browser contexts standing for several people.
 *
 * `npm run test:e2e` starts both on their own ports (8788 and 5174) against
 * DATABASE_URL (default: the local development database) and runs the specs
 * in apps/web/e2e/.
 */
import { defineConfig, devices } from '@playwright/test';

const CI = !!process.env.CI;
const API_PORT = 8788;
const WEB_PORT = 5174;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://trazo:trazo@localhost:5432/trazo';

export default defineConfig({
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  ...(CI ? { workers: 2 } : {}),
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: WEB_URL,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', testDir: './e2e', use: { ...devices['Desktop Chrome'] } },
    // Benchmarks (TZ-27) run on their own: `npm run bench:render`.
    { name: 'bench', testDir: './bench', use: { ...devices['Desktop Chrome'] } },
    // The README demo (TZ-28): `npm run demo -w @trazo/web`.
    { name: 'demo', testDir: './demo', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: [
    {
      command: 'npm exec -w @trazo/server -- tsx src/main.ts',
      url: `http://127.0.0.1:${API_PORT}/readyz`,
      reuseExistingServer: !CI,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL,
        HOST: '127.0.0.1',
        PORT: String(API_PORT),
        ALLOWED_ORIGINS: `${WEB_URL},http://127.0.0.1:${WEB_PORT}`,
        PUBLIC_WEB_URL: WEB_URL,
        MIGRATE_ON_BOOT: 'true',
        LOG_LEVEL: 'warn',
        // Every spec creates boards from the same address.
        BOARD_CREATES_PER_HOUR: '100000',
      },
    },
    {
      // The production bundle, served by `vite preview` (same proxy as `vite dev`).
      command: `npx vite build --logLevel warn && npx vite preview --port ${WEB_PORT} --strictPort`,
      url: WEB_URL,
      reuseExistingServer: !CI,
      timeout: 120_000,
      env: { TRAZO_SERVER_URL: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
