import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser', timeout: 60000, workers: 1,
  use: { baseURL: 'http://127.0.0.1:8000', browserName: 'chromium', channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true },
  webServer: [
    { command: 'node scripts/serve.mjs', url: 'http://127.0.0.1:8000', reuseExistingServer: true },
    { command: 'node scripts/serve.mjs', env: { PORT: '8001', WORS_BASE_PATH: '/wors' }, url: 'http://127.0.0.1:8001/wors/', reuseExistingServer: true },
  ],
});
