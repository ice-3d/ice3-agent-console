import {
  defineConfig,
  devices,
} from '@playwright/test';

const browserChannel = process.env.PLAYWRIGHT_CHANNEL;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Allow the full 60 s scene readiness check plus interaction on slower hosts.
  ...(process.platform === 'win32' ? { workers: 1, timeout: 90_000 } : {}),
  retries: 0,
  use: {
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'npm run dev:api',
      env: {
        ICE_AGENT_PACE: '1',
        ICE_AGENT_MODEL_BASE_URL: '',
        ICE_AGENT_MODEL_API_KEY: '',
        ICE_AGENT_MODEL_NAME: '',
      },
      url: 'http://127.0.0.1:8099/health',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run dev:web -- --host 127.0.0.1 --port 8110',
      url: 'http://127.0.0.1:8110',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run build:demo && npx http-server dist -p 8111 -c-1',
      url: 'http://127.0.0.1:8111',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(browserChannel ? { channel: browserChannel } : {}),
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
