import { defineConfig, devices } from '@playwright/test';

const previewPort = Number(process.env.REVIX_TEST_PORT || 4179);
const baseURL = `http://127.0.0.1:${previewPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  globalTimeout: 720_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  globalSetup: './tests/e2e/preview-setup.mjs',
  reporter: [['list']],
  use: {
    baseURL,
    acceptDownloads: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
});
