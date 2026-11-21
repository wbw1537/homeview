import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4174';
export default defineConfig({
  testMatch: 'surface.spec.ts',
  workers: 1,
  use: {
    baseURL, viewport: { width: 1920, height: 1080 }, hasTouch: true,
    launchOptions: process.env.HOMEVIEW_CHROMIUM ? { executablePath: process.env.HOMEVIEW_CHROMIUM } : {},
  },
  webServer: {
    command: 'npm run start', url: baseURL + '/healthz',
    env: { HOMEVIEW_PORT: '4174' },
  },
});
