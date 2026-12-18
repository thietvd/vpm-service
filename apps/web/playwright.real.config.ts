import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/real',
  testMatch: /\/e2e\/real\/[^/]+\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  // Chỉ dùng reporter 'list'; không bật 'html', 'json' hay 'blob' cho bộ thật
  // để tránh lưu tệp báo cáo hoặc call log bước chứa Cookie/CSRF/mật khẩu.
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4174',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
