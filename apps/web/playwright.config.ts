import { defineConfig, devices } from '@playwright/test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

process.env.NO_PROXY = [process.env.NO_PROXY, 'localhost', '127.0.0.1', '::1'].filter(Boolean).join(',');
process.env.no_proxy = process.env.NO_PROXY;

const artifacts = fileURLToPath(new URL('../../data/test-artifacts/', import.meta.url));
mkdirSync(artifacts, { recursive: true });
const dataDirectory = mkdtempSync(path.join(artifacts, 'browser-'));

export default defineConfig({
  testDir: './tests', workers: 1, retries: 0, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5178', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    { command: 'node ../../tools/backend.mjs --production', url: 'http://127.0.0.1:8019/api/health', env: { API_PORT: '8019', AI_KANBAN_DATA_DIR: dataDirectory }, reuseExistingServer: false, timeout: 60000 },
    { command: 'npm run dev -- --host 127.0.0.1 --port 5178', url: 'http://127.0.0.1:5178', env: { API_PROXY_TARGET: 'http://127.0.0.1:8019' }, reuseExistingServer: false, timeout: 60000 },
  ],
});
