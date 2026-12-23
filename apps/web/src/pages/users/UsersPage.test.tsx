import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { Permission, RoleDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createTestQueryClient } from '../../../test/helpers/query';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { buildManagementNavItems } from '../../layout/nav-items';
import { clearScopedWriteState } from '../../queries/scoped-write';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';
import { vpmTheme } from '../../theme/theme';
import { UsersPage } from './UsersPage';

const ROLES: RoleDto[] = [
  {
    id: 1,
    code: 'COORD',
    name_vi: 'Điều phối mẫu',
    name_en: 'Sample coordinator',
    permissions: ['team.view', 'team.manage'],
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T03:05:00Z',
  },
  {
    id: 2,
    code: 'ENG',
    name_vi: 'Kỹ thuật mẫu',
    name_en: 'Sample engineer',
    permissions: [],
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
  },
];

const VARIANTS: readonly { permissions: Permission[]; tabs: string[]; forbidden: string[] }[] = [
  { permissions: ['user.manage'], tabs: ['Người dùng'], forbidden: ['/roles'] },
  { permissions: ['role.manage'], tabs: ['Vai trò'], forbidden: ['/users'] },
  { permissions: ['user.manage', 'role.manage'], tabs: ['Người dùng', 'Vai trò'], forbidden: [] },
  { permissions: ['audit.view'], tabs: [], forbidden: ['/users', '/roles'] },
];

function mockApi() {
  return vi.spyOn(http, 'request').mockImplementation((_method, path) => {
    if (path === '/roles') {
      return Promise.resolve(ROLES);
    }
    if (path === '/users') {
      return Promise.resolve({ items: [], total: 0, page: 1, page_size: 50 });
    }
    if (path === '/me/preferences') {
      return Promise.resolve({ screen_code: 'AD-01', columns_json: null, filters_json: null });
    }
    return Promise.resolve([]);
  });
}

function renderPage(permissions: Permission[]) {
  const session = createFakeSession({ me: makeMe({ roles: ['QL_MAU'], permissions }) });
  const queryClient = createTestQueryClient();
  const Wrapper = session.createWrapper(queryClient);
  const view = render(
    <MemoryRouter initialEntries={['/nguoi-dung']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <UsersPage />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return { ...view, queryClient };
}

describe('AD-01 UsersPage', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    clearScopedWriteState();
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    await i18n.changeLanguage('vi');
  });

  it('08-1.1: route và menu thật nhận một trong hai quyền, chặn người không có quyền nào', () => {
    for (const { permissions, tabs } of VARIANTS) {
      const me = makeMe({ roles: ['QL_MAU'], permissions });
      const allowed = tabs.length > 0;
      expect(canEnter('/nguoi-dung', me, managementRoutes)).toBe(allowed);
      const item = buildManagementNavItems(managementRoutes).find(
        (candidate) => candidate.path === '/nguoi-dung',
      );
      expectSafe(item !== undefined, 'Menu phải có mục Người dùng');
      expectSafe(
        item !== undefined && hasRouteAccess(me, item.access) === allowed,
        'Quyền thấy mục menu phải khớp quyền vào trang',
      );
    }
    expect(managementRoutes.find((route) => route.path === '/nguoi-dung')?.nav?.order).toBe(40);
  });

  it('08-1.2: trang chỉ dựng thẻ được phép, mở thẻ đầu tiên và không gọi nguồn của thẻ bị cấm', async () => {
    for (const { permissions, tabs, forbidden } of VARIANTS) {
      const requestSpy = mockApi();
      const view = renderPage(permissions);
      const shown = screen.queryAllByRole('tab');
      expectExactIdSet(
        shown.map((tab) => tab.textContent ?? ''),
        tabs,
        'Tập thẻ đang hiện',
        { ordered: true },
      );
      if (tabs.length > 0) {
        expect(shown[0]?.getAttribute('aria-selected')).toBe('true');
        await waitFor(() => expect(requestSpy).toHaveBeenCalled());
      }
      expectSafe(
        requestSpy.mock.calls.every((call) => !forbidden.includes(call[1])),
        'Không được gọi nguồn của thẻ bị cấm',
      );
      view.unmount();
      requestSpy.mockRestore();
    }
  });

  it('08-1.3: thẻ Vai trò chỉ đọc, tên theo ngôn ngữ, có mã, số quyền và giờ cập nhật', async () => {
    mockApi();
    renderPage(['user.manage', 'role.manage']);
    fireEvent.click(screen.getByRole('tab', { name: 'Vai trò' }));
    const row = await screen.findByTestId('role-row-1');
    for (const text of ['Điều phối mẫu', 'COORD', '2 quyền', '20/12/2026 10:05']) {
      expectSafe(row.textContent?.includes(text) === true, 'Dòng vai trò phải đủ thông tin');
    }
    expectSafe(row.querySelector('button')?.textContent === 'Sửa', 'Dòng vai trò phải có nút Sửa');
    await i18n.changeLanguage('en');
    await waitForSafe(
      () => screen.getByTestId('role-row-1').textContent?.includes('Sample coordinator') === true,
      'Tên vai trò phải theo ngôn ngữ',
    );
  });

  it('08-S6.4: thẻ Vai trò bị từ chối sau khi có dữ liệu thì xóa cache và bảng, thử lại được', async () => {
    let denied = false;
    vi.spyOn(http, 'request').mockImplementation((_method, path) =>
      path === '/roles' && denied
        ? Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'x'))
        : Promise.resolve(path === '/roles' ? ROLES : []),
    );
    const { queryClient } = renderPage(['role.manage']);
    await screen.findByTestId('role-row-1');
    denied = true;
    await act(() => queryClient.refetchQueries({ queryKey: ['roles'] }));
    await waitForSafe(
      () => screen.queryByTestId('role-row-1') === null,
      'Bảng vai trò phải biến mất',
    );
    expectSafe(
      queryClient.getQueryCache().findAll({ queryKey: ['roles'] })[0]?.state.data === undefined,
      'Cache vai trò phải rỗng',
    );
    denied = false;
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await screen.findByTestId('role-row-1');
  });
});
