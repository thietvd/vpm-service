import { expect, type Locator, type Page } from '@playwright/test';

interface AccountExpectation {
  fullName: string;
  landing: string;
}

const ACCOUNT_EXPECTATIONS: Record<string, AccountExpectation> = {
  admin: { fullName: 'Quản trị viên', landing: '/' },
  'dieuphoi.mb': { fullName: 'Điều phối viên Miền Bắc', landing: '/' },
  'ktv.mb1': { fullName: 'KTV Miền Bắc 1', landing: '/viec-cua-toi' },
  'ktv.mb2': { fullName: 'KTV Miền Bắc 2', landing: '/viec-cua-toi' },
  'nganhang.a': { fullName: 'Người ký Ngân hàng A', landing: '/ky-xac-nhan' },
};

export async function loginAs(page: Page, username: string): Promise<void> {
  const expected = ACCOUNT_EXPECTATIONS[username];
  if (!expected) {
    throw new Error(`Unknown demo account: ${username}`);
  }

  await page.goto('/dang-nhap');
  const accountBtn = page.locator(`[data-demo-account="${username}"]`);
  await expect(accountBtn).toBeVisible();
  await accountBtn.click();

  await expect(page).toHaveURL((url) => url.pathname === expected.landing);
  await expect(page.locator('[data-testid="header-user-name"]')).toContainText(expected.fullName);
}

export async function switchRole(page: Page, username: string): Promise<void> {
  const expected = ACCOUNT_EXPECTATIONS[username];
  if (!expected) {
    throw new Error(`Unknown demo account: ${username}`);
  }

  const trigger = page.locator('[data-testid="role-switcher-trigger"]');
  await expect(trigger).toBeVisible();
  await trigger.click();

  const option = page.locator(`[data-demo-switch="${username}"]`);
  await expect(option).toBeVisible();
  await option.click();

  await expect(page).toHaveURL((url) => url.pathname === expected.landing);
  await expect(page.locator('[data-testid="header-user-name"]')).toContainText(expected.fullName);
}

export async function resetDemo(page: Page): Promise<void> {
  const status = await page.evaluate(async () => {
    const meRes = await fetch('/api/v1/me', { credentials: 'include' });
    if (!meRes.ok) {
      throw new Error(`GET /me failed with ${meRes.status}`);
    }
    const me = (await meRes.json()) as { csrf_token: string };
    const resetRes = await fetch('/api/v1/__mock/reset', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-CSRF-Token': me.csrf_token,
      },
    });
    return resetRes.status;
  });

  expect(status).toBe(200);
  await page.reload();
  await expect(page.locator('[data-testid="app-header"]')).toBeVisible();
}

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const dims = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);
}

export async function expectInViewport(page: Page, locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();

  if (!box || !viewport) {
    return;
  }

  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);

  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;

  const isTopmost = await locator.evaluate(
    (el, pt) => {
      const hit = document.elementFromPoint(pt.x, pt.y);
      return hit !== null && (el === hit || el.contains(hit));
    },
    { x: centerX, y: centerY },
  );
  expect(isTopmost).toBe(true);
}

export async function expectTouchTarget(locator: Locator, minPx = 48): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }
  expect(box.width, `width ${box.width} < ${minPx}`).toBeGreaterThanOrEqual(minPx);
  expect(box.height, `height ${box.height} < ${minPx}`).toBeGreaterThanOrEqual(minPx);
}
