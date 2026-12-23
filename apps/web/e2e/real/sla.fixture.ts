import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { APIResponse, BrowserContext, Locator, Page as PwPage } from '@playwright/test';
import type { AuditLogDto, Page, SlaConfigDto, SlaLevelDto, UserPreferenceDto } from '@vpm/shared';
import { expectAllTouchTargets, expectInViewport, expectSafe } from '../helpers';
import { expect, type RealSession } from './fixture';
import type { ApiCallFn } from './teams.fixture';

export const uniqueSuffix = () => randomBytes(3).toString('hex');

export const SLA_VIEWPORTS = [
  { width: 1440, height: 900, mobile: false },
  { width: 1280, height: 800, mobile: false },
  { width: 390, height: 844, mobile: true },
  { width: 360, height: 740, mobile: true },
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

export async function readErrorCode(res: APIResponse): Promise<string | undefined> {
  const body = await readJsonSafely<{ code?: unknown }>(res, 'lỗi API').catch(() => ({}));
  return typeof (body as { code?: unknown }).code === 'string'
    ? (body as { code: string }).code
    : undefined;
}

export async function setViewportAndWaitLayout(
  page: PwPage,
  width: number,
  height: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  const isMobile = width < 768;
  await expect
    .poll(
      () =>
        page
          .getByRole('main')
          .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft)),
      { timeout: 5_000 },
    )
    .toBeLessThan(isMobile ? 40 : 10_000);
  if (!isMobile) {
    await expect
      .poll(
        () =>
          page
            .getByRole('main')
            .evaluate((el) => Number.parseFloat(window.getComputedStyle(el).paddingLeft)),
        { timeout: 5_000 },
      )
      .toBeGreaterThanOrEqual(240);
  }
}

export async function maybeCaptureSlaScreenshot(page: PwPage, fileName: string): Promise<void> {
  const dir = process.env['VPM_SLA_SCREENSHOT_DIR'];
  if (!dir) {
    return;
  }
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, fileName), fullPage: false });
}
