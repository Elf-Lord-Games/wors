import { defineConfig } from '@playwright/test';
// WORS_TEST_PORT moves both test servers (PORT and PORT+1), so two checkouts can test at once.
const port = Number(process.env.WORS_TEST_PORT || 8000);
process.env.WORS_TEST_PORT = String(port);
// Every test starts on a machine that has already been through first-run setup (setup.spec.js clears this to test it).
const setUp = (origin) => ({ origin, localStorage: [{ name: 'wors-setup-done', value: '1' }] });
const storageState = { cookies: [], origins: [setUp(`http://127.0.0.1:${port}`), setUp(`http://127.0.0.1:${port + 1}`)] };
export default defineConfig({
  testDir: './tests/browser', timeout: 60000, workers: 1,
  // On CI, retry a failed test once. The suite runs 40+ slow browser tests in a row on a
  // shared runner, and a single timing blip used to fail the whole PR. A test that passes
  // on its retry is reported as "flaky" in the results, so it stays visible; locally
  // there are no retries.
  retries: process.env.CI ? 1 : 0,
  use: { storageState, baseURL: `http://127.0.0.1:${port}`, browserName: 'chromium', channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true },
  webServer: [
    { command: 'node scripts/serve.mjs', env: { PORT: String(port) }, url: `http://127.0.0.1:${port}`, reuseExistingServer: true },
    { command: 'node scripts/serve.mjs', env: { PORT: String(port + 1), WORS_BASE_PATH: '/wors' }, url: `http://127.0.0.1:${port + 1}/wors/`, reuseExistingServer: true },
  ],
});
