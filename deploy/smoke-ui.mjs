// T06-10: đăng nhập bằng trình duyệt thật qua Caddy và bắt lỗi CSP. smoke.sh gọi tệp này:
//   node deploy/smoke-ui.mjs <địa chỉ web> <lệnh docker compose...>
// Không in mật khẩu, thân phản hồi, địa chỉ bị chặn hay nội dung lỗi của Playwright (có thể kèm giá trị
// ô nhập). SMOKE_FAKE_IP là địa chỉ giả gửi trong X-Forwarded-For; smoke.sh xem API có tin nó không.
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import process from 'node:process';
import { URL } from 'node:url';

const { chromium } = createRequire(new URL('../apps/web/package.json', import.meta.url))(
  '@playwright/test',
);

const [baseURL, ...compose] = process.argv.slice(2);
const fakeIp = process.env.SMOKE_FAKE_IP;
if (!baseURL || compose.length === 0 || !fakeIp) {
  console.error(
    'Usage: SMOKE_FAKE_IP=<ip> node deploy/smoke-ui.mjs <base-url> <docker compose command...>',
  );
  process.exit(2);
}

// `api`: phản hồi mà màn phải nhận được thì mới có nội dung, không chỉ có tiêu đề.
const SCREENS = [
  { path: '/nguoi-dung', heading: 'Người dùng và vai trò', api: '/api/v1/users' },
  { path: '/thiet-bi', heading: 'Thiết bị', api: '/api/v1/equipment' },
  { path: '/cau-hinh', heading: 'Cấu hình hệ thống', api: '/api/v1/settings' },
];
const TIMEOUT_MS = 15_000;

let failed = false;
let currentStep = '';

function report(ok, label) {
  failed ||= !ok;
  console.log(`T06-10 ${ok ? 'PASS' : 'FAIL'} ${label}`);
}

async function step(label, run) {
  currentStep = label;
  const result = await run();
  report(true, label);
  return result;
}

/** Nhờ GitHub Actions che giá trị này trong mọi dòng nhật ký về sau. */
function maskInCi(secret) {
  if (process.env.GITHUB_ACTIONS === 'true') {
    console.log(`::add-mask::${secret}`);
  }
}

function createAdmin(username) {
  const args = ['exec', '-T', 'api', 'node', 'apps/api/dist/cli/create-admin.js'];
  const res = spawnSync(
    compose[0],
    [...compose.slice(1), ...args, '--username', username, '--full-name', 'Smoke Admin'],
    { encoding: 'utf8', timeout: 60_000 },
  );
  const password = /^Temporary password \(shown once\): (\S+)$/m.exec(res.stdout ?? '')?.[1];
  if (res.status !== 0 || password === undefined) {
    console.log(`T06-10 INFO create-admin.js thoát mã ${res.status}`);
    throw new Error('create-admin failed');
  }
  maskInCi(password);
  return password;
}

const isCspMessage = (msg) => /content security policy/i.test(msg.text());

/** Mọi vi phạm CSP của trang, và các dòng CSP trên bảng điều khiển. */
async function watchCsp(page) {
  const seen = { violations: [], consoleCount: 0 };
  await page.exposeFunction('__smokeCsp', (directive, blocked) => {
    seen.violations.push({ directive, blocked });
  });
  await page.addInitScript({
    content: `document.addEventListener('securitypolicyviolation', (e) =>
      window.__smokeCsp(e.effectiveDirective, e.blockedURI));`,
  });
  page.on('console', (msg) => {
    if (isCspMessage(msg)) {
      seen.consoleCount += 1;
    }
  });
  return seen;
}

// Zod thử `new Function('')` rồi tự bắt lỗi khi dựng schema đầu tiên. Lần thử này không hiện trên
// bảng điều khiển và không làm hỏng màn nào. Chỉ bỏ qua đúng loại này, và luôn in ra số lần.
function isEvalProbe({ directive, blocked }) {
  return directive === 'script-src' && blocked === 'eval';
}

/** Địa chỉ bị chặn có thể kèm dữ liệu, nên chỉ in loại. */
function blockedKind(blocked) {
  if (['inline', 'eval', 'data', 'blob'].includes(blocked)) {
    return blocked;
  }
  return URL.canParse(blocked) && new URL(blocked).origin === new URL(baseURL).origin
    ? 'cùng nguồn'
    : 'nguồn ngoài';
}

/** Mã của mọi phản hồi API từ 500 trở lên. */
function watchServerErrors(page) {
  const statuses = [];
  page.on('response', (res) => {
    if (new URL(res.url()).pathname.startsWith('/api/v1/') && res.status() >= 500) {
      statuses.push(res.status());
    }
  });
  return statuses;
}

async function main() {
  const username = `smoke.${randomBytes(4).toString('hex')}`;
  const newPassword = `Smoke!${randomBytes(16).toString('hex')}`;
  maskInCi(newPassword);
  const tempPassword = await step('tạo quản trị bằng create-admin.js', () => createAdmin(username));

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      baseURL,
      locale: 'vi-VN',
      extraHTTPHeaders: { 'X-Forwarded-For': fakeIp },
    });
    page.setDefaultTimeout(TIMEOUT_MS);
    const csp = await watchCsp(page);
    const serverErrors = watchServerErrors(page);
    const heading = (name) => page.getByRole('heading', { name, exact: true }).first().waitFor();
    const field = (label) => page.getByLabel(label, { exact: true });

    await step('mở trang đăng nhập', async () => {
      await page.goto('/dang-nhap');
      await heading('Đăng nhập hệ thống');
    });
    await step('đăng nhập bằng mật khẩu tạm', async () => {
      await field('Tên đăng nhập').fill(username);
      await field('Mật khẩu').fill(tempPassword);
      await page.getByRole('button', { name: 'Đăng nhập' }).click();
      await heading('Đổi mật khẩu bắt buộc');
    });
    await step('đổi mật khẩu', async () => {
      await field('Mật khẩu hiện tại').fill(tempPassword);
      await field('Mật khẩu mới').fill(newPassword);
      await field('Xác nhận mật khẩu mới').fill(newPassword);
      await page.getByRole('button', { name: 'Cập nhật mật khẩu' }).click();
      await heading('Tài khoản');
    });
    for (const screen of SCREENS) {
      await step(`mở màn ${screen.path}`, async () => {
        await Promise.all([
          page.waitForResponse(
            (res) => new URL(res.url()).pathname === screen.api && res.status() === 200,
          ),
          page.goto(screen.path),
        ]);
        await heading(screen.heading);
        await page.waitForLoadState('networkidle');
      });
    }
    report(
      serverErrors.length === 0,
      `API không trả mã từ 500 trở lên${serverErrors.length ? `: ${serverErrors.join(', ')}` : ''}`,
    );

    const probes = csp.violations.filter(isEvalProbe).length;
    const real = csp.violations.filter((v) => !isEvalProbe(v));
    for (const { directive, blocked } of real) {
      console.log(`T06-10 INFO CSP chặn ${blockedKind(blocked)} theo ${directive}`);
    }
    console.log(`T06-10 INFO số lần CSP chặn phép thử eval của Zod: ${probes}`);
    report(csp.consoleCount === 0, 'không có lỗi CSP trên bảng điều khiển');
    report(real.length === 0, 'CSP không chặn tài nguyên nào của trang');

    // Đối chứng: không bắt được lỗi cố ý thì hai dòng trên không có nghĩa.
    currentStep = 'bắt được lỗi CSP cố ý';
    const logged = page
      .waitForEvent('console', { predicate: isCspMessage, timeout: 5_000 })
      .then(() => true)
      .catch(() => false);
    await page.evaluate(`new Promise((resolve) => {
      const done = () => resolve(null);
      document.addEventListener('securitypolicyviolation', done, { once: true });
      setTimeout(done, 5000);
      const s = document.createElement('script');
      s.textContent = 'window.__smokeInline = true';
      document.body.append(s);
    })`);
    const ran = await page.evaluate('window.__smokeInline === true');
    const caught = csp.violations.some((v) => v.blocked === 'inline');
    report((await logged) && caught && !ran, currentStep);
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (err) {
  // Chỉ tên lỗi: nội dung lỗi của Playwright chép lại phần tử, có thể kèm giá trị ô nhập.
  report(false, `${currentStep} (${err instanceof Error ? err.name : 'unknown error'})`);
}
process.exitCode = failed ? 1 : 0;
