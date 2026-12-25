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

export async function expectNoOverflowInPageAndDialogs(page: Page): Promise<void> {
  const violations = await page.evaluate(() => {
    const round01 = (n: number): number => Math.round(n * 100) / 100;
    const viewportWidth = document.documentElement.clientWidth;
    const issues: string[] = [];

    const describeEl = (el: Element): string => {
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role');
      const testId = el.getAttribute('data-testid');
      const parts = [tag];
      if (role) {
        parts.push(`[role="${role}"]`);
      }
      if (testId) {
        parts.push(`[data-testid="${testId}"]`);
      }
      return parts.join('');
    };

    const isVisible = (el: Element): boolean => {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const isInsideAllowedHorizontalScroll = (el: Element): boolean =>
      el.closest(
        '[data-allow-horizontal-scroll], .mantine-TableScrollContainer-scrollContainer',
      ) !== null;

    // 1. Document root and body.
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) {
      issues.push(
        `documentElement scrollWidth (${document.documentElement.scrollWidth}) > clientWidth (${document.documentElement.clientWidth})`,
      );
    }
    if (document.body && document.body.scrollWidth > viewportWidth) {
      issues.push(
        `body scrollWidth (${document.body.scrollWidth}) > viewportWidth (${viewportWidth})`,
      );
    }

    // 2. Visible cards / papers on the page.
    const cardSelectors = [
      '[class*="mantine-Card-root"]',
      '[class*="mantine-Paper-root"]',
      'article',
      '[data-testid*="card"]',
    ].join(', ');
    for (const card of document.querySelectorAll(cardSelectors)) {
      if (!isVisible(card) || isInsideAllowedHorizontalScroll(card)) {
        continue;
      }
      const rect = card.getBoundingClientRect();
      if (round01(rect.left) < 0 || round01(rect.right) > viewportWidth) {
        issues.push(
          `card ${describeEl(card)} exceeds viewport [${round01(rect.left)}, ${round01(rect.right)}] vs [0, ${viewportWidth}]`,
        );
      }
      if (card.scrollWidth > card.clientWidth) {
        issues.push(
          `card ${describeEl(card)} scrollWidth (${card.scrollWidth}) > clientWidth (${card.clientWidth})`,
        );
      }
    }

    // 3. Open dialogs, drawers, and their content/body containers.
    const dialogSelectors = [
      '[role="dialog"]',
      '[role="alertdialog"]',
      'dialog[open]',
      '[class*="mantine-Modal-content"]',
      '[class*="mantine-Modal-body"]',
      '[class*="mantine-Drawer-content"]',
      '[class*="mantine-Drawer-body"]',
    ].join(', ');
    const checkedDialogs = new Set<Element>();
    for (const dialog of document.querySelectorAll(dialogSelectors)) {
      if (checkedDialogs.has(dialog) || !isVisible(dialog)) {
        continue;
      }
      checkedDialogs.add(dialog);

      const dialogRect = dialog.getBoundingClientRect();
      if (round01(dialogRect.left) < 0 || round01(dialogRect.right) > viewportWidth) {
        issues.push(
          `dialog ${describeEl(dialog)} exceeds viewport [${round01(dialogRect.left)}, ${round01(dialogRect.right)}] vs [0, ${viewportWidth}]`,
        );
      }
      if (dialog.scrollWidth > dialog.clientWidth) {
        issues.push(
          `dialog ${describeEl(dialog)} scrollWidth (${dialog.scrollWidth}) > clientWidth (${dialog.clientWidth})`,
        );
      }

      for (const child of dialog.querySelectorAll('*')) {
        if (!isVisible(child) || isInsideAllowedHorizontalScroll(child)) {
          continue;
        }
        if (child.scrollWidth > child.clientWidth) {
          const style = window.getComputedStyle(child);
          if (
            style.overflowX === 'auto' ||
            style.overflowX === 'scroll' ||
            style.overflowX === 'hidden' ||
            style.overflowX === 'clip'
          ) {
            issues.push(
              `dialog descendant ${describeEl(child)} scrollWidth (${child.scrollWidth}) > clientWidth (${child.clientWidth})`,
            );
          }
        }
        const childRect = child.getBoundingClientRect();
        if (
          round01(childRect.left) < round01(dialogRect.left) ||
          round01(childRect.right) > round01(dialogRect.right)
        ) {
          issues.push(
            `dialog descendant ${describeEl(child)} exceeds container [${round01(childRect.left)}, ${round01(childRect.right)}] vs [${round01(dialogRect.left)}, ${round01(dialogRect.right)}]`,
          );
        }
      }
    }

    return issues;
  });

  expect(violations, violations.join('\n')).toEqual([]);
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

export const DEMO_TICKET_IDS = {
  A_APPROVAL_1: 1,
  A_APPROVAL_2: 2,
  B_APPROVAL: 3,
  C_APPROVAL: 4,
  REJECTED_1: 5,
  NEW_FROM_EMAIL: 6,
} as const;

export type DemoTicketKey = keyof typeof DEMO_TICKET_IDS;

export async function prepareAssignedTicket(
  page: Page,
  opts: { engineer: 'ktv.mb1' | 'ktv.mb2' },
): Promise<string> {
  await loginAs(page, 'dieuphoi.mb');
  await resetDemo(page);

  const ticketNo = await page.evaluate(async (engineerUsername: string) => {
    const meRes = await fetch('/api/v1/me', { credentials: 'include' });
    if (!meRes.ok) {
      throw new Error(`GET /me failed with ${meRes.status}`);
    }
    const me = (await meRes.json()) as { csrf_token: string };

    const candRes = await fetch('/api/v1/teams/candidates?station_id=1', {
      credentials: 'include',
    });
    if (!candRes.ok) {
      throw new Error(`GET /teams/candidates failed with ${candRes.status}`);
    }
    const candidates = (await candRes.json()) as Array<{ id: number; username: string }>;
    const engineer = candidates.find((c) => c.username === engineerUsername);
    if (!engineer) {
      throw new Error(`Engineer candidate not found: ${engineerUsername}`);
    }

    const simRes = await fetch('/api/v1/__mock/emails/simulate', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-CSRF-Token': me.csrf_token,
      },
    });
    if (!simRes.ok) {
      throw new Error(`POST /__mock/emails/simulate failed with ${simRes.status}`);
    }
    const sim = (await simRes.json()) as { ticket_id: number; ticket_no: string };

    const assignRes = await fetch(`/api/v1/tickets/${sim.ticket_id}/assign`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': me.csrf_token,
      },
      body: JSON.stringify({ engineer_id: engineer.id }),
    });
    if (!assignRes.ok) {
      throw new Error(`POST /tickets/${sim.ticket_id}/assign failed with ${assignRes.status}`);
    }

    return sim.ticket_no;
  }, opts.engineer);

  return ticketNo;
}

export async function demoTicketNo(page: Page, key: DemoTicketKey): Promise<string> {
  const id = DEMO_TICKET_IDS[key];
  return page.evaluate(async (ticketId: number) => {
    const res = await fetch(`/api/v1/tickets/${ticketId}`, { credentials: 'include' });
    if (!res.ok) {
      throw new Error(`GET /tickets/${ticketId} failed with ${res.status}`);
    }
    const detail = (await res.json()) as { ticket_no: string };
    return detail.ticket_no;
  }, id);
}

export async function expectTouchTarget(locator: Locator, minPx = 48): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }
  // Làm tròn 0,01 px: boundingBox có sai số dấu phẩy động (vd 47.99999809 khi hộp thoại vừa mở).
  const width = Math.round(box.width * 100) / 100;
  const height = Math.round(box.height * 100) / 100;
  expect(width, `width ${box.width} < ${minPx}`).toBeGreaterThanOrEqual(minPx);
  expect(height, `height ${box.height} < ${minPx}`).toBeGreaterThanOrEqual(minPx);
}

export {
  expectSafe,
  expectExactIdSet,
  collectAllApiPages,
  expectUiIdsMatchApi,
} from './helpers-core';

/** Gọi sau khi vùng đã tải xong. Chỉ đưa nhãn cố định đã biết ra khỏi trình duyệt. */
export async function expectAllTouchTargets(container: Locator, minPx = 48): Promise<void> {
  if (!Number.isFinite(minPx) || minPx <= 0) throw new Error('Sai kích thước vùng bấm');
  const { count, violations } = await container.evaluate((root, minimum) => {
    const roles = [
      'button',
      'link',
      'checkbox',
      'radio',
      'switch',
      'combobox',
      'option',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'tab',
      'slider',
      'spinbutton',
      'textbox',
      'treeitem',
    ];
    const selector = [
      'button',
      'input:not([type=hidden])',
      'select',
      'textarea',
      'summary',
      'a[href]',
      '.mantine-NavLink-root',
      '.mantine-Anchor-root',
      '.mantine-UnstyledButton-root',
      '[contenteditable=true]',
      '[onclick]',
      '[tabindex]:not([tabindex="-1"])',
      ...roles.map((role) => `[role="${role}"]`),
    ].join(',');
    const safeNames = new Set([
      'Đóng',
      'Close',
      'Xóa',
      'Clear',
      'Lọc',
      'Filter',
      'Xóa bộ lọc thực thể',
      'Clear entity filter',
      'Lưu tùy chọn',
      'Save preferences',
      'Đặt lại mặc định',
      'Reset to default',
      'Lưu',
      'Save',
      'Hủy',
      'Cancel',
    ]);
    const visible = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      );
    };
    const large = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return [rect.width, rect.height].every((size) => Math.round(size * 100) / 100 >= minimum);
    };
    const violations: string[] = [];
    let count = 0;
    for (const control of root.querySelectorAll(selector)) {
      const checkable =
        control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type);
      const labels = checkable
        ? [...(control.labels ?? [])].filter((label) => root.contains(label) && visible(label))
        : [];
      if (!visible(control) && !labels.length) continue;
      count++;
      const role = control.getAttribute('role') ?? '';
      // Hộp treeitem mở gồm cả cây con. Chỉ hàng nhãn của chính nút này nhận thao tác.
      let target: Element | undefined = control;
      if (role === 'treeitem' && control.querySelector(':scope > [role="group"]')) {
        target =
          control.querySelector(':scope > .mantine-Tree-label') ??
          [...control.children].find(
            (child) => child.getAttribute('role') !== 'group' && visible(child),
          );
      }
      if (labels.length ? labels.every(large) : target && large(target)) continue;
      const kind = roles.includes(role)
        ? role
        : checkable
          ? control.type
          : control.localName === 'a'
            ? 'link'
            : control.localName;
      const name = (
        control.getAttribute('aria-label') ??
        labels[0]?.textContent ??
        control.textContent ??
        ''
      ).trim();
      violations.push(`${kind} #${count}${safeNames.has(name) ? ' ' + name : ''}`);
    }
    return { count, violations };
  }, minPx);
  if (!count) throw new Error('Không tìm thấy điều khiển hiển thị');
  if (violations.length) {
    throw new Error(`${violations.length} vùng bấm dưới ${minPx}px — ${violations.join(', ')}`);
  }
}
