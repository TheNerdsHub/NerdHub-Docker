import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 12_000 },
  outputDir: process.env.E2E_OUTAGE ? '/artifacts/outage-test-results' : '/artifacts/test-results',
  reporter: [['list'], ['junit']],
  use: {
    baseURL: process.env.NERDHUB_E2E_URL ?? 'https://app.nerdhub.test:8443',
    browserName: 'chromium',
    ignoreHTTPSErrors: true,
    viewport: { width: 1200, height: 800 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
