import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4174';
const voice = process.env.HOMEVIEW_VOICE_URL || process.env.HOMEVIEW_VOICE_VIA_AGENT === '1';
export default defineConfig({
  testMatch: 'surface.spec.ts',
  workers: 1,
  use: {
    baseURL, viewport: { width: 1920, height: 1080 }, hasTouch: true,
    launchOptions: {
      executablePath: process.env.HOMEVIEW_CHROMIUM,
      args: voice ? ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] : [],
    },
  },
  webServer: {
    command: 'npm run start', url: baseURL + '/healthz',
    env: { HOMEVIEW_PORT: '4174' },
  },
});
