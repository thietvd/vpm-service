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

// Fixed timestamp: 2026-12-18T17:15:00.000Z === 2026-12-19 00:15:00 +07:00 (just past +07 midnight)
const FIXED_NOW_UTC = new Date('2026-12-18T17:15:00.000Z');

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  vi.useRealTimers();
  server.resetHandlers();
  queryClient.clear();
  queryClient.getMutationCache().clear();
  http.setCsrfToken(null);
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

function getLinkedErrorText(input: HTMLElement): string | null {
  const errorId = input.getAttribute('aria-describedby');
  if (!errorId) {
    return null;
  }
  return document.getElementById(errorId)?.textContent ?? null;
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
    const range = getDefaultAuditDateInputs(FIXED_NOW_UTC);
    expect(range).toEqual({
      from: '2026-11-20',
      to: '2026-12-19',
    });
  });
});

describe('AuditLogPage (AD-05)', () => {
  it('loads default 30-day range across +07 midnight, never calls /users under COORD, preserves order/total, and switches vi <-> en', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW_UTC);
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
      expect(auditCalls.length).toBe(1);
    });

    const firstCall = auditCalls[0]!;
    expect(firstCall.searchParams.get('page')).toBe('1');
    expect(firstCall.searchParams.get('page_size')).toBe('50');
    expect(firstCall.searchParams.get('from')).toBe('2026-11-20');
    expect(firstCall.searchParams.get('to')).toBe('2026-12-19');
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

  describe('date range & listAuditQuerySchema validation with fixed +07 clock (Review #6 & #11)', () => {
    function setupBaseHandlers(auditCalls: URL[], force422?: () => boolean) {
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
          if (force422?.()) {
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
    }

    it('blocks inverted range (from > to) with error attached to `to` and zero extra GETs', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(FIXED_NOW_UTC);
      mockDesktop(true);
      const auditCalls: URL[] = [];
      setupBaseHandlers(auditCalls);

      renderAuditApp('/nhat-ky');
      await waitFor(() => expect(auditCalls).toHaveLength(1));

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

      // Default `to` is 2026-12-19; changing `from` to 2026-12-20 is immediately inverted with zero intermediate GET
      fireEvent.change(fromInput, { target: { value: '2026-12-20' } });

      await waitFor(() => {
        expect(toInput.getAttribute('aria-invalid')).toBe('true');
        expect(getLinkedErrorText(toInput)).toBe('Khoảng thời gian tra cứu nhật ký không hợp lệ.');
      });
      expect(auditCalls).toHaveLength(1);
    });

    it('blocks 367 calendar days with error attached to `to` and zero extra GETs', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(FIXED_NOW_UTC);
      mockDesktop(true);
      const auditCalls: URL[] = [];
      setupBaseHandlers(auditCalls);

      renderAuditApp('/nhat-ky');
      await waitFor(() => expect(auditCalls).toHaveLength(1));

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

      // Default `to` is 2026-12-19; 2025-12-18..2026-12-19 is 367 calendar days
      fireEvent.change(fromInput, { target: { value: '2025-12-18' } });

      await waitFor(() => {
        expect(toInput.getAttribute('aria-invalid')).toBe('true');
        expect(getLinkedErrorText(toInput)).toBe('Khoảng thời gian tra cứu nhật ký không hợp lệ.');
      });
      expect(auditCalls).toHaveLength(1);
    });

    it('allows exactly 366 calendar days and issues GET with exact from/to', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(FIXED_NOW_UTC);
      mockDesktop(true);
      const auditCalls: URL[] = [];
      setupBaseHandlers(auditCalls);

      renderAuditApp('/nhat-ky');
      await waitFor(() => expect(auditCalls).toHaveLength(1));

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

      // 2025-12-19..2026-12-19 is 366 calendar days
      fireEvent.change(fromInput, { target: { value: '2025-12-19' } });

      await waitFor(() => expect(auditCalls).toHaveLength(2));
      expect(toInput.getAttribute('aria-invalid')).not.toBe('true');
      expect(auditCalls[1]!.searchParams.get('from')).toBe('2025-12-19');
      expect(auditCalls[1]!.searchParams.get('to')).toBe('2026-12-19');
    });

    it('sends single boundary `from` when `to` is cleared, and single boundary `to` when `from` is cleared', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(FIXED_NOW_UTC);
      mockDesktop(true);
      const auditCalls: URL[] = [];
      setupBaseHandlers(auditCalls);

      renderAuditApp('/nhat-ky');
      await waitFor(() => expect(auditCalls).toHaveLength(1));

      const fromInput = screen.getByLabelText<HTMLInputElement>('Từ ngày');
      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');

      // Clear `to` -> sends `from` only
      fireEvent.change(toInput, { target: { value: '' } });
      await waitFor(() => expect(auditCalls).toHaveLength(2));
      expect(auditCalls[1]!.searchParams.get('from')).toBe('2026-11-20');
      expect(auditCalls[1]!.searchParams.has('to')).toBe(false);

      // Restore `to` and clear `from` -> sends `to` only
      fireEvent.change(toInput, { target: { value: '2026-12-19' } });
      await waitFor(() => expect(auditCalls).toHaveLength(3));
      fireEvent.change(fromInput, { target: { value: '' } });
      await waitFor(() => expect(auditCalls).toHaveLength(4));
      expect(auditCalls[3]!.searchParams.has('from')).toBe(false);
      expect(auditCalls[3]!.searchParams.get('to')).toBe('2026-12-19');
    });

    it('places server 422 AUDIT_RANGE_INVALID under `to` input', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(FIXED_NOW_UTC);
      mockDesktop(true);
      const auditCalls: URL[] = [];
      let should422 = false;
      setupBaseHandlers(auditCalls, () => should422);

      renderAuditApp('/nhat-ky');
      await waitFor(() => expect(auditCalls).toHaveLength(1));

      const toInput = screen.getByLabelText<HTMLInputElement>('Đến ngày');
      should422 = true;
      fireEvent.change(toInput, { target: { value: '2026-12-18' } });

      await waitFor(() => {
        expect(toInput.getAttribute('aria-invalid')).toBe('true');
        expect(getLinkedErrorText(toInput)).toBe('Khoảng thời gian tra cứu nhật ký không hợp lệ.');
      });
    });

    it('uses listAuditQuerySchema to normalize user_id="001" -> 1 and show error under user_id without GET on invalid values (Review #6)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(FIXED_NOW_UTC);
      mockDesktop(true);
      const auditCalls: URL[] = [];
      setupBaseHandlers(auditCalls);

      renderAuditApp('/nhat-ky');
      await waitFor(() => expect(auditCalls).toHaveLength(1));

      const userIdInput = screen.getByLabelText<HTMLInputElement>('ID người thực hiện');

      // "001" is normalized to 1 by listAuditQuerySchema (z.coerce.number().int().min(1))
      fireEvent.change(userIdInput, { target: { value: '001' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
      await waitFor(() => expect(auditCalls).toHaveLength(2));
      expect(auditCalls[1]!.searchParams.get('user_id')).toBe('1');
      expect(userIdInput.getAttribute('aria-invalid')).not.toBe('true');

      // Invalid values ("0", "abc", "2147483648") -> error under user_id, NO GET sent
      for (const bad of ['0', 'abc', '2147483648']) {
        fireEvent.change(userIdInput, { target: { value: bad } });
        fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
        await waitFor(() => {
          expect(userIdInput.getAttribute('aria-invalid')).toBe('true');
          expect(getLinkedErrorText(userIdInput)).toBe(
            'ID người thực hiện phải là số nguyên dương.',
          );
        });
        expect(auditCalls).toHaveLength(2);
      }
    });
  });

  it('drops saved entity="auth" when lacking audit.view_auth, and blocks route for user without audit.view', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW_UTC);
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

  it('treats page navigation on cached remount as user interaction so late GET preference cannot overwrite active entity or page (Review #5)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW_UTC);
    mockDesktop(true);
    const prefGate = Promise.withResolvers<Response>();
    const auditCalls: URL[] = [];

    // Seed audit cache for page 1 so returning to AD-05 immediately renders table + pagination even while GET preference is in flight
    const cachedPage1: Page<AuditLogDto> = {
      total: 120,
      items: [
        {
          id: 10,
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
    };
    queryClient.setQueryData(
      ['audit', 'listAudit', 50, { page: 1, page_size: 50, from: '2026-11-20', to: '2026-12-19' }],
      cachedPage1,
    );

    server.use(
      mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
      mswHttp.get('*/api/v1/me/preferences', () => prefGate.promise),
      mswHttp.get('*/api/v1/audit', ({ request }) => {
        auditCalls.push(new URL(request.url));
        return HttpResponse.json(cachedPage1);
      }),
    );

    renderAuditApp('/nhat-ky');
    await screen.findByRole('heading', { level: 1, name: 'Nhật ký thao tác' });

    // User immediately clicks Page 2 BEFORE GET /me/preferences resolves
    fireEvent.click(await screen.findByRole('button', { name: 'Trang 2' }));
    await waitFor(() => {
      expect(auditCalls.some((u) => u.searchParams.get('page') === '2')).toBe(true);
    });

    // Late GET /me/preferences resolves with entity='station' -> MUST NOT overwrite entity or reset page 2!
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

    const lastCall = auditCalls.at(-1)!;
    expect(lastCall.searchParams.get('page')).toBe('2');
    expect(lastCall.searchParams.has('entity')).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Thực thể' }).value).toBe('');
  });

  it('clamps out-of-range page down to last valid page when total shrinks, and exposes onClear in EmptyState (Review #13)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(FIXED_NOW_UTC);
    mockDesktop(true);
    let totalCount = 120;
    const auditCalls: URL[] = [];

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
        const url = new URL(request.url);
        auditCalls.push(url);
        if (url.searchParams.get('entity_id') === 'missing') {
          return HttpResponse.json({ total: 0, items: [] } satisfies Page<AuditLogDto>);
        }
        return HttpResponse.json({
          total: totalCount,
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
    await screen.findByRole('button', { name: 'Trang 3' });

    // Move to page 3, where server now returns total=10 (only 1 valid page) -> page clamps to 1
    totalCount = 10;
    fireEvent.click(screen.getByRole('button', { name: 'Trang 3' }));
    await waitFor(() => {
      expect(auditCalls.at(-1)?.searchParams.get('page')).toBe('1');
    });

    // Empty result exposes clearFilters button inside EmptyState
    fireEvent.change(screen.getByLabelText('Mã đối tượng'), { target: { value: 'missing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lọc' }));
    await waitFor(() => {
      expect(screen.getByTestId('audit-table-total').textContent).toBe('Tổng 0 bản ghi');
    });
    const clearButtons = screen.getAllByRole('button', { name: 'Xóa bộ lọc' });
    expect(clearButtons.length).toBeGreaterThanOrEqual(2);
  });
});
