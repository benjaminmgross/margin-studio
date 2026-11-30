import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './browser',
  fullyParallel: false,
  workers: 1,
  timeout: 35000,
  use: {
    browserName: 'chromium',
    channel: process.env.MARGIN_BROWSER_CHANNEL || 'chrome',
    viewport: { width: 1440, height: 900 },
  },
  reporter: 'list',
});
