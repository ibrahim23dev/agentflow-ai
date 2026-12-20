import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: 'http://127.0.0.1:13000', trace: 'retain-on-failure' },
  webServer: {
    command: 'pnpm --filter @agentflow/web exec next start --hostname 127.0.0.1 --port 13000',
    url: 'http://127.0.0.1:13000',
    reuseExistingServer: false,
  },
});
