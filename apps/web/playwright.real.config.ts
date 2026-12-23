import { defineConfig, devices, type PlaywrightTestConfig } from '@playwright/test';

// Playwright giữ lỗi gốc (có thể chứa Cookie) trong step.error trước khi fixture làm sạch.
const SAFE_REPORTERS = new Set(['list', 'line', 'dot', 'github']);

export function assertSafeReporters(
  reporter: PlaywrightTestConfig['reporter'],
  env: NodeJS.ProcessEnv,
  argv: readonly string[],
): void {
  const names = Array.isArray(reporter) ? reporter.map(([name]) => name) : [reporter];
  if (env.PLAYWRIGHT_REPORTER !== undefined) {
    names.push(...env.PLAYWRIGHT_REPORTER.split(','));
  }
  // Playwright nạp riêng một reporter bổ sung từ biến này.
  if (env.PW_TEST_REPORTER !== undefined) {
    names.push(env.PW_TEST_REPORTER);
  }
  for (const [index, arg] of argv.entries()) {
    if (arg === '--reporter') {
      names.push(...(argv[index + 1] ?? '').split(','));
    } else if (arg.startsWith('--reporter=')) {
      names.push(...arg.slice('--reporter='.length).split(','));
    }
  }
  if (!names.length || names.some((name) => !name || !SAFE_REPORTERS.has(name))) {
    throw new Error('Reporter không được phép dùng cho E2E thật');
  }
}

// BM-03: không cho Playwright chụp cây ARIA của trang vào error-context.md khi ca hỏng.
// Lúc đóng context, bước chụp có thể chạy trước khi trang kịp về about:blank,
// nên hộp mật khẩu tạm còn mở sẽ bị ghi lại. Tiến trình worker cũng nhận biến này.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

const config = defineConfig({
  testDir: './e2e/real',
  testMatch: /\/e2e\/real\/[^/]+\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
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

assertSafeReporters(config.reporter, process.env, process.argv);
export default config;
