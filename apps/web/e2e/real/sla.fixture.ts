import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { APIResponse, BrowserContext, Locator, Page as PwPage } from '@playwright/test';
import type { AuditLogDto, Page, SlaConfigDto, SlaLevelDto, UserPreferenceDto } from '@vpm/shared';
import { expectAllTouchTargets, expectInViewport, expectSafe } from '../helpers';
import { expect, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';

const ACTION_TIMEOUT = 15_000;

export const uniqueSuffix = () => randomBytes(3).toString('hex');

export const SLA_VIEWPORTS = [
  { width: 1440, height: 900, mobile: false },
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
  { width: 360, height: 740, mobile: true },
] as const;

/** Bốn mức do migration 0009 tạo sẵn. */
export const SEED_LEVEL_NAMES = [
  'Service Level A',
  'Service Level B',
  'Service Level C',
  'Service Level D',
] as const;

export async function blankPages(context: BrowserContext): Promise<void> {
  for (const page of context.pages()) {
    if (!page.isClosed()) {
      await page.goto('about:blank').catch(() => {});
    }
  }
}

/** Thay lỗi gốc bằng thông điệp cố định, không giữ cause để tránh in dữ liệu thô. */
export async function safely<T>(action: () => Promise<T>, fixedMessage: string): Promise<T> {
  try {
    return await action();
  } catch {
    throw new Error(fixedMessage);
  }
}

export async function readJsonSafely<T>(res: APIResponse, label: string): Promise<T> {
  return safely(() => res.json() as Promise<T>, `Không đọc được JSON phản hồi: ${label}`);
}

export async function expectEventually(
  check: () => Promise<boolean>,
  fixedMessage: string,
): Promise<void> {
  await expect.poll(() => check().catch(() => false), { message: fixedMessage }).toBe(true);
}

const STATE_CHECKS = {
  visible: {
    check: async (locator: Locator) =>
      (await locator.count()) >= 1 && (await locator.first().isVisible()),
    text: 'phải hiển thị',
  },
  hidden: {
    check: async (locator: Locator) =>
      (await locator.count()) === 0 || !(await locator.first().isVisible()),
    text: 'phải ẩn',
  },
  enabled: { check: (locator: Locator) => locator.isEnabled(), text: 'phải dùng được' },
  disabled: { check: (locator: Locator) => locator.isDisabled(), text: 'phải bị khóa' },
  checked: { check: (locator: Locator) => locator.isChecked(), text: 'phải được chọn' },
  unchecked: {
    check: async (locator: Locator) => !(await locator.isChecked()),
    text: 'phải bỏ chọn',
  },
} as const;

export async function expectState(
  locator: Locator,
  state: keyof typeof STATE_CHECKS,
  label: string,
): Promise<void> {
  const { check, text } = STATE_CHECKS[state];
  await expectEventually(() => check(locator), `${label} ${text}`);
}

export async function expectCount(locator: Locator, count: number, label: string): Promise<void> {
  await expectEventually(
    async () => (await locator.count()) === count,
    `${label}: sai số lượng phần tử`,
  );
}

export async function expectInputValue(
  locator: Locator,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const val = await locator.inputValue({ timeout: ACTION_TIMEOUT });
    return val === expected;
  }, `${label}: sai giá trị ô nhập`);
}

export async function expectContainsText(
  locator: Locator,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const txt = (await locator.textContent({ timeout: ACTION_TIMEOUT })) ?? '';
    return txt.includes(expected);
  }, `${label}: thiếu nội dung mong đợi`);
}

export async function expectCellText(
  cell: Locator,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const txt = (await cell.textContent({ timeout: ACTION_TIMEOUT })) ?? '';
    return txt.trim() === expected;
  }, `${label}: sai nội dung ô`);
}

export async function expectAttr(
  locator: Locator,
  attr: string,
  expected: string,
  label: string,
): Promise<void> {
  await expectEventually(async () => {
    const val = await locator.getAttribute(attr, { timeout: ACTION_TIMEOUT });
    return val === expected;
  }, `${label}: sai thuộc tính ${attr}`);
}

export async function listSlaLevelsViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
): Promise<SlaLevelDto[]> {
  const res = await apiCall(session, 'GET', '/sla/levels');
  expectSafe(res.status() === 200, 'GET /sla/levels phải trả 200');
  return readJsonSafely<SlaLevelDto[]>(res, 'GET /sla/levels');
}

export async function getSlaConfigViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  customerId: number,
): Promise<SlaConfigDto> {
  const res = await apiCall(session, 'GET', `/customers/${customerId}/sla-config`);
  expectSafe(res.status() === 200, 'GET /customers/:id/sla-config phải trả 200');
  return readJsonSafely<SlaConfigDto>(res, 'GET /customers/:id/sla-config');
}

export async function getPreferenceViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  screenCode: string,
): Promise<UserPreferenceDto> {
  const res = await apiCall(session, 'GET', `/me/preferences?screen_code=${screenCode}`);
  expectSafe(res.status() === 200, 'GET /me/preferences phải trả 200');
  return readJsonSafely<UserPreferenceDto>(res, 'GET /me/preferences');
}

export async function listAuditByEntity(
  apiCall: ApiCallFn,
  session: RealSession,
  entity: string,
): Promise<AuditLogDto[]> {
  const res = await apiCall(session, 'GET', `/audit?entity=${entity}&page=1&page_size=200`);
  expectSafe(res.status() === 200, 'GET /audit phải trả 200');
  const page = await readJsonSafely<Page<AuditLogDto>>(res, 'GET /audit');
  return page.items;
}

export function levelSnapshotComparable(level: SlaLevelDto | undefined): string {
  if (!level) return 'missing';
  const pickCommit = (c: SlaLevelDto['commitments']['without_part']) =>
    c === null
      ? null
      : {
          with_part: c.with_part,
          response_hours: c.response_hours,
          handling_hours: c.handling_hours,
          tat_hours: c.tat_hours,
          early_arrival_warn_minutes: c.early_arrival_warn_minutes,
          version: c.version,
        };
  return JSON.stringify({
    id: level.id,
    name: level.name,
    active: level.active,
    without_part: pickCommit(level.commitments.without_part),
    with_part: pickCommit(level.commitments.with_part),
  });
}

export async function openSlaPage(page: PwPage): Promise<void> {
  await page.goto('/sla');
  await page.getByTestId('sla-level-create-btn').waitFor({ state: 'visible', timeout: 20_000 });
}

export async function setLocaleViaApi(
  apiCall: ApiCallFn,
  session: RealSession,
  locale: 'vi' | 'en',
): Promise<void> {
  const res = await apiCall(session, 'PUT', '/me', {
    data: {
      full_name: session.me.full_name,
      email: session.me.email,
      phone: session.me.phone,
      locale,
    },
  });
  expectSafe(res.status() === 200, 'PUT /me đổi ngôn ngữ phải trả 200');
}

export async function expectMobileInputFont(container: Locator): Promise<void> {
  const sizes = await safely(
    () =>
      container.evaluate((el) => {
        const inputs = Array.from(el.querySelectorAll<HTMLElement>('input:not([type="checkbox"])'));
        return inputs
          .filter((node) => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          })
          .map((node) => parseFloat(getComputedStyle(node).fontSize || '0'));
      }),
    'Không đo được cỡ chữ ô nhập trên điện thoại',
  );
  expectSafe(
    sizes.every((sz) => sz >= 16),
    'Mọi ô nhập trên điện thoại phải có cỡ chữ từ 16px trở lên',
  );
}

export async function touchTargetsSafely(container: Locator): Promise<void> {
  await expectAllTouchTargets(container);
}

export async function inViewportSafely(
  page: PwPage,
  locator: Locator,
  label: string,
): Promise<void> {
  await safely(async () => {
    await locator.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
    await expectInViewport(page, locator);
  }, `Phải nằm trọn trong màn hình: ${label}`);
}

export async function setViewportAndWaitLayout(
  page: PwPage,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  const isMobile = width < 768;
  await expectEventually(async () => {
    const padding = await page
      .getByRole('main')
      .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft));
    return isMobile ? padding < 40 : padding >= 240;
  }, 'Bố cục phải theo khổ màn hình');
}

export async function maybeCaptureSlaScreenshot(page: PwPage, fileName: string): Promise<void> {
  const dir = process.env['VPM_SLA_SCREENSHOT_DIR'];
  if (!dir) {
    return;
  }
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, fileName), fullPage: false });
}
