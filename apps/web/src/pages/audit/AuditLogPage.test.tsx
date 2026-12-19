import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AuditLogDto, MeDto, Page, UserPreferenceDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { server } from '../../mock/node';
import { queryClient } from '../../queries/query-client';
import { buildAppRoutes } from '../../router';
import { vpmTheme } from '../../theme/theme';
import { AUDIT_ENTITY_OPTIONS, getAllowedAuditEntities } from './audit-entities';
import { getDefaultAuditDateInputs } from './AuditLogPage';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  server.resetHandlers();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  http.setCsrfToken(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

afterAll(() => {
  server.close();
});

function mockDesktop(isDesktop = true) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: isDesktop,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));
}

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 50,
    username: 'coord.audit',
    full_name: 'Điều phối kiểm thử',
    email: 'coord@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['COORD'],
    permissions: ['audit.view'],
    stations: { all: false, ids: [1] },
    team_id: null,
    csrf_token: 'csrf-ad05-1',
    ...overrides,
  };
}

function renderAuditApp(initialEntry = '/nhat-ky') {
  const router = createMemoryRouter(buildAppRoutes(), { initialEntries: [initialEntry] });
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>,
  );
}

describe('AD-05 helpers', () => {
  it('defines all 19 audit entities in exact order and filters auth by audit.view_auth', () => {
    expect(AUDIT_ENTITY_OPTIONS).toEqual([
      'auth',
      'branch',
      'catalog',
      'contact',
      'customer',
      'customer_config',
      'equipment',
      'equipment_contact',
      'equipment_module',
      'role',
      'sla_commitment',
      'sla_config',
      'sla_level',
      'station',
      'system_setting',
      'team',
      'user',
      'user_preference',
      'work_calendar',
    ]);
    expect(getAllowedAuditEntities(true)).toContain('auth');
    expect(getAllowedAuditEntities(false)).not.toContain('auth');
    expect(getAllowedAuditEntities(false)).toHaveLength(18);
  });

  it('computes 30-day inclusive default range in +07:00 across UTC midnight', () => {
    // 2026-12-18T17:15:00Z is 2026-12-19 00:15:00 +07:00
    const range = getDefaultAuditDateInputs(new Date('2026-12-18T17:15:00.000Z'));
    expect(range).toEqual({
      from: '2026-11-20',
      to: '2026-12-19',
    });
  });
});

describe('AuditLogPage (AD-05)', () => {
  it('loads default 30-day range, never calls /users under COORD, preserves order/total, and switches vi <-> en', async () => {
    mockDesktop(true);
    const auditCalls: URL[] = [];
    let usersCalled = false;

    const pageData: Page<AuditLogDto> = {
      total: 2,
      items: [
        {
          id: 502,
          entity: 'user',
          entity_id: '12',
          field: 'username',
          old_value: '***',
          new_value: 'plain.user',
          user_id: 3,
          at: '2026-12-19T09:00:00+07:00',
          source: 'WEB',
        },
        {
          id: 501,
          entity: 'equipment',
          entity_id: '88',
          field: 'status',
          old_value: null,
          new_value: 'ACTIVE',
          user_id: null,
          at: '2026-12-19T09:00:00+07:00',
          source: 'SYSTEM',
        },
      ],
    };

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/users', () => {
        usersCalled = true;
        return HttpResponse.json({ total: 0, items: [] });
      }),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: null,
          filters_json: null,
        } satisfies UserPreferenceDto),
      ),
      mswHttp.get('*/api/v1/audit', ({ request }) => {
        auditCalls.push(new URL(request.url));
        return HttpResponse.json(pageData);
      }),
    );

    renderAuditApp('/nhat-ky');

    expect(await screen.findByRole('heading', { level: 1, name: 'Nhật ký thao tác' })).toBeTruthy();
    await waitFor(() => {
      expect(auditCalls.length).toBeGreaterThanOrEqual(1);
    });

    const firstCall = auditCalls[0]!;
    expect(firstCall.searchParams.get('page')).toBe('1');
    expect(firstCall.searchParams.get('page_size')).toBe('50');
    expect(firstCall.searchParams.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(firstCall.searchParams.get('to')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(usersCalled).toBe(false);

    // Same timestamp preserves server order (502 before 501) and masked *** vs null —
    const rows = await screen.findAllByTestId('audit-log-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('***');
    expect(rows[0]!.textContent).toContain('#3');
    expect(rows[1]!.textContent).toContain('—');

    // Switch to English: heading, labels, column headers, sources update cleanly
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Audit log' })).toBeTruthy();
    expect(screen.getByLabelText('From date')).toBeTruthy();
    expect(screen.getByLabelText('To date')).toBeTruthy();
  });

  it('validates inverted range and >366 days client-side without sending GET, supports single boundary and 366 days, and shows 422 AUDIT_RANGE_INVALID under to', async () => {
    mockDesktop(true);
    const auditCalls: URL[] = [];
    let force422 = false;

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: null,
          filters_json: null,
        } satisfies UserPreferenceDto),
      ),
      mswHttp.get('*/api/v1/audit', ({ request }) => {
        auditCalls.push(new URL(request.url));
        if (force422) {
          return HttpResponse.json(
            {
              code: 'AUDIT_RANGE_INVALID',
              message: 'Date range invalid',
              details: { field: 'to' },
            },
            { status: 422 },
          );
        }
        return HttpResponse.json({ total: 0, items: [] } satisfies Page<AuditLogDto>);
      }),
    );

    renderAuditApp('/nhat-ky');
    await waitFor(() => {
      expect(auditCalls.length).toBe(1);
    });

    const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
    const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

    // 1. Inverted range: from > to -> client-side AUDIT_RANGE_INVALID under `to`, NO GET issued
    fireEvent.change(fromInput, { target: { value: '2026-12-19' } });
    fireEvent.change(toInput, { target: { value: '2026-12-01' } });
    expect(await screen.findByText('Khoảng thời gian tra cứu nhật ký không hợp lệ.')).toBeTruthy();
    expect(auditCalls.length).toBe(1);

    // 2. 367 calendar days -> client-side AUDIT_RANGE_INVALID under `to`, NO GET issued
    fireEvent.change(fromInput, { target: { value: '2025-12-18' } });
    fireEvent.change(toInput, { target: { value: '2026-12-19' } });
    expect(screen.getByText('Khoảng thời gian tra cứu nhật ký không hợp lệ.')).toBeTruthy();
    expect(auditCalls.length).toBe(1);

    // 3. Exactly 366 calendar days -> valid, GET issued
    fireEvent.change(fromInput, { target: { value: '2025-12-19' } });
    await waitFor(() => {
      expect(auditCalls.length).toBe(2);
    });
    expect(auditCalls[1]!.searchParams.get('from')).toBe('2025-12-19');
    expect(auditCalls[1]!.searchParams.get('to')).toBe('2026-12-19');

    // 4. Clearing `to` sends single boundary (`from` only, no `to`)
    fireEvent.change(toInput, { target: { value: '' } });
    await waitFor(() => {
      expect(auditCalls.length).toBe(3);
    });
    expect(auditCalls[2]!.searchParams.get('from')).toBe('2025-12-19');
    expect(auditCalls[2]!.searchParams.has('to')).toBe(false);

    // 5. Server 422 AUDIT_RANGE_INVALID placed under `to`
    force422 = true;
    fireEvent.change(toInput, { target: { value: '2026-01-10' } });
    await waitFor(() => {
      expect(toInput.getAttribute('aria-invalid')).toBe('true');
      const errorId = toInput.getAttribute('aria-describedby');
      expect(errorId).toBeTruthy();
      expect(document.getElementById(errorId!)?.textContent).toBe(
        'Khoảng thời gian tra cứu nhật ký không hợp lệ.',
      );
    });
  });

  it('drops saved entity="auth" when lacking audit.view_auth, and blocks route for user without audit.view', async () => {
    mockDesktop(true);
    const auditCalls: URL[] = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ permissions: ['audit.view'] }))),
      mswHttp.get('*/api/v1/me/preferences', () =>
        HttpResponse.json({
          screen_code: 'AD-05',
          columns_json: null,
          filters_json: { entity: 'auth' },
        } satisfies UserPreferenceDto),
      ),
      mswHttp.get('*/api/v1/audit', ({ request }) => {
        auditCalls.push(new URL(request.url));
        return HttpResponse.json({ total: 0, items: [] });
      }),
    );

    const view = renderAuditApp('/nhat-ky');
    await waitFor(() => {
      expect(auditCalls.length).toBe(1);
    });
    expect(auditCalls[0]!.searchParams.has('entity')).toBe(false);
    view.unmount();

    // User without audit.view -> NoAccessPage, zero GET /audit
    queryClient.clear();
    auditCalls.length = 0;
    server.use(
      mswHttp.get('*/api/v1/me', () =>
        HttpResponse.json(makeMe({ roles: ['ENG'], permissions: [] })),
      ),
    );
    renderAuditApp('/nhat-ky');
    expect(await screen.findByRole('heading', { level: 1, name: 'Không có quyền' })).toBeTruthy();
    expect(auditCalls.length).toBe(0);
  });

  it('prioritizes current user filter over saved preference arriving late and resets page to 1 when filter changes', async () => {
    mockDesktop(true);
    const prefGate = Promise.withResolvers<Response>();
    const auditCalls: URL[] = [];

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => prefGate.promise),
      mswHttp.get('*/api/v1/audit', ({ request }) => {
        auditCalls.push(new URL(request.url));
        return HttpResponse.json({
          total: 120,
          items: [
            {
              id: 1,
              entity: 'customer',
              entity_id: '5',
              field: 'name',
              old_value: 'A',
              new_value: 'B',
              user_id: 1,
              at: '2026-12-19T08:00:00+07:00',
              source: 'WEB',
            },
          ],
        } satisfies Page<AuditLogDto>);
      }),
    );

    renderAuditApp('/nhat-ky');
    await screen.findByRole('heading', { level: 1, name: 'Nhật ký thao tác' });

    // User sets entity_id filter BEFORE GET /me/preferences resolves
    const entityIdInput = screen.getByLabelText<HTMLInputElement>('Mã đối tượng');
    fireEvent.change(entityIdInput, { target: { value: ' 42 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));

    await waitFor(() => {
      expect(auditCalls.length).toBe(1);
    });
    expect(auditCalls[0]!.searchParams.get('entity_id')).toBe('42');

    // Now late preference arrives with entity: 'station' -> must NOT overwrite user's active filter!
    prefGate.resolve(
      HttpResponse.json({
        screen_code: 'AD-05',
        columns_json: null,
        filters_json: { entity: 'station' },
      } satisfies UserPreferenceDto),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(auditCalls.every((u) => !u.searchParams.has('entity'))).toBe(true);

    // Go to page 2, then change filter -> resets back to page 1
    fireEvent.click(await screen.findByRole('button', { name: 'Trang 2' }));
    await waitFor(() => {
      expect(auditCalls.at(-1)?.searchParams.get('page')).toBe('2');
    });

    fireEvent.change(entityIdInput, { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    await waitFor(() => {
      expect(auditCalls.at(-1)?.searchParams.get('page')).toBe('1');
      expect(auditCalls.at(-1)?.searchParams.get('entity_id')).toBe('99');
    });
  });
});
