import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MeDto, StationDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { useState, type ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { buildManagementNavItems } from '../../layout/nav-items';
import { server } from '../../mock/node';
import { queryClient } from '../../queries/query-client';
import * as stationMutationsModule from '../../queries/stations';
import { clearStationSyncState, useStationMutations } from '../../queries/stations';
import teamsRoutes from '../../routes/management/teams';
import { canEnter, isKnownRoute } from '../../routes/route-access';
import { SessionProvider } from '../../session/SessionProvider';
import { useSession } from '../../session/useSession';
import { vpmTheme } from '../../theme/theme';
import { StationFormModal, type StationFormModalProps } from './StationFormModal';
import {
  buildStationTree,
  collectStationTreeIds,
  resolveStationParentOptions,
  ROOT_PARENT_VALUE,
} from './station-tree';
import { StationsPage } from './StationsPage';

const stationModalSpyState: { latestProps: StationFormModalProps | null } = { latestProps: null };

vi.mock('./StationFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./StationFormModal')>();
  return {
    ...actual,
    StationFormModal: function WrappedStationFormModal(props: StationFormModalProps) {
      stationModalSpyState.latestProps = props;
      return <actual.StationFormModal {...props} />;
    },
  };
});

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(async () => {
  cleanup();
  stationModalSpyState.latestProps = null;
  clearStationSyncState();
  server.events.removeAllListeners('request:start');
  server.resetHandlers();
  queryClient.setQueryDefaults(['org', 'listStations'], { staleTime: 0 });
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

function makeMe(overrides: Partial<MeDto> = {}): MeDto {
  return {
    id: 1,
    username: 'admin.test',
    full_name: 'Admin Test',
    email: 'admin@example.com',
    phone: null,
    locale: 'vi',
    must_change_password: false,
    roles: ['ADMIN'],
    permissions: ['station.manage'],
    stations: { all: true, ids: [] },
    team_id: null,
    csrf_token: 'csrf-page-1',
    ...overrides,
  };
}

function makeStation(overrides: Partial<StationDto> = {}): StationDto {
  return {
    id: 1,
    parent_id: null,
    name: 'Trạm Miền Bắc',
    type: 'OPT',
    province: 'Hà Nội',
    city: 'Hà Nội',
    active: true,
    version: 1,
    created_at: '2026-12-19T08:00:00+07:00',
    updated_at: '2026-12-19T08:00:00+07:00',
    ...overrides,
  };
}

function selectMantineOption(combobox: HTMLElement, optionName: string): void {
  fireEvent.click(combobox);
  const listboxId = combobox.getAttribute('aria-controls');
  const listbox = listboxId ? document.getElementById(listboxId) : null;
  if (!listbox) {
    throw new Error('Expected Select listbox via aria-controls');
  }
  const option = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (el) => el.textContent?.trim() === optionName,
  );
  if (!option) {
    throw new Error(`Option "${optionName}" not found in Select listbox`);
  }
  fireEvent.click(option);
}

function renderPage(page: ReactNode = <StationsPage />) {
  return render(
    <MantineProvider env="test" theme={vpmTheme}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>{page}</SessionProvider>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

function stationWriteButtons(stationName: string) {
  return [
    screen.getByRole<HTMLButtonElement>('button', { name: `Sửa trạm ${stationName}` }),
    screen.getByRole<HTMLButtonElement>('button', { name: `Thêm trạm con cho ${stationName}` }),
    screen.getByRole<HTMLButtonElement>('button', { name: 'Thêm trạm gốc' }),
  ] as const;
}

describe('AD-02 station tree building (07A-1)', () => {
  it('promotes a scoped level-2 station whose parent is outside the list to display root and preserves all 3 levels (parent -> child -> grandchild)', () => {
    // 4-level tree built by ADMIN: L1 (id=100) -> L2 (id=200) -> L3 (id=300) -> L4 (id=400)
    // Narrow manager is assigned L2, so GET /stations returns [L2, L3, L4] where L2.parent_id=100 is absent.
    const scopedStations: StationDto[] = [
      makeStation({ id: 200, parent_id: 100, name: 'Cấp 2 - Miền Bắc' }),
      makeStation({ id: 300, parent_id: 200, name: 'Cấp 3 - Hà Nội', type: 'BRANCH' }),
      makeStation({ id: 400, parent_id: 300, name: 'Cấp 4 - Cầu Giấy', type: 'BRANCH' }),
    ];

    const tree = buildStationTree(scopedStations);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.station.id).toBe(200);
    expect(tree[0]?.depth).toBe(0);
    expect(tree[0]?.isScopeRoot).toBe(true);
    expect(tree[0]?.children).toHaveLength(1);
    expect(tree[0]?.children[0]?.station.id).toBe(300);
    expect(tree[0]?.children[0]?.depth).toBe(1);
    expect(tree[0]?.children[0]?.isScopeRoot).toBe(false);
    expect(tree[0]?.children[0]?.children).toHaveLength(1);
    expect(tree[0]?.children[0]?.children[0]?.station.id).toBe(400);
    expect(tree[0]?.children[0]?.children[0]?.depth).toBe(2);

    expectExactIdSet(collectStationTreeIds(tree), [200, 300, 400], '3-level scoped station tree', {
      ordered: true,
    });
  });

  it('builds a full 4-level hierarchy plus an independent second branch for ADMIN', () => {
    const stations: StationDto[] = [
      makeStation({ id: 1, parent_id: null, name: 'L1 Gốc' }),
      makeStation({ id: 2, parent_id: 1, name: 'L2 Miền Bắc' }),
      makeStation({ id: 3, parent_id: 2, name: 'L3 Hà Nội' }),
      makeStation({ id: 4, parent_id: 3, name: 'L4 Hoàn Kiếm' }),
      makeStation({ id: 5, parent_id: null, name: 'Nhánh Ngoài' }),
    ];

    const tree = buildStationTree(stations);
    expect(tree.map((n) => n.station.id)).toEqual([1, 5]);
    expect(tree[0]?.isScopeRoot).toBe(false);
    expect(tree[0]?.children[0]?.children[0]?.children[0]?.station.id).toBe(4);
    expect(tree[0]?.children[0]?.children[0]?.children[0]?.depth).toBe(3);
    expectExactIdSet(collectStationTreeIds(tree), [1, 2, 3, 4, 5], '4-level full tree');
  });

  it('Astra 10 & BM 4: builds correct hierarchy iteratively even when children appear before their parents in input', () => {
    const reversedOrder: StationDto[] = [
      makeStation({ id: 40, parent_id: 30, name: 'Cấp 4' }),
      makeStation({ id: 30, parent_id: 20, name: 'Cấp 3' }),
      makeStation({ id: 20, parent_id: 10, name: 'Cấp 2' }),
      makeStation({ id: 10, parent_id: null, name: 'Cấp 1' }),
    ];

    const tree = buildStationTree(reversedOrder);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.station.id).toBe(10);
    expect(tree[0]?.children[0]?.station.id).toBe(20);
    expect(tree[0]?.children[0]?.children[0]?.station.id).toBe(30);
    expect(tree[0]?.children[0]?.children[0]?.children[0]?.station.id).toBe(40);
    expectExactIdSet(collectStationTreeIds(tree), [10, 20, 30, 40], 'child-before-parent tree', {
      ordered: true,
    });
  });

  it('Astra 11: disambiguates duplicate parent station names with (#id) and keeps root option when narrow manager edits a null-parent station', () => {
    const stations: StationDto[] = [
      makeStation({ id: 1, parent_id: null, name: 'Trạm Trùng Tên' }),
      makeStation({ id: 2, parent_id: 1, name: 'Trạm Trùng Tên' }),
      makeStation({ id: 3, parent_id: null, name: 'Trạm Riêng' }),
    ];

    const createOpts = resolveStationParentOptions({
      stations,
      allStations: true,
      mode: 'create',
      rootLabel: 'Không có (Trạm gốc)',
      outsideScopeLabel: (id) => `Ngoài phạm vi (#${id})`,
    });
    expect(createOpts.options.map((o) => o.label)).toEqual([
      'Không có (Trạm gốc)',
      'Trạm Trùng Tên (#1)',
      'Trạm Trùng Tên (#2)',
      'Trạm Riêng',
    ]);

    const narrowEditNullRoot = resolveStationParentOptions({
      stations: [stations[0]!],
      allStations: false,
      mode: 'edit',
      editingStation: stations[0]!,
      rootLabel: 'Không có (Trạm gốc)',
      outsideScopeLabel: (id) => `Ngoài phạm vi (#${id})`,
    });
    expect(narrowEditNullRoot.options).toEqual([
      { value: ROOT_PARENT_VALUE, label: 'Không có (Trạm gốc)' },
    ]);
  });
});

describe('AD-02 route and navigation access guard (07A-5)', () => {
  it('registers /tram with permission station.manage and nav order 50, blocking users without station.manage', () => {
    const withPerm = makeMe({ roles: ['CUSTOM_ST'], permissions: ['station.manage'] });
    const withoutPerm = makeMe({ roles: ['COORD'], permissions: ['team.manage', 'audit.view'] });

    expect(isKnownRoute('/tram', teamsRoutes)).toBe(true);
    expect(canEnter('/tram', withPerm, teamsRoutes)).toBe(true);
    expect(canEnter('/tram', withoutPerm, teamsRoutes)).toBe(false);

    const navItems = buildManagementNavItems(teamsRoutes);
    const stationNav = navItems.find((item) => item.path === '/tram');
    expect(stationNav).toBeDefined();
    expect(stationNav?.order).toBe(50);
    expect(stationNav?.labelKey).toBe('nav:stations');
    expect(stationNav?.access.permission).toBe('station.manage');
  });
});

describe(
  'StationsPage interactions (07A-2, 07A-3, 07A-4, 07A-5, 07A-S1)',
  { timeout: 15_000 },
  () => {
    it('07A-2: creates a child station and edits all fields preserving active=false, BRANCH/OPT, and null province/city', async () => {
      const postBodies: Array<Record<string, unknown>> = [];
      const putBodies: Array<Record<string, unknown>> = [];

      const initialStations: StationDto[] = [
        makeStation({
          id: 1,
          parent_id: null,
          name: 'Trạm Gốc',
          type: 'OPT',
          province: 'Hà Nội',
          city: 'Hà Nội',
          active: true,
        }),
      ];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json(initialStations)),
        mswHttp.post('*/api/v1/stations', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          postBodies.push(body);
          const created = makeStation({
            id: 2,
            parent_id: body['parent_id'] as number | null,
            name: String(body['name']),
            type: body['type'] as 'OPT' | 'BRANCH',
            province: (body['province'] as string | null) ?? null,
            city: (body['city'] as string | null) ?? null,
            active: Boolean(body['active']),
          });
          initialStations.push(created);
          return HttpResponse.json(created, { status: 201 });
        }),
        mswHttp.put('*/api/v1/stations/2', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBodies.push(body);
          const updated = makeStation({
            id: 2,
            parent_id: body['parent_id'] as number | null,
            name: String(body['name']),
            type: body['type'] as 'OPT' | 'BRANCH',
            province: (body['province'] as string | null) ?? null,
            city: (body['city'] as string | null) ?? null,
            active: Boolean(body['active']),
          });
          initialStations[1] = updated;
          return HttpResponse.json(updated, { status: 200 });
        }),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Trạm Gốc')).toBeTruthy();
      });

      // Open Create Child for Trạm Gốc
      fireEvent.click(screen.getByRole('button', { name: 'Thêm trạm con cho Trạm Gốc' }));
      const dialog = await screen.findByRole('dialog');

      fireEvent.change(within(dialog).getByLabelText(/Tên trạm/i), {
        target: { value: 'Trạm Con Mới' },
      });
      fireEvent.change(within(dialog).getByLabelText(/^Tỉnh$/i), {
        target: { value: 'Đà Nẵng' },
      });
      fireEvent.change(within(dialog).getByLabelText(/^Thành phố$/i), {
        target: { value: 'Đà Nẵng' },
      });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(postBodies).toHaveLength(1);
      });
      expect(postBodies[0]).toStrictEqual({
        parent_id: 1,
        name: 'Trạm Con Mới',
        type: 'OPT',
        province: 'Đà Nẵng',
        city: 'Đà Nẵng',
        active: true,
      });

      await waitFor(() => {
        expect(screen.getByText('Trạm Con Mới')).toBeTruthy();
      });

      // Now edit Trạm Con Mới: switch OPT -> BRANCH, clear province & city -> null, uncheck active -> false
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Con Mới' }));
      const editDialog = await screen.findByRole('dialog');

      fireEvent.change(within(editDialog).getByLabelText(/Tên trạm/i), {
        target: { value: 'Trạm Con Đã Đổi' },
      });

      const typeInput = within(editDialog).getByRole('combobox', { name: /Loại trạm/i });
      fireEvent.click(typeInput);
      const branchOption = await screen.findByRole('option', { name: /Chi nhánh/i, hidden: true });
      fireEvent.click(branchOption);

      fireEvent.change(within(editDialog).getByLabelText(/^Tỉnh$/i), {
        target: { value: '' },
      });
      fireEvent.change(within(editDialog).getByLabelText(/^Thành phố$/i), {
        target: { value: '   ' },
      });
      fireEvent.click(within(editDialog).getByLabelText('Đang hoạt động'));

      fireEvent.click(within(editDialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(putBodies).toHaveLength(1);
      });
      expect(putBodies[0]).toStrictEqual({
        parent_id: 1,
        name: 'Trạm Con Đã Đổi',
        type: 'BRANCH',
        province: null,
        city: null,
        active: false,
        base_version: 1,
      });
    });

    it('07A-3 & 07A-5: narrow-scope manager cannot see add-root button and editing only name of scope-root station preserves its outside-scope parent_id', async () => {
      const putBodies: Array<Record<string, unknown>> = [];

      const scopedStations: StationDto[] = [
        makeStation({
          id: 20,
          parent_id: 10, // Outside scope!
          name: 'Trạm Cấp 2',
          type: 'OPT',
          province: 'Nghệ An',
          city: 'Vinh',
          active: true,
        }),
        makeStation({
          id: 30,
          parent_id: 20,
          name: 'Trạm Cấp 3',
          type: 'BRANCH',
          province: null,
          city: null,
          active: true,
        }),
      ];

      server.use(
        mswHttp.get('*/api/v1/me', () =>
          HttpResponse.json(
            makeMe({
              id: 9,
              roles: ['CUSTOM_MGR'],
              permissions: ['station.manage'],
              stations: { all: false, ids: [20, 30] },
            }),
          ),
        ),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json(scopedStations)),
        mswHttp.put('*/api/v1/stations/20', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBodies.push(body);
          return HttpResponse.json(
            makeStation({
              ...scopedStations[0]!,
              name: String(body['name']),
              parent_id: body['parent_id'] as number | null,
            }),
          );
        }),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Trạm Cấp 2')).toBeTruthy();
      });

      // Narrow manager must NOT see "Thêm trạm gốc"
      expect(screen.queryByRole('button', { name: 'Thêm trạm gốc' })).toBeNull();

      // Edit only the name of scope-root station #20
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Cấp 2' }));
      const dialog = await screen.findByRole('dialog');

      fireEvent.change(within(dialog).getByLabelText(/Tên trạm/i), {
        target: { value: 'Trạm Cấp 2 Mới' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(putBodies).toHaveLength(1);
      });
      expectSafe(
        putBodies[0]?.['parent_id'] === 10 && putBodies[0]?.['name'] === 'Trạm Cấp 2 Mới',
        'PUT on scope-root station must keep original parent_id=10 instead of null',
      );
    });

    it('07A-4: translates 422 STATION_CYCLE in both vi and en without exposing raw code or server message, and preserves draft', async () => {
      const stations: StationDto[] = [
        makeStation({ id: 1, parent_id: null, name: 'Trạm A' }),
        makeStation({ id: 2, parent_id: null, name: 'Trạm B' }),
      ];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json(stations)),
        mswHttp.put('*/api/v1/stations/1', () =>
          HttpResponse.json(
            {
              code: 'STATION_CYCLE',
              message: 'RAW_SERVER_CYCLE_MESSAGE_MUST_NOT_APPEAR',
            },
            { status: 422 },
          ),
        ),
      );

      // 1. Vietnamese check
      const first = renderPage();
      await waitFor(() => {
        expect(screen.getByText('Trạm A')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A' }));
      const dialogVi = await screen.findByRole('dialog');
      const nameInputVi = within(dialogVi).getByLabelText<HTMLInputElement>(/Tên trạm/i);
      fireEvent.change(nameInputVi, { target: { value: 'Nháp Giữ Nguyên' } });
      fireEvent.click(within(dialogVi).getByRole('button', { name: 'Lưu' }));

      const alertVi = await within(dialogVi).findByRole('alert');
      expect(alertVi.textContent).toContain(
        'Không thể đặt trạm cha tạo thành vòng lặp trong cây trạm.',
      );
      expect(alertVi.textContent).not.toContain('STATION_CYCLE');
      expect(alertVi.textContent).not.toContain('RAW_SERVER_CYCLE_MESSAGE_MUST_NOT_APPEAR');
      // Draft preserved
      expect(nameInputVi.value).toBe('Nháp Giữ Nguyên');
      first.unmount();

      // 2. English check
      queryClient.clear();
      server.use(mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe({ locale: 'en' }))));
      await i18n.changeLanguage('en');

      renderPage();
      await waitFor(() => {
        expect(screen.getByText('Trạm A')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Edit station Trạm A' }));
      const dialogEn = await screen.findByRole('dialog');
      fireEvent.click(within(dialogEn).getByRole('button', { name: 'Save' }));

      const alertEn = await within(dialogEn).findByRole('alert');
      expect(alertEn.textContent).toContain(
        'Cannot set a parent station that creates a cycle in the station hierarchy.',
      );
      expect(alertEn.textContent).not.toContain('STATION_CYCLE');
      expect(alertEn.textContent).not.toContain('RAW_SERVER_CYCLE_MESSAGE_MUST_NOT_APPEAR');
    });

    it('07A-S1: preserves user draft during background GET refetch, resets parent cleanly when switching edited node, and builds parent options from full list even when filtered', async () => {
      const bgGetDeferred = createDeferred<Response>();
      const bgGetStarted = createDeferred<void>();
      let getCalls = 0;

      const stations: StationDto[] = [
        makeStation({ id: 1, parent_id: null, name: 'Trạm Bắc' }),
        makeStation({ id: 2, parent_id: 1, name: 'Trạm Hà Nội' }),
        makeStation({
          id: 3,
          parent_id: null,
          name: 'Trạm Nam',
          province: 'TP.HCM',
          city: 'Quận 1',
        }),
      ];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          getCalls += 1;
          if (getCalls === 1) {
            return HttpResponse.json(stations);
          }
          bgGetStarted.resolve();
          return bgGetDeferred.promise;
        }),
      );

      renderPage();

      await waitFor(() => {
        expect(screen.getByText('Trạm Hà Nội')).toBeTruthy();
      });

      // Filter the tree so only Trạm Hà Nội (and ancestor Trạm Bắc) match; Trạm Nam is filtered out of view
      const searchInput = screen.getByLabelText('Tìm trạm');
      fireEvent.change(searchInput, { target: { value: 'Hà Nội' } });
      expect(screen.queryByText('Trạm Nam')).toBeNull();

      // Open Edit on Trạm Hà Nội (parent_id=1) while tree is filtered
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Hà Nội' }));
      const dialog = await screen.findByRole('dialog');
      const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/i);
      fireEvent.change(nameInput, { target: { value: 'Bản Nháp Đang Gõ' } });

      // Parent dropdown must STILL contain Trạm Nam from full list, not just filtered list!
      const parentInput = within(dialog).getByRole('combobox', { name: /Trạm cha/i });
      fireEvent.click(parentInput);
      expect(await screen.findByRole('option', { name: 'Trạm Nam', hidden: true })).toBeTruthy();
      fireEvent.keyDown(parentInput, { key: 'Escape' });

      // Trigger a background GET /stations refetch that returns updated server name
      act(() => {
        void queryClient.invalidateQueries({ queryKey: ['org', 'listStations'] });
      });
      await bgGetStarted.promise;

      bgGetDeferred.resolve(
        HttpResponse.json([
          makeStation({ id: 1, parent_id: null, name: 'Trạm Bắc' }),
          makeStation({ id: 2, parent_id: 1, name: 'Tên Từ Server Nền' }),
          makeStation({
            id: 3,
            parent_id: null,
            name: 'Trạm Nam',
            province: 'TP.HCM',
            city: 'Quận 1',
          }),
        ]),
      );

      await waitFor(() => {
        expect(screen.getByText('Tên Từ Server Nền')).toBeTruthy();
      });
      // User draft must NOT be overwritten by background GET!
      expect(nameInput.value).toBe('Bản Nháp Đang Gõ');

      // Close modal and switch to editing Trạm Bắc (parent_id=null) -> must NOT leak Trạm Hà Nội's parent or draft!
      fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Bắc' }));
      const dialog2 = await screen.findByRole('dialog');
      const nameInput2 = within(dialog2).getByLabelText<HTMLInputElement>(/Tên trạm/i);
      const parentInput2 = within(dialog2).getByRole<HTMLInputElement>('combobox', {
        name: /Trạm cha/i,
      });
      expect(nameInput2.value).toBe('Trạm Bắc');
      expect(parentInput2.value).toBe('Không có (Trạm gốc)');
    });

    it('review 2 item 1c: shows ErrorState instead of an empty tree after a saved POST and retries only GET', async () => {
      let getCalls = 0;
      let postCalls = 0;
      const stations: StationDto[] = [];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          getCalls += 1;
          if (getCalls === 2) {
            return HttpResponse.json(
              { code: 'INTERNAL_ERROR', message: 'Reload failed' },
              { status: 500 },
            );
          }
          return HttpResponse.json(stations);
        }),
        mswHttp.post('*/api/v1/stations', async ({ request }) => {
          postCalls += 1;
          const body = (await request.json()) as Record<string, unknown>;
          const created = makeStation({
            id: 99,
            parent_id: body['parent_id'] as number | null,
            name: String(body['name']),
          });
          stations.push(created);
          return HttpResponse.json(created, { status: 201 });
        }),
      );

      renderPage();
      await waitFor(() => {
        expectSafe(
          !screen.getByRole<HTMLButtonElement>('button', { name: 'Thêm trạm gốc' }).disabled,
          'Root creation must be enabled once the initial empty tree loads',
        );
      });

      fireEvent.click(screen.getByRole('button', { name: 'Thêm trạm gốc' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText(/Tên trạm/i), {
        target: { value: 'Trạm Mới Đã Lưu' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      // The failed GET has its own retry alert and the saved notice stays visible.
      const alert = await screen.findByRole('alert');
      expectSafe(
        screen.queryByText(/^Đã lưu trạm.*chưa tải lại được/) !== null,
        'Saved notice must remain visible on tree reload failure',
      );
      expectSafe(
        screen.queryByText('Chưa có trạm dịch vụ nào trong phạm vi của bạn.') === null,
        'Failed tree reload must not show the empty tree state',
      );
      expect(postCalls).toBe(1);

      // Clicking retry only retries GET /stations, never sends another POST
      fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => {
        expect(screen.getByText('Trạm Mới Đã Lưu')).toBeTruthy();
      });
      expect(postCalls).toBe(1);
      expect(getCalls).toBe(3);
    });

    it.each([0, -1])(
      'review 2 items 1a–1b: keeps station writes locked when GET time differs from write time by %i ms',
      async (reloadOffset) => {
        const reload = createDeferred<Response>();
        const reloadStarted = createDeferred<void>();
        const initialStation = makeStation();
        const savedStation = makeStation({ name: 'Trạm Đã Lưu' });
        let getCalls = 0;

        server.use(
          mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
          mswHttp.get('*/api/v1/stations', () => {
            getCalls += 1;
            if (getCalls === 1) return HttpResponse.json([initialStation]);
            if (getCalls === 2) {
              reloadStarted.resolve();
              return reload.promise;
            }
            return HttpResponse.json([savedStation]);
          }),
          mswHttp.put('*/api/v1/stations/1', () => HttpResponse.json(savedStation)),
        );

        renderPage();
        await screen.findByText(initialStation.name);
        fireEvent.click(stationWriteButtons(initialStation.name)[0]);
        const dialog = await screen.findByRole('dialog');
        const writeCompletedAt = Date.now() + 1_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(writeCompletedAt);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await reloadStarted.promise;

        const reloadAt = writeCompletedAt + reloadOffset;
        clock.mockReturnValue(reloadAt);
        reload.resolve(HttpResponse.json([savedStation]));

        await waitFor(() => {
          const query = queryClient.getQueryState(['org', 'listStations', 1]);
          expectSafe(
            query?.status === 'success' &&
              query.fetchStatus === 'idle' &&
              query.dataUpdatedAt === reloadAt,
            'Post-write GET must complete with the controlled timestamp',
          );
        });
        await screen.findByText(savedStation.name);
        expectSafe(
          stationWriteButtons(savedStation.name).every((button) => button.disabled),
          'All three station write actions must stay locked until a newer GET succeeds',
        );
        expectSafe(
          screen.queryByText(/^Đã lưu trạm/) !== null,
          'Saved notice must remain visible while the tree timestamp is too old',
        );

        clock.mockReturnValue(writeCompletedAt + 1);
        fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
        await waitFor(() => {
          expectSafe(
            getCalls === 3 &&
              stationWriteButtons(savedStation.name).every((button) => !button.disabled),
            'Manual GET with a newer timestamp must unlock all three actions',
          );
        });
      },
    );

    it('review 2 item 1c: shows ErrorState and locks all three actions on cached rows until a fresh GET succeeds', async () => {
      const reloadGet2 = createDeferred<Response>();
      const reloadGet2Started = createDeferred<void>();
      let getCalls = 0;

      const initialStations: StationDto[] = [
        makeStation({ id: 1, parent_id: null, name: 'Trạm Gốc Cũ' }),
      ];
      const updatedStations: StationDto[] = [
        makeStation({ id: 1, parent_id: null, name: 'Trạm Gốc Mới Từ Server' }),
      ];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          getCalls += 1;
          if (getCalls === 1) {
            return HttpResponse.json(initialStations);
          }
          if (getCalls === 2) {
            reloadGet2Started.resolve();
            return reloadGet2.promise;
          }
          return HttpResponse.json(updatedStations);
        }),
        mswHttp.put('*/api/v1/stations/1', () =>
          HttpResponse.json(
            makeStation({ id: 1, parent_id: null, name: 'Trạm Gốc Mới Từ Server' }),
          ),
        ),
      );

      renderPage();
      await waitFor(() => {
        expect(screen.getByText('Trạm Gốc Cũ')).toBeTruthy();
      });

      // Perform PUT edit
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Gốc Cũ' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText(/Tên trạm/i), {
        target: { value: 'Trạm Gốc Mới Từ Server' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await reloadGet2Started.promise;
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });

      // While post-write GET #2 is still pending: Edit/Add buttons MUST be disabled and cannot open modal with stale DTO!
      const editBtnDuringReload = screen.getByRole<HTMLButtonElement>('button', {
        name: 'Sửa trạm Trạm Gốc Cũ',
      });
      expect(editBtnDuringReload.disabled).toBe(true);
      fireEvent.click(editBtnDuringReload);
      expect(screen.queryByRole('dialog')).toBeNull();

      // Fail GET #2 -> keep saved notice and cached rows with disabled actions.
      reloadGet2.reject(new Error('Synthetic tree reload failure'));
      const alert = await screen.findByRole('alert');
      expectSafe(
        screen.queryByText(/^Đã lưu trạm.*chưa tải lại được/) !== null,
        'Saved notice must remain visible on tree reload failure',
      );
      expectSafe(
        stationWriteButtons('Trạm Gốc Cũ').every((button) => button.disabled),
        'Tree reload failure must keep all three actions locked',
      );

      // Click Retry -> GET #3 returns fresh DTO -> Edit unlocks and opens with fresh DTO!
      fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => {
        expect(screen.getByText('Trạm Gốc Mới Từ Server')).toBeTruthy();
      });

      const editBtnFresh = screen.getByRole<HTMLButtonElement>('button', {
        name: 'Sửa trạm Trạm Gốc Mới Từ Server',
      });
      await waitFor(() => {
        expect(editBtnFresh.disabled).toBe(false);
      });
      fireEvent.click(editBtnFresh);
      const freshDialog = await screen.findByRole('dialog');
      expect(within(freshDialog).getByLabelText<HTMLInputElement>(/Tên trạm/i).value).toBe(
        'Trạm Gốc Mới Từ Server',
      );
    });

    it('Item 3 (Astra 3 + BM 2): preserves session-refresh-pending and session-refresh-failed state across unmount/remount, blocking stale tree and GET until /me succeeds', async () => {
      const putDeferred = createDeferred<Response>();
      const putStarted = createDeferred<void>();
      const meRefresh2 = createDeferred<Response>();
      const meRefresh2Started = createDeferred<void>();
      const getStations2 = createDeferred<Response>();
      const getStations2Started = createDeferred<void>();
      let meCalls = 0;
      let getStationsCalls = 0;
      let putCalls = 0;

      server.use(
        mswHttp.get('*/api/v1/me', () => {
          meCalls += 1;
          if (meCalls === 1) {
            return HttpResponse.json(makeMe());
          }
          if (meCalls === 2) {
            meRefresh2Started.resolve();
            return meRefresh2.promise;
          }
          return HttpResponse.json(makeMe());
        }),
        mswHttp.get('*/api/v1/stations', () => {
          getStationsCalls += 1;
          if (getStationsCalls === 1) {
            return HttpResponse.json([makeStation({ id: 1, parent_id: null, name: 'Trạm A' })]);
          }
          if (getStationsCalls === 2) {
            getStations2Started.resolve();
            return getStations2.promise;
          }
          return HttpResponse.json([makeStation({ id: 1, parent_id: null, name: 'Trạm A (mới)' })]);
        }),
        mswHttp.put('*/api/v1/stations/1', () => {
          putCalls += 1;
          putStarted.resolve();
          return putDeferred.promise;
        }),
      );

      // Seed real K7 cache keys to verify retry invalidates all 8
      const realCacheKeys = [
        ['org', 'listStations', 1],
        ['org', 'listCandidates', 1, { station_id: 1 }],
        ['org', 'listUsers', 1, { page: 1, page_size: 50 }],
        ['org', 'getUser', 1, 1],
        ['teams', 'listTeams', 1, null],
        ['equipment', 'listEquipment', 1, { page: 1, page_size: 50 }],
        ['sla', 'listSlaLevels', 1],
        ['audit', 'listAudit', 1, { page: 1, page_size: 50 }],
      ] as const;

      function OtherScreen() {
        const { syncState } = useStationMutations();
        return (
          <span data-testid="other-screen" data-sync-phase={syncState.phase}>
            other
          </span>
        );
      }

      function MountableHarness() {
        const [mounted, setMounted] = useState(true);
        return (
          <div>
            <button type="button" onClick={() => setMounted((v) => !v)}>
              toggle-stations-screen
            </button>
            {mounted ? <StationsPage /> : <OtherScreen />}
          </div>
        );
      }

      render(
        <MantineProvider env="test" theme={vpmTheme}>
          <QueryClientProvider client={queryClient}>
            <SessionProvider>
              <MountableHarness />
            </SessionProvider>
          </QueryClientProvider>
        </MantineProvider>,
      );

      await waitFor(() => {
        expect(screen.getByText('Trạm A')).toBeTruthy();
      });
      expect(getStationsCalls).toBe(1);

      for (const key of realCacheKeys) {
        if (key[1] !== 'listStations') {
          queryClient.setQueryData(key, { seeded: true });
        }
      }

      // Start PUT, then leave /tram while PUT is in flight
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A' }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      await putStarted.promise;

      fireEvent.click(screen.getByRole('button', { name: 'toggle-stations-screen' }));
      expect(screen.getByTestId('other-screen')).toBeTruthy();

      // PUT finishes while unmounted -> refreshSession (/me #2) starts and stays pending
      putDeferred.resolve(
        HttpResponse.json(makeStation({ id: 1, parent_id: null, name: 'Trạm A' })),
      );
      await meRefresh2Started.promise;

      // Return to /tram while /me #2 is STILL pending -> MUST NOT fire GET /stations or render stale tree!
      fireEvent.click(screen.getByRole('button', { name: 'toggle-stations-screen' }));
      expect(screen.queryByText('Trạm A')).toBeNull();
      expect(getStationsCalls).toBe(1);

      // Leave again and fail /me #2 while away, then return to /tram -> MUST show session-refresh retry button!
      fireEvent.click(screen.getByRole('button', { name: 'toggle-stations-screen' }));
      meRefresh2.resolve(
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Me failed' }, { status: 500 }),
      );
      await waitFor(() => {
        expect(screen.getByTestId('other-screen').getAttribute('data-sync-phase')).toBe(
          'session_refresh_failed',
        );
      });

      fireEvent.click(screen.getByRole('button', { name: 'toggle-stations-screen' }));
      const retryAlert = await screen.findByRole('alert');
      expect(retryAlert.textContent).toContain('chưa cập nhật được phiên');
      expect(getStationsCalls).toBe(1);

      // Click Retry session refresh -> calls /me #3 once, NEVER re-sends PUT, invalidates all 8 K7 keys & reloads tree!
      fireEvent.click(within(retryAlert).getByRole('button', { name: 'Thử lại cập nhật phiên' }));
      await getStations2Started.promise;
      expectSafe(
        queryClient.getQueryState(['org', 'listStations', 1])?.isInvalidated === true,
        'Retry after station write must invalidate the stations list cache key',
      );
      expectSafe(
        queryClient.getQueryState(['sla', 'listSlaLevels', 1])?.isInvalidated === true,
        'Retry after station write must invalidate the SLA reader cache key',
      );
      for (const key of realCacheKeys) {
        expectSafe(
          queryClient.getQueryState(key)?.isInvalidated === true,
          'Retry session refresh must invalidate all 8 K7 prefixes',
        );
      }
      getStations2.resolve(
        HttpResponse.json([makeStation({ id: 1, parent_id: null, name: 'Trạm A (mới)' })]),
      );
      await waitFor(() => {
        expect(screen.getByText('Trạm A (mới)')).toBeTruthy();
      });
      expect(putCalls).toBe(1);
      expect(meCalls).toBe(3);
      expect(getStationsCalls).toBe(2);
    });

    it('review 2 item 3a: clears the failed station sync when scope changes with the page unmounted', async () => {
      let meCalls = 0;
      const station = makeStation();
      server.use(
        mswHttp.get('*/api/v1/me', () => {
          meCalls += 1;
          return meCalls === 2
            ? HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'Me failed' }, { status: 500 })
            : HttpResponse.json(makeMe());
        }),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json([station])),
        mswHttp.put('*/api/v1/stations/1', () => HttpResponse.json(station)),
      );

      function ScopeHarness() {
        const [onStationsPage, setOnStationsPage] = useState(true);
        const { replaceSession, scopeSeq } = useSession();
        if (onStationsPage) {
          return (
            <>
              <button type="button" onClick={() => setOnStationsPage(false)}>
                leave-stations
              </button>
              <StationsPage />
            </>
          );
        }
        return (
          <button
            type="button"
            disabled={scopeSeq === 1}
            onClick={() => replaceSession(makeMe({ stations: { all: false, ids: [1] } }))}
          >
            change-station-scope
          </button>
        );
      }

      const first = renderPage(<ScopeHarness />);
      await screen.findByText(station.name);
      fireEvent.click(stationWriteButtons(station.name)[0]);
      const dialog = await screen.findByRole('dialog');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      await screen.findByRole('button', { name: 'Thử lại cập nhật phiên' });
      fireEvent.click(screen.getByRole('button', { name: 'leave-stations' }));
      const changeScope = screen.getByRole<HTMLButtonElement>('button', {
        name: 'change-station-scope',
      });
      fireEvent.click(changeScope);
      await waitFor(() => expectSafe(changeScope.disabled, 'Provider must finish changing scope'));
      first.unmount();

      // A fresh provider boots at generation 0 with the original user ID.
      renderPage();
      await waitFor(() => {
        expectSafe(
          screen.queryByRole('button', { name: 'Thử lại cập nhật phiên' }) === null &&
            screen.queryByText(/^Đã lưu trạm/) === null &&
            screen.queryByText(station.name) !== null,
          'A provider reusing the old sync key must load the tree without the previous failure',
        );
      });
    });

    it('Item 10 (Terra 3): renders nested semantic list without role=tree/treeitem and toggles aria-expanded on branch button', async () => {
      const stations: StationDto[] = [
        makeStation({ id: 1, parent_id: null, name: 'Trạm Cha' }),
        makeStation({ id: 2, parent_id: 1, name: 'Trạm Con' }),
      ];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json(stations)),
      );

      renderPage();
      await waitFor(() => {
        expect(screen.getByText('Trạm Con')).toBeTruthy();
      });

      expect(screen.queryByRole('tree')).toBeNull();
      expect(screen.queryByRole('treeitem')).toBeNull();

      const toggleBtn = screen.getByTestId('station-toggle-1');
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

      fireEvent.click(toggleBtn);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByText('Trạm Con')).toBeNull();

      fireEvent.click(toggleBtn);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByText('Trạm Con')).toBeTruthy();
    });

    it('T10-13a: background GET reload to version 2 while station edit modal opened at version 1 still sends base_version 1', async () => {
      const root = makeStation({ id: 1, parent_id: null, name: 'Trạm Gốc', version: 1 });
      const childV1 = makeStation({
        id: 2,
        parent_id: 1,
        name: 'Trạm Con V1',
        type: 'BRANCH',
        province: 'Hà Nội',
        city: 'Cầu Giấy',
        active: true,
        version: 1,
      });
      const childV2 = makeStation({
        ...childV1,
        name: 'Trạm Con Từ Nền V2',
        version: 2,
      });
      let getCount = 0;
      const putBodies: Array<Record<string, unknown>> = [];

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          getCount += 1;
          return HttpResponse.json([root, getCount === 1 ? childV1 : childV2]);
        }),
        mswHttp.put('*/api/v1/stations/2', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBodies.push(body);
          return HttpResponse.json({ ...childV1, name: String(body['name']), version: 2 });
        }),
      );

      renderPage();
      await screen.findByText('Trạm Con V1');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Con V1' }));
      const dialog = await screen.findByRole('dialog');

      act(() => {
        void queryClient.invalidateQueries({ queryKey: ['org', 'listStations'] });
      });
      await waitFor(() => expect(getCount).toBe(2));

      fireEvent.change(within(dialog).getByLabelText(/Tên trạm/), {
        target: { value: 'Trạm Con Sửa V1' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => expect(putBodies).toHaveLength(1));
      expect(putBodies[0]).toStrictEqual({
        parent_id: 1,
        name: 'Trạm Con Sửa V1',
        type: 'BRANCH',
        province: 'Hà Nội',
        city: 'Cầu Giấy',
        active: true,
        base_version: 1,
      });
    });

    interface StationDraftSnapshot {
      parent: string;
      name: string;
      type: string;
      province: string;
      city: string;
      active: boolean;
    }

    const readStationDraft = (dialog: HTMLElement): StationDraftSnapshot => ({
      parent: within(dialog).getByRole<HTMLInputElement>('combobox', { name: /Trạm cha/ }).value,
      name: within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/).value,
      type: within(dialog).getByRole<HTMLInputElement>('combobox', { name: /Loại trạm/ }).value,
      province: within(dialog).getByLabelText<HTMLInputElement>(/^Tỉnh$/i).value,
      city: within(dialog).getByLabelText<HTMLInputElement>(/^Thành phố$/i).value,
      active: within(dialog).getByLabelText<HTMLInputElement>('Đang hoạt động').checked,
    });

    const recordAllHttpRequests = () => {
      const requests: Array<{ method: string; path: string }> = [];
      const listener = ({ request }: { request: Request }) => {
        const url = new URL(request.url);
        requests.push({
          method: request.method,
          path: url.pathname.replace(/^\/api\/v1/, ''),
        });
      };
      server.events.on('request:start', listener);
      return {
        requests,
        stop: () => server.events.removeListener('request:start', listener),
      };
    };

    const takeSingleNewDeferred = <T,>(
      list: readonly T[],
      beforeCount: number,
      label: string,
    ): T => {
      expect(list.length, `${label}: expected deferred count to increase by 1`).toBe(
        beforeCount + 1,
      );
      return list[beforeCount]!;
    };

    it('T10-13b (M6): STALE_VERSION where user edits all 6 fields (distinct from base & server, both binary directions for type & active) keeps full draft across 3 milestones, triggers 1 GET at staleTime 60s, rebuilds parent options, and saves v2', async () => {
      // Non-zero staleTime separates invalidation from default staleTime=0 refetch-on-enable.
      queryClient.setQueryDefaults(['org', 'listStations'], { staleTime: 60_000 });
      const parent1 = makeStation({ id: 10, parent_id: null, name: 'Trạm Cha 10', version: 1 });
      const parent2 = makeStation({ id: 11, parent_id: null, name: 'Trạm Cha 11', version: 1 });
      // Round 1 (base: parent=10, OPT, active=true -> user edits to parent=11, BRANCH, active=false -> server v2: parent=99, OPT, active=true).
      const target1V1 = makeStation({
        id: 20,
        parent_id: 10,
        name: 'Trạm 1 V1',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Ba Đình',
        active: true,
        version: 1,
      });
      const target1V2 = makeStation({
        id: 20,
        parent_id: 99,
        name: 'Trạm 1 V2 Máy Chủ',
        type: 'OPT',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: true,
        version: 2,
      });
      // Round 2 (opposite binary directions! base: parent=11, BRANCH, active=false -> user edits to parent=10, OPT, active=true -> server v2: parent=11, BRANCH, active=false).
      const target2V1 = makeStation({
        id: 21,
        parent_id: 11,
        name: 'Trạm 2 V1',
        type: 'BRANCH',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: false,
        version: 1,
      });
      const target2V2 = makeStation({
        id: 21,
        parent_id: 11,
        name: 'Trạm 2 V2 Máy Chủ',
        type: 'BRANCH',
        province: 'Cần Thơ',
        city: 'Ninh Kiều',
        active: false,
        version: 2,
      });

      const recorder = recordAllHttpRequests();
      let getCount = 0;
      const reloadDeferred1 = createDeferred<StationDto[]>();
      const reloadDeferred2 = createDeferred<StationDto[]>();
      const putBodies: Array<{ path: string; body: Record<string, unknown> }> = [];
      let st1State = target1V1;
      let st2State = target2V1;

      server.use(
        mswHttp.get('*/api/v1/me', () =>
          HttpResponse.json(makeMe({ stations: { all: false, ids: [10, 11, 20, 21] } })),
        ),
        mswHttp.get('*/api/v1/stations', () => {
          getCount += 1;
          if (getCount === 1) {
            return HttpResponse.json([parent1, parent2, st1State, st2State]);
          }
          if (getCount === 2) {
            return reloadDeferred1.promise.then((list) => HttpResponse.json(list));
          }
          if (getCount === 3) {
            return HttpResponse.json([parent1, parent2, st1State, st2State]);
          }
          if (getCount === 4) {
            return reloadDeferred2.promise.then((list) => HttpResponse.json(list));
          }
          return HttpResponse.json([parent1, parent2, st1State, st2State]);
        }),
        mswHttp.put('*/api/v1/stations/20', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBodies.push({ path: '/stations/20', body });
          if (putBodies.filter((p) => p.path === '/stations/20').length === 1) {
            return HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
              { status: 409 },
            );
          }
          st1State = { ...target1V2, name: String(body['name']), version: 3 };
          return HttpResponse.json(st1State);
        }),
        mswHttp.put('*/api/v1/stations/21', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBodies.push({ path: '/stations/21', body });
          if (putBodies.filter((p) => p.path === '/stations/21').length === 1) {
            return HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
              { status: 409 },
            );
          }
          st2State = { ...target2V2, name: String(body['name']), version: 3 };
          return HttpResponse.json(st2State);
        }),
      );

      renderPage();
      await screen.findByText('Trạm 1 V1');

      // --- Round 1: User actually changes ALL 6 fields away from BOTH base (target1V1) AND server (target1V2) ---
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm 1 V1' }));
      const dialog1 = await screen.findByRole('dialog');

      const parentInput1 = within(dialog1).getByRole<HTMLInputElement>('combobox', {
        name: /Trạm cha/,
      });
      const nameInput1 = within(dialog1).getByLabelText<HTMLInputElement>(/Tên trạm/);
      const typeInput1 = within(dialog1).getByRole<HTMLInputElement>('combobox', {
        name: /Loại trạm/,
      });
      const provinceInput1 = within(dialog1).getByLabelText<HTMLInputElement>(/^Tỉnh$/i);
      const cityInput1 = within(dialog1).getByLabelText<HTMLInputElement>(/^Thành phố$/i);
      const activeBox1 = within(dialog1).getByLabelText<HTMLInputElement>('Đang hoạt động');
      const saveBtn1 = within(dialog1).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });

      selectMantineOption(parentInput1, 'Trạm Cha 11');
      fireEvent.change(nameInput1, { target: { value: 'Nháp 6 Ô Vòng 1' } });
      selectMantineOption(typeInput1, 'Chi nhánh (BRANCH)');
      fireEvent.change(provinceInput1, { target: { value: 'Hải Phòng' } });
      fireEvent.change(cityInput1, { target: { value: 'Ngô Quyền' } });
      fireEvent.click(activeBox1); // true -> false

      const round1Draft: StationDraftSnapshot = {
        parent: 'Trạm Cha 11',
        name: 'Nháp 6 Ô Vòng 1',
        type: 'Chi nhánh (BRANCH)',
        province: 'Hải Phòng',
        city: 'Ngô Quyền',
        active: false,
      };
      expect(readStationDraft(dialog1)).toStrictEqual(round1Draft);

      const getsBeforeSave1 = getCount;
      fireEvent.click(saveBtn1);

      // R1 Milestone 1: GET pending -> all 6 edited fields intact, Save & Load latest disabled.
      const loadLatestBtn1 = await within(dialog1).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitFor(() => expect(getCount).toBe(getsBeforeSave1 + 1));
      expect(loadLatestBtn1.disabled).toBe(true);
      expect(saveBtn1.disabled).toBe(true);
      expect(readStationDraft(dialog1)).toStrictEqual(round1Draft);
      expect(nameInput1.disabled).toBe(false);

      // R1 Milestone 2: GET resolved, BEFORE clicking Load latest -> all 6 edited fields STILL intact!
      st1State = target1V2;
      act(() => reloadDeferred1.resolve([parent1, parent2, target1V2, target2V1]));
      await waitFor(() => expect(loadLatestBtn1.disabled).toBe(false));
      expect(getCount - getsBeforeSave1).toBe(1);
      expect(saveBtn1.disabled).toBe(true);
      expect(readStationDraft(dialog1)).toStrictEqual(round1Draft);

      // R1 Milestone 3: Click "Tải bản mới" -> all 6 fields replaced by target1V2 (type BRANCH->OPT, active false->true, outside-scope #99 rebuilt!).
      fireEvent.click(loadLatestBtn1);
      await waitFor(() => {
        expect(within(dialog1).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      });
      expect(parentInput1.value).toContain('#99');
      expect(dialog1.textContent).toContain(
        'Giữ nguyên lựa chọn này để không làm thay đổi trạm cha nằm ngoài phạm vi của bạn.',
      );
      expect(readStationDraft(dialog1)).toStrictEqual({
        parent: parentInput1.value,
        name: 'Trạm 1 V2 Máy Chủ',
        type: 'Đội vận hành (OPT)',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: true,
      });
      expect(saveBtn1.disabled).toBe(false);

      fireEvent.change(nameInput1, { target: { value: 'Trạm 1 V2 Đã Lưu' } });
      fireEvent.click(saveBtn1);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(putBodies[1]?.body).toStrictEqual({
        parent_id: 99,
        name: 'Trạm 1 V2 Đã Lưu',
        type: 'OPT',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: true,
        base_version: 2,
      });

      // Wait for post-save tree reload to unlock edit buttons before Round 2.
      await waitFor(() =>
        expect(
          screen.getByRole<HTMLButtonElement>('button', { name: 'Sửa trạm Trạm 2 V1' }).disabled,
        ).toBe(false),
      );

      // --- Round 2: Opposite binary directions (type OPT->BRANCH, active true->false), all 6 fields edited away from base & server ---
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm 2 V1' }));
      const dialog2 = await screen.findByRole('dialog');

      const parentInput2 = within(dialog2).getByRole<HTMLInputElement>('combobox', {
        name: /Trạm cha/,
      });
      const nameInput2 = within(dialog2).getByLabelText<HTMLInputElement>(/Tên trạm/);
      const typeInput2 = within(dialog2).getByRole<HTMLInputElement>('combobox', {
        name: /Loại trạm/,
      });
      const provinceInput2 = within(dialog2).getByLabelText<HTMLInputElement>(/^Tỉnh$/i);
      const cityInput2 = within(dialog2).getByLabelText<HTMLInputElement>(/^Thành phố$/i);
      const activeBox2 = within(dialog2).getByLabelText<HTMLInputElement>('Đang hoạt động');
      const saveBtn2 = within(dialog2).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });

      selectMantineOption(parentInput2, 'Trạm Cha 10');
      fireEvent.change(nameInput2, { target: { value: 'Nháp 6 Ô Vòng 2' } });
      selectMantineOption(typeInput2, 'Đội vận hành (OPT)');
      fireEvent.change(provinceInput2, { target: { value: 'Huế' } });
      fireEvent.change(cityInput2, { target: { value: 'Thuận Hóa' } });
      fireEvent.click(activeBox2); // false -> true

      const round2Draft: StationDraftSnapshot = {
        parent: 'Trạm Cha 10',
        name: 'Nháp 6 Ô Vòng 2',
        type: 'Đội vận hành (OPT)',
        province: 'Huế',
        city: 'Thuận Hóa',
        active: true,
      };
      expect(readStationDraft(dialog2)).toStrictEqual(round2Draft);

      const getsBeforeSave2 = getCount;
      fireEvent.click(saveBtn2);

      // R2 Milestone 1: GET pending -> all 6 edited fields intact!
      const loadLatestBtn2 = await within(dialog2).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitFor(() => expect(getCount).toBe(getsBeforeSave2 + 1));
      expect(loadLatestBtn2.disabled).toBe(true);
      expect(saveBtn2.disabled).toBe(true);
      expect(readStationDraft(dialog2)).toStrictEqual(round2Draft);

      // R2 Milestone 2: GET resolved, BEFORE click -> all 6 edited fields STILL intact!
      st2State = target2V2;
      act(() => reloadDeferred2.resolve([parent1, parent2, st1State, target2V2]));
      await waitFor(() => expect(loadLatestBtn2.disabled).toBe(false));
      expect(getCount - getsBeforeSave2).toBe(1);
      expect(readStationDraft(dialog2)).toStrictEqual(round2Draft);

      // R2 Milestone 3: Click "Tải bản mới" -> all 6 fields replaced by target2V2 (type OPT->BRANCH, active true->false!).
      fireEvent.click(loadLatestBtn2);
      await waitFor(() => {
        expect(within(dialog2).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      });
      expect(readStationDraft(dialog2)).toStrictEqual({
        parent: 'Trạm Cha 11',
        name: 'Trạm 2 V2 Máy Chủ',
        type: 'Chi nhánh (BRANCH)',
        province: 'Cần Thơ',
        city: 'Ninh Kiều',
        active: false,
      });

      fireEvent.change(nameInput2, { target: { value: 'Trạm 2 V2 Đã Lưu' } });
      fireEvent.click(saveBtn2);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(putBodies[3]?.body).toStrictEqual({
        parent_id: 11,
        name: 'Trạm 2 V2 Đã Lưu',
        type: 'BRANCH',
        province: 'Cần Thơ',
        city: 'Ninh Kiều',
        active: false,
        base_version: 2,
      });
      expect(recorder.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
      recorder.stop();
    });

    it('T10-13c (M6 double conflict): consecutive STALE_VERSION v1 -> 409 -> load v2 -> edit -> 409 -> load v3 -> save sends base_version 3 on the same modal open', async () => {
      queryClient.setQueryDefaults(['org', 'listStations'], { staleTime: 60_000 });
      const parent1 = makeStation({ id: 10, parent_id: null, name: 'Trạm Cha 10', version: 1 });
      const parent2 = makeStation({ id: 11, parent_id: null, name: 'Trạm Cha 11', version: 1 });
      const targetV1 = makeStation({
        id: 20,
        parent_id: 10,
        name: 'Trạm Chuỗi V1',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Ba Đình',
        active: true,
        version: 1,
      });
      const targetV2 = makeStation({
        id: 20,
        parent_id: 99,
        name: 'Trạm Chuỗi V2 Máy Chủ',
        type: 'BRANCH',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: false,
        version: 2,
      });
      const targetV3 = makeStation({
        id: 20,
        parent_id: 10,
        name: 'Trạm Chuỗi V3 Máy Chủ',
        type: 'OPT',
        province: 'Cần Thơ',
        city: 'Ninh Kiều',
        active: true,
        version: 3,
      });

      const reloadDeferred1 = createDeferred<StationDto[]>();
      const reloadDeferred2 = createDeferred<StationDto[]>();
      let getCount = 0;
      const putBodies: Array<Record<string, unknown>> = [];

      server.use(
        mswHttp.get('*/api/v1/me', () =>
          HttpResponse.json(makeMe({ stations: { all: false, ids: [10, 11, 20] } })),
        ),
        mswHttp.get('*/api/v1/stations', () => {
          getCount += 1;
          if (getCount === 1) return HttpResponse.json([parent1, parent2, targetV1]);
          if (getCount === 2) {
            return reloadDeferred1.promise.then((list) => HttpResponse.json(list));
          }
          if (getCount === 3) {
            return reloadDeferred2.promise.then((list) => HttpResponse.json(list));
          }
          return HttpResponse.json([parent1, parent2, { ...targetV3, version: 4 }]);
        }),
        mswHttp.put('*/api/v1/stations/20', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBodies.push(body);
          if (putBodies.length === 1) {
            return HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
              { status: 409 },
            );
          }
          if (putBodies.length === 2) {
            return HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 3 } },
              { status: 409 },
            );
          }
          return HttpResponse.json({ ...targetV3, name: String(body['name']), version: 4 });
        }),
      );

      renderPage();
      await screen.findByText('Trạm Chuỗi V1');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Chuỗi V1' }));
      const dialog = await screen.findByRole('dialog');

      const parentInput = within(dialog).getByRole<HTMLInputElement>('combobox', {
        name: /Trạm cha/,
      });
      const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/);
      const provinceInput = within(dialog).getByLabelText<HTMLInputElement>(/^Tỉnh$/i);
      const cityInput = within(dialog).getByLabelText<HTMLInputElement>(/^Thành phố$/i);
      const saveBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });

      // Conflict #1: v1 (parent 10, OPT, active true) -> draft1 (parent 11, OPT, active true) -> PUT v1 -> 409 -> load v2 (parent 99, BRANCH, active false).
      selectMantineOption(parentInput, 'Trạm Cha 11');
      fireEvent.change(nameInput, { target: { value: 'Nháp Trạm Lần 1' } });
      fireEvent.change(provinceInput, { target: { value: 'Hải Phòng' } });
      fireEvent.change(cityInput, { target: { value: 'Ngô Quyền' } });
      const draft1: StationDraftSnapshot = {
        parent: 'Trạm Cha 11',
        name: 'Nháp Trạm Lần 1',
        type: 'Đội vận hành (OPT)',
        province: 'Hải Phòng',
        city: 'Ngô Quyền',
        active: true,
      };
      expect(readStationDraft(dialog)).toStrictEqual(draft1);

      fireEvent.click(saveBtn);
      const loadBtn1 = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expect(readStationDraft(dialog)).toStrictEqual(draft1);

      act(() => reloadDeferred1.resolve([parent1, parent2, targetV2]));
      await waitFor(() => expect(loadBtn1.disabled).toBe(false));
      fireEvent.click(loadBtn1);
      await waitFor(() => {
        expect(within(dialog).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      });
      expect(parentInput.value).toContain('#99');
      expect(readStationDraft(dialog)).toStrictEqual({
        parent: parentInput.value,
        name: 'Trạm Chuỗi V2 Máy Chủ',
        type: 'Chi nhánh (BRANCH)',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: false,
      });

      // Conflict #2 on SAME modal open: edit v2 -> draft2 (parent 11, BRANCH, active false) -> PUT v2 -> 409 -> load v3 (parent 10, OPT, active true).
      selectMantineOption(parentInput, 'Trạm Cha 11');
      fireEvent.change(nameInput, { target: { value: 'Nháp Trạm Lần 2' } });
      fireEvent.change(provinceInput, { target: { value: 'Quảng Ninh' } });
      fireEvent.change(cityInput, { target: { value: 'Hạ Long' } });
      const draft2: StationDraftSnapshot = {
        parent: 'Trạm Cha 11',
        name: 'Nháp Trạm Lần 2',
        type: 'Chi nhánh (BRANCH)',
        province: 'Quảng Ninh',
        city: 'Hạ Long',
        active: false,
      };
      expect(readStationDraft(dialog)).toStrictEqual(draft2);

      fireEvent.click(saveBtn);
      const loadBtn2 = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      expect(readStationDraft(dialog)).toStrictEqual(draft2);

      act(() => reloadDeferred2.resolve([parent1, parent2, targetV3]));
      await waitFor(() => expect(loadBtn2.disabled).toBe(false));
      fireEvent.click(loadBtn2);
      await waitFor(() => {
        expect(within(dialog).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      });
      expect(readStationDraft(dialog)).toStrictEqual({
        parent: 'Trạm Cha 10',
        name: 'Trạm Chuỗi V3 Máy Chủ',
        type: 'Đội vận hành (OPT)',
        province: 'Cần Thơ',
        city: 'Ninh Kiều',
        active: true,
      });

      // Final Save sends base_version: 3 and full v3 payload!
      fireEvent.change(nameInput, { target: { value: 'Trạm Chuỗi V3 Đã Lưu' } });
      fireEvent.click(saveBtn);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      expect(putBodies).toStrictEqual([
        {
          parent_id: 11,
          name: 'Nháp Trạm Lần 1',
          type: 'OPT',
          province: 'Hải Phòng',
          city: 'Ngô Quyền',
          active: true,
          base_version: 1,
        },
        {
          parent_id: 11,
          name: 'Nháp Trạm Lần 2',
          type: 'BRANCH',
          province: 'Quảng Ninh',
          city: 'Hạ Long',
          active: false,
          base_version: 2,
        },
        {
          parent_id: 10,
          name: 'Trạm Chuỗi V3 Đã Lưu',
          type: 'OPT',
          province: 'Cần Thơ',
          city: 'Ninh Kiều',
          active: true,
          base_version: 3,
        },
      ]);
    });

    it('T10-13b (M6 field error): Load latest clears visible nameRequiredError in StationFormModal', async () => {
      const stV1 = makeStation({ id: 20, parent_id: null, name: 'Trạm Lỗi Ô', version: 1 });
      const stV2 = makeStation({
        id: 20,
        parent_id: null,
        name: 'Trạm Bản Mới',
        type: 'BRANCH',
        province: 'Huế',
        city: 'Huế',
        active: false,
        version: 2,
      });

      const makeUi = (conflict: StationFormModalProps['conflict']) => (
        <MantineProvider env="test" theme={vpmTheme}>
          <StationFormModal
            opened
            target={{ kind: 'edit', station: stV1, openSeq: 1 }}
            stations={[stV1]}
            canSelectRoot
            isSubmitting={false}
            submitError={null}
            conflict={conflict}
            onLatestLoaded={() => {}}
            onClose={() => {}}
            onSubmit={() => {}}
          />
        </MantineProvider>
      );

      const view = render(makeUi(null));
      const dialog = await screen.findByRole('dialog');
      const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/);
      fireEvent.change(nameInput, { target: { value: '   ' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      expect(dialog.textContent).toContain('Vui lòng nhập tên trạm.');

      view.rerender(makeUi({ status: 'ready', record: stV2, reload: () => {} }));
      expect(dialog.textContent).toContain('Vui lòng nhập tên trạm.');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Tải bản mới' }));
      await waitFor(() => {
        expect(dialog.textContent).not.toContain('Vui lòng nhập tên trạm.');
      });
      expect(nameInput.value).toBe('Trạm Bản Mới');
    });

    it.each([
      { staleTime: 0, label: 'default staleTime 0' },
      { staleTime: 60_000, label: 'staleTime 60s' },
    ])(
      'M4 (Stations, $label): cancels in-flight pre-write GET on STALE_VERSION and fires exactly 1 fresh GET; normal save and 500 error release isHandlingWrite cleanly',
      async ({ staleTime }) => {
        queryClient.setQueryDefaults(['org', 'listStations'], { staleTime });
        const stV1 = makeStation({ id: 20, parent_id: null, name: 'Trạm M4 V1', version: 1 });
        const stV2 = makeStation({ id: 20, parent_id: null, name: 'Trạm M4 V2', version: 2 });

        let getCount = 0;
        let stalePreWriteAborted = false;
        const stalePreWriteGet = createDeferred<StationDto[]>();
        const freshConflictGet = createDeferred<StationDto[]>();
        const putDeferred = createDeferred<Response>();
        let putMode: 'deferred409' | '500' | 'ok' = 'deferred409';
        const requests: Array<{ method: string; path: string }> = [];

        server.use(
          mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
          mswHttp.get('*/api/v1/stations', ({ request }) => {
            requests.push({ method: 'GET', path: '/stations' });
            getCount += 1;
            if (getCount === 1) {
              return HttpResponse.json([stV1]);
            }
            if (getCount === 2) {
              request.signal.addEventListener('abort', () => {
                stalePreWriteAborted = true;
              });
              return stalePreWriteGet.promise.then((list) => HttpResponse.json(list));
            }
            if (getCount === 3) {
              return freshConflictGet.promise.then((list) => HttpResponse.json(list));
            }
            return HttpResponse.json([stV2]);
          }),
          mswHttp.put('*/api/v1/stations/20', () => {
            requests.push({ method: 'PUT', path: '/stations/20' });
            if (putMode === 'deferred409') {
              return putDeferred.promise;
            }
            if (putMode === '500') {
              return HttpResponse.json(
                { code: 'INTERNAL_ERROR', message: 'boom' },
                { status: 500 },
              );
            }
            return HttpResponse.json({ ...stV2, name: 'Trạm M4 Đã Lưu', version: 3 });
          }),
        );

        renderPage();
        await screen.findByText('Trạm M4 V1');

        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm M4 V1' }));
        const dialog = await screen.findByRole('dialog');

        // Start a pre-write background GET (#2, returning stale v1) BEFORE clicking Save!
        act(() => {
          void queryClient.refetchQueries({ queryKey: ['org', 'listStations'] });
        });
        await waitFor(() => expect(getCount).toBe(2));

        // Click Save -> PUT starts while stale pre-write GET #2 is still in flight.
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await waitFor(() => expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(1));
        const getsAtPutReturn = getCount;

        // Resolve PUT with 409 STALE_VERSION -> cancels stale GET #2 and fires EXACTLY 1 fresh GET (#3)!
        act(() => {
          putDeferred.resolve(
            HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
              { status: 409 },
            ),
          );
        });

        const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitFor(() => expect(getCount).toBe(getsAtPutReturn + 1));
        expect(stalePreWriteAborted).toBe(true);
        expect(loadBtn.disabled).toBe(true);

        // Resolving stale pre-write GET #2 late with v1 MUST NOT enable Load latest or win!
        await act(async () => {
          stalePreWriteGet.resolve([stV1]);
          await Promise.resolve();
        });
        expect(loadBtn.disabled).toBe(true);
        expect(getCount - getsAtPutReturn).toBe(1);

        // Resolving fresh GET #3 with v2 enables Load latest and loads v2, total fresh GETs = 1!
        act(() => freshConflictGet.resolve([stV2]));
        await waitFor(() => expect(loadBtn.disabled).toBe(false));
        expect(getCount - getsAtPutReturn).toBe(1);

        fireEvent.click(loadBtn);
        await waitFor(() =>
          expect(within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/).value).toBe(
            'Trạm M4 V2',
          ),
        );

        // Round 2 (NO pre-write GET in flight): pauses cancelQueries via createDeferred so React
        // commits syncState=idle before invalidateQueries; proves isHandlingWrite keeps treeQuery
        // disabled across that window so default staleTime=0 fires 1 GET, not 2!
        const origCancelQueries = queryClient.cancelQueries.bind(queryClient);
        const cancelReached = createDeferred<void>();
        const cancelRelease = createDeferred<void>();
        const yieldCancelSpy = vi
          .spyOn(queryClient, 'cancelQueries')
          .mockImplementationOnce(async (filters, options) => {
            cancelReached.resolve();
            await cancelRelease.promise;
            return origCancelQueries(filters, options);
          });
        const putDeferred2 = createDeferred<Response>();
        const freshConflictGet2 = createDeferred<StationDto[]>();
        let round2GetSeen = false;
        server.use(
          mswHttp.get('*/api/v1/stations', () => {
            requests.push({ method: 'GET', path: '/stations' });
            getCount += 1;
            if (!round2GetSeen) {
              round2GetSeen = true;
              return freshConflictGet2.promise.then((list) => HttpResponse.json(list));
            }
            return HttpResponse.json([{ ...stV2, version: 3 }]);
          }),
          mswHttp.put('*/api/v1/stations/20', () => {
            requests.push({ method: 'PUT', path: '/stations/20' });
            if (putMode === 'deferred409') {
              return putDeferred2.promise;
            }
            if (putMode === '500') {
              return HttpResponse.json(
                { code: 'INTERNAL_ERROR', message: 'boom' },
                { status: 500 },
              );
            }
            return HttpResponse.json({ ...stV2, name: 'Trạm M4 Đã Lưu', version: 4 });
          }),
        );
        const getsBeforeRound2 = getCount;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await waitFor(() => expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(2));
        await act(async () => {
          putDeferred2.resolve(
            HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 3 } },
              { status: 409 },
            ),
          );
          await cancelReached.promise;
        });
        await act(async () => {
          cancelRelease.resolve();
          await Promise.resolve();
        });
        const loadBtn2 = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitFor(() => expect(getCount).toBe(getsBeforeRound2 + 1));
        await act(async () => {
          freshConflictGet2.resolve([{ ...stV2, name: 'Trạm M4 V3', version: 3 }]);
          await Promise.resolve();
        });
        await waitFor(() => expect(loadBtn2.disabled).toBe(false));
        expect(getCount - getsBeforeRound2).toBe(1);
        yieldCancelSpy.mockRestore();
        fireEvent.click(loadBtn2);
        await waitFor(() =>
          expect(within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/).value).toBe(
            'Trạm M4 V3',
          ),
        );

        // Regular 500 error releases isHandlingWrite in finally so treeQuery stays enabled and can reload!
        putMode = '500';
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await waitFor(() => expect(within(dialog).getByRole('alert')).toBeTruthy());
        const getsBeforeAfterErrorRefetch = getCount;
        act(() => {
          void queryClient.invalidateQueries({ queryKey: ['org', 'listStations'] });
        });
        await waitFor(() => expect(getCount).toBeGreaterThan(getsBeforeAfterErrorRefetch));

        // Successful save closes modal and triggers exactly 1 post-save tree reload GET!
        putMode = 'ok';
        const getsBeforeOkSave = getCount;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await waitFor(() => {
          expect(getCount).toBe(getsBeforeOkSave + 1);
          expect(queryClient.isFetching({ queryKey: ['org', 'listStations'] })).toBe(0);
        });
        expect(getCount).toBe(getsBeforeOkSave + 1);
      },
    );

    it('M4 (Stations duplicate submit): invoking onSubmit twice while PUT #1 is pending with delayed cancelQueries at staleTime 0 sends 1 PUT and 1 fresh GET', async () => {
      queryClient.setQueryDefaults(['org', 'listStations'], { staleTime: 0 });
      const stV1 = makeStation({ id: 20, parent_id: null, name: 'Trạm M4 Dup V1', version: 1 });
      const stV2 = makeStation({ id: 20, parent_id: null, name: 'Trạm M4 Dup V2', version: 2 });

      const recorder = recordAllHttpRequests();
      const putDeferred = createDeferred<Response>();
      const freshGetDeferred = createDeferred<StationDto[]>();
      let getCount = 0;

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          getCount += 1;
          if (getCount === 1) {
            return HttpResponse.json([stV1]);
          }
          return freshGetDeferred.promise.then((list) => HttpResponse.json(list));
        }),
        mswHttp.put('*/api/v1/stations/20', () => putDeferred.promise),
      );

      renderPage();
      await screen.findByText('Trạm M4 Dup V1');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm M4 Dup V1' }));
      const dialog = await screen.findByRole('dialog');

      const submit = stationModalSpyState.latestProps!.onSubmit;
      const openSeq = stationModalSpyState.latestProps!.target!.openSeq;
      const payload = {
        kind: 'edit' as const,
        openSeq,
        id: stV1.id,
        input: {
          parent_id: null,
          name: 'Nháp M4 Dup',
          type: 'OPT' as const,
          province: stV1.province,
          city: stV1.city,
          active: true,
          base_version: 1,
        },
      };

      const origCancelQueries = queryClient.cancelQueries.bind(queryClient);
      const cancelReached = createDeferred<void>();
      const cancelRelease = createDeferred<void>();
      const cancelSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementationOnce(async (filters, options) => {
          cancelReached.resolve();
          await cancelRelease.promise;
          return origCancelQueries(filters, options);
        });

      const reqBefore = recorder.requests.length;
      const p1 = submit(payload);
      const p2 = submit(payload);
      await act(async () => {
        await p2;
      });
      await waitFor(() =>
        expect(recorder.requests.slice(reqBefore).filter((r) => r.method === 'PUT')).toHaveLength(
          1,
        ),
      );

      await act(async () => {
        putDeferred.resolve(
          HttpResponse.json(
            { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
            { status: 409 },
          ),
        );
        await cancelReached.promise;
      });
      // While cancelQueries is paused, treeQueryEnabled MUST STILL be false -> 0 fresh GET yet!
      expect(getCount).toBe(1);

      await act(async () => {
        cancelRelease.resolve();
        await p1;
      });
      await waitFor(() => expect(getCount).toBe(2));
      act(() => freshGetDeferred.resolve([stV2]));
      const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitFor(() => expect(loadBtn.disabled).toBe(false));

      expect(recorder.requests.slice(reqBefore)).toStrictEqual([
        { method: 'PUT', path: '/stations/20' },
        { method: 'GET', path: '/stations' },
      ]);
      cancelSpy.mockRestore();
      recorder.stop();
    });

    it('M4 (Stations write lock across modals): A 409 holding cancelQueries disables Save on newly opened B until released, then clicking Save sends exact 1 PUT for B', async () => {
      const stA = makeStation({
        id: 20,
        parent_id: null,
        name: 'Trạm A Khóa M4',
        version: 1,
      });
      const stB = makeStation({
        id: 21,
        parent_id: null,
        name: 'Trạm B Mở Mới M4',
        version: 1,
      });

      const recorder = recordAllHttpRequests();
      const putBPayloads: Array<Record<string, unknown>> = [];
      let putACount = 0;

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json([stA, stB])),
        mswHttp.put('*/api/v1/stations/20', () => {
          putACount += 1;
          return HttpResponse.json(
            { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
            { status: 409 },
          );
        }),
        mswHttp.put('*/api/v1/stations/21', async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          putBPayloads.push(body);
          return HttpResponse.json({ ...stB, name: String(body['name']), version: 2 });
        }),
      );

      renderPage();
      await screen.findByText('Trạm A Khóa M4');

      const origCancelQueries = queryClient.cancelQueries.bind(queryClient);
      const cancelReached = createDeferred<void>();
      const cancelRelease = createDeferred<void>();
      const cancelSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementationOnce(async (filters, options) => {
          cancelReached.resolve();
          await cancelRelease.promise;
          return origCancelQueries(filters, options);
        });

      // Open A, click Save -> 409 -> pause inside cancelQueries while handlingWriteRef is still held.
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A Khóa M4' }));
      const dialogA = await screen.findByRole('dialog');
      fireEvent.click(within(dialogA).getByRole('button', { name: 'Lưu' }));
      await cancelReached.promise;
      expect(putACount).toBe(1);

      // Close A and open B BEFORE cancelQueries resolves -> B's Save MUST be disabled!
      fireEvent.click(within(dialogA).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm B Mở Mới M4' }));
      const dialogB = await screen.findByRole('dialog');
      const saveBtnB = within(dialogB).getByRole<HTMLButtonElement>('button', { name: 'Lưu' });
      expect(saveBtnB.disabled).toBe(true);

      // Clicking Save while locked sends 0 PUT for B.
      fireEvent.click(saveBtnB);
      expect(putBPayloads).toHaveLength(0);

      // Release cancelQueries -> Save on B unlocks -> click Save sends exact 1 PUT for B!
      await act(async () => {
        cancelRelease.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(saveBtnB.disabled).toBe(false));

      fireEvent.change(within(dialogB).getByLabelText<HTMLInputElement>(/Tên trạm/), {
        target: { value: 'Trạm B Đã Lưu M4' },
      });
      const reqBeforeSaveB = recorder.requests.length;
      fireEvent.click(saveBtnB);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      expect(putBPayloads).toStrictEqual([
        {
          parent_id: null,
          name: 'Trạm B Đã Lưu M4',
          type: 'OPT',
          province: stB.province,
          city: stB.city,
          active: true,
          base_version: 1,
        },
      ]);
      expect(
        recorder.requests.slice(reqBeforeSaveB).filter((r) => r.method === 'PUT'),
      ).toStrictEqual([{ method: 'PUT', path: '/stations/21' }]);

      cancelSpy.mockRestore();
      recorder.stop();
    });

    it.each([
      {
        label: 'missing version',
        corrupt: (s: StationDto) => {
          const c = { ...s } as Record<string, unknown>;
          delete c['version'];
          return c as unknown as StationDto;
        },
      },
      { label: 'version 0', corrupt: (s: StationDto) => ({ ...s, version: 0 }) },
      { label: 'version 1.5', corrupt: (s: StationDto) => ({ ...s, version: 1.5 }) },
      {
        label: 'missing province key',
        corrupt: (s: StationDto) => {
          const c = { ...s } as Record<string, unknown>;
          delete c['province'];
          return c as unknown as StationDto;
        },
      },
      {
        label: 'missing city key',
        corrupt: (s: StationDto) => {
          const c = { ...s } as Record<string, unknown>;
          delete c['city'];
          return c as unknown as StationDto;
        },
      },
      {
        label: 'non-string province',
        corrupt: (s: StationDto) => ({ ...s, province: 123 as unknown as string }),
      },
      {
        label: 'non-string city',
        corrupt: (s: StationDto) => ({ ...s, city: 123 as unknown as string }),
      },
    ])(
      'M3/B3 (Stations): unusable StationDto ($label) is failed on conflict reload and shows list alert with Reload (1 GET) -> good record clears alert & opens edit, 0 extra PUT',
      async ({ corrupt }) => {
        const otherGood = makeStation({
          id: 21,
          parent_id: null,
          name: 'Trạm Tốt Khác',
          version: 1,
        });
        const goodV1 = makeStation({
          id: 20,
          parent_id: null,
          name: 'Trạm Đủ Trường',
          province: 'Hà Nội',
          city: 'Ba Đình',
          version: 1,
        });
        const badV2 = corrupt(
          makeStation({
            id: 20,
            parent_id: null,
            name: 'Trạm Thiếu Trường',
            province: 'Đà Nẵng',
            city: 'Hải Châu',
            version: 2,
          }),
        );
        const goodV2 = makeStation({
          id: 20,
          parent_id: null,
          name: 'Trạm Bản 2 Đủ',
          province: null,
          city: null,
          version: 2,
        });

        let mode: 'good1' | 'bad2' | 'good2' = 'good1';
        const recorder = recordAllHttpRequests();

        server.use(
          mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
          mswHttp.get('*/api/v1/stations', () => {
            if (mode === 'good1') return HttpResponse.json([goodV1, otherGood]);
            if (mode === 'bad2') return HttpResponse.json([badV2, otherGood]);
            return HttpResponse.json([goodV2, otherGood]);
          }),
          mswHttp.put('*/api/v1/stations/20', () => {
            return HttpResponse.json(
              { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
              { status: 409 },
            );
          }),
        );

        renderPage();
        await screen.findByText('Trạm Đủ Trường');
        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Đủ Trường' }));
        const dialog = await screen.findByRole('dialog');
        const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/);
        fireEvent.change(nameInput, { target: { value: 'Nháp Trạm Giữ Nguyên' } });

        mode = 'bad2';
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

        const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
        expect(within(dialog).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
        expect(
          within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled,
        ).toBe(true);
        expect(nameInput.value).toBe('Nháp Trạm Giữ Nguyên');

        // Reload with usable goodV2 (province: null, city: null are valid!) -> Load latest appears, exact 1 GET, 0 PUT!
        const reqBeforeReload = recorder.requests.length;
        mode = 'good2';
        fireEvent.click(reloadBtn);
        const loadBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
          name: 'Tải bản mới',
        });
        await waitFor(() => expect(loadBtn.disabled).toBe(false));
        expect(recorder.requests.slice(reqBeforeReload)).toStrictEqual([
          { method: 'GET', path: '/stations' },
        ]);

        // Close, switch list to badV2 -> clicking Edit must NOT open modal, MUST show list alert with latestFailed & Reload!
        fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        mode = 'bad2';
        act(() => {
          void queryClient.invalidateQueries({ queryKey: ['org', 'listStations'] });
        });
        await screen.findByText('Trạm Thiếu Trường');

        const reqBeforeBadClick = recorder.requests.length;
        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Thiếu Trường' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        const listAlert = await screen.findByRole('alert');
        expect(listAlert.textContent).toContain('Chưa tải được bản mới.');
        expect(recorder.requests.slice(reqBeforeBadClick)).toStrictEqual([]);

        // Opening another usable modal clears the list alert.
        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Tốt Khác' }));
        const otherDialog = await screen.findByRole('dialog');
        expect(screen.queryByText('Chưa tải được bản mới.')).toBeNull();
        fireEvent.click(within(otherDialog).getByRole('button', { name: 'Hủy' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        // Trigger alert again on badV2, click Reload -> exact 1 GET /stations, alert clears, Edit opens goodV2, 0 extra PUT!
        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Thiếu Trường' }));
        const listAlert2 = await screen.findByRole('alert');
        const listReloadBtn = within(listAlert2).getByRole('button', { name: 'Tải lại' });

        const reqBeforeListReload = recorder.requests.length;
        mode = 'good2';
        fireEvent.click(listReloadBtn);
        await screen.findByText('Trạm Bản 2 Đủ');
        await waitFor(() => expect(screen.queryByText('Chưa tải được bản mới.')).toBeNull());
        expect(recorder.requests.slice(reqBeforeListReload)).toStrictEqual([
          { method: 'GET', path: '/stations' },
        ]);

        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Bản 2 Đủ' }));
        const recoveredDialog = await screen.findByRole('dialog');
        expect(within(recoveredDialog).getByLabelText<HTMLInputElement>(/Tên trạm/).value).toBe(
          'Trạm Bản 2 Đủ',
        );
        expect(recorder.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
        recorder.stop();
      },
    );

    it('T10-14 (M10 Stations): GET 500 keeps full 6-field draft & disables Save with GET-only Reload (0 POST/PUT); missing keeps full 6-field draft & offers only Close', async () => {
      const stParent = makeStation({ id: 10, parent_id: null, name: 'Trạm Cha T14', version: 1 });
      const stA = makeStation({
        id: 1,
        parent_id: null,
        name: 'Trạm A T14',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Ba Đình',
        active: true,
        version: 1,
      });
      const stB = makeStation({ id: 2, parent_id: null, name: 'Trạm B T14', version: 1 });
      let getMode: 'normal' | 'fail500' | 'missingA' = 'normal';
      const recorder = recordAllHttpRequests();

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          if (getMode === 'fail500') {
            return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 });
          }
          if (getMode === 'missingA') {
            return HttpResponse.json([stParent, stB]);
          }
          return HttpResponse.json([stParent, stA, stB]);
        }),
        mswHttp.put('*/api/v1/stations/1', () => {
          return HttpResponse.json(
            { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
            { status: 409 },
          );
        }),
      );

      renderPage();
      await screen.findByText('Trạm A T14');

      // 1. GET fails with 500 -> full 6-field draft kept, Save disabled, Reload sends ONLY GET /stations (0 POST/PUT).
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T14' }));
      let dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm cha/ }),
        'Trạm Cha T14',
      );
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/), {
        target: { value: 'Nháp Trạm 500' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Loại trạm/ }),
        'Chi nhánh (BRANCH)',
      );
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/^Tỉnh$/i), {
        target: { value: 'Hải Phòng' },
      });
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/^Thành phố$/i), {
        target: { value: 'Ngô Quyền' },
      });
      fireEvent.click(within(dialog).getByLabelText<HTMLInputElement>('Đang hoạt động'));

      const draft500: StationDraftSnapshot = {
        parent: 'Trạm Cha T14',
        name: 'Nháp Trạm 500',
        type: 'Chi nhánh (BRANCH)',
        province: 'Hải Phòng',
        city: 'Ngô Quyền',
        active: false,
      };

      const reqBeforeSave500 = recorder.requests.length;
      getMode = 'fail500';
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
      expect(readStationDraft(dialog)).toStrictEqual(draft500);
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
      expect(recorder.requests.slice(reqBeforeSave500)).toStrictEqual([
        { method: 'PUT', path: '/stations/1' },
        { method: 'GET', path: '/stations' },
      ]);

      const reqBeforeReload = recorder.requests.length;
      getMode = 'normal';
      fireEvent.click(reloadBtn);

      await within(dialog).findByRole('button', { name: 'Tải bản mới' });
      expect(recorder.requests.slice(reqBeforeReload)).toStrictEqual([
        { method: 'GET', path: '/stations' },
      ]);
      expect(readStationDraft(dialog)).toStrictEqual(draft500);

      // 2. Missing station -> full 6-field draft kept, Save disabled, NO Reload & NO Load latest, only Close works.
      fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T14' }));
      dialog = await screen.findByRole('dialog');
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Trạm cha/ }),
        'Trạm Cha T14',
      );
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/), {
        target: { value: 'Nháp Trạm Mất' },
      });
      selectMantineOption(
        within(dialog).getByRole('combobox', { name: /Loại trạm/ }),
        'Chi nhánh (BRANCH)',
      );
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/^Tỉnh$/i), {
        target: { value: 'Đà Nẵng' },
      });
      fireEvent.change(within(dialog).getByLabelText<HTMLInputElement>(/^Thành phố$/i), {
        target: { value: 'Hải Châu' },
      });
      fireEvent.click(within(dialog).getByLabelText<HTMLInputElement>('Đang hoạt động'));

      const draftMissing: StationDraftSnapshot = {
        parent: 'Trạm Cha T14',
        name: 'Nháp Trạm Mất',
        type: 'Chi nhánh (BRANCH)',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: false,
      };

      const reqBeforeSaveMissing = recorder.requests.length;
      getMode = 'missingA';
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(dialog.textContent).toContain('Bản ghi này không còn trong danh sách đang xem.');
      });
      expect(readStationDraft(dialog)).toStrictEqual(draftMissing);
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
      expect(within(dialog).queryByRole('button', { name: 'Tải lại' })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Hủy' })).toBeNull();
      expect(recorder.requests.slice(reqBeforeSaveMissing)).toStrictEqual([
        { method: 'PUT', path: '/stations/1' },
        { method: 'GET', path: '/stations' },
      ]);
      const closeBtns = within(dialog).getAllByRole('button', { name: 'Đóng' });
      expect(closeBtns.length).toBeGreaterThanOrEqual(2);
      const reqBeforeClose = recorder.requests.length;
      fireEvent.click(closeBtns[closeBtns.length - 1]!);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(recorder.requests.slice(reqBeforeClose)).toStrictEqual([]);
      recorder.stop();
    });

    it('T10-17 (M14 Stations): late responses from previous openSeq on SAME station A and stale onLatestLoaded from A do not touch open modal B/reopened A', async () => {
      // Note: In the live UI, StationsPage locks actionsLocked while syncState.phase === 'writing'
      // and StationFormModal blocks onClose while isSubmitting. We spy useStationMutations so the
      // page's openSeq guard can be exercised directly across closing and reopening the SAME station A.
      const stA = makeStation({
        id: 1,
        parent_id: null,
        name: 'Trạm A T17',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Hoàn Kiếm',
        active: true,
        version: 1,
      });
      const stParent = makeStation({ id: 2, parent_id: null, name: 'Trạm Cha T17', version: 1 });

      const deferreds: Array<
        ReturnType<typeof createDeferred<stationMutationsModule.StationWriteResult>>
      > = [];
      vi.spyOn(stationMutationsModule, 'useStationMutations').mockReturnValue({
        isSaving: false,
        isRetryingSession: false,
        syncState: { phase: 'idle' },
        create: vi.fn(),
        update: vi.fn(() => {
          const d = createDeferred<stationMutationsModule.StationWriteResult>();
          deferreds.push(d);
          return d.promise;
        }),
        retrySessionRefresh: vi.fn(),
        acknowledgeTreeReloaded: vi.fn(),
      });

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => HttpResponse.json([stA, stParent])),
      );

      const pageRender = renderPage();
      await screen.findByText('Trạm A T17');

      const outcomes: Array<{
        label: string;
        result: stationMutationsModule.StationWriteResult;
        expectSavedNotice: boolean;
      }> = [
        {
          label: 'regular error',
          result: { status: 'error', error: new Error('network failed') },
          expectSavedNotice: false,
        },
        {
          label: 'STALE_VERSION',
          result: {
            status: 'error',
            error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
          },
          expectSavedNotice: false,
        },
        {
          label: 'succeeded',
          result: {
            status: 'succeeded',
            station: { ...stA, name: 'Trạm A Đã Lưu Cũ', version: 2 },
          },
          expectSavedNotice: true,
        },
      ];

      for (const item of outcomes) {
        // Open A (openSeq N), submit -> promise held.
        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
        let dialog = await screen.findByRole('dialog');
        const beforeLoopUpdates = deferreds.length;
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        const pending = takeSingleNewDeferred(deferreds, beforeLoopUpdates, `T10-17 ${item.label}`);

        // Close A and immediately reopen the SAME station A (openSeq N + 2).
        fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

        fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
        dialog = await screen.findByRole('dialog');

        // Modify all 6 fields in the reopened modal.
        const parentInput = within(dialog).getByRole<HTMLInputElement>('combobox', {
          name: /Trạm cha/,
        });
        const nameInput = within(dialog).getByLabelText<HTMLInputElement>(/Tên trạm/);
        const typeInput = within(dialog).getByRole<HTMLInputElement>('combobox', {
          name: /Loại trạm/,
        });
        const provinceInput = within(dialog).getByLabelText<HTMLInputElement>(/^Tỉnh$/i);
        const cityInput = within(dialog).getByLabelText<HTMLInputElement>(/^Thành phố$/i);
        const activeBox = within(dialog).getByLabelText<HTMLInputElement>('Đang hoạt động');

        selectMantineOption(parentInput, 'Trạm Cha T17');
        fireEvent.change(nameInput, { target: { value: `Nháp Mới ${item.label}` } });
        selectMantineOption(typeInput, 'Chi nhánh (BRANCH)');
        fireEvent.change(provinceInput, { target: { value: 'Nghệ An' } });
        fireEvent.change(cityInput, { target: { value: 'Vinh' } });
        fireEvent.click(activeBox);

        // Settle the old request from the closed modal.
        await act(async () => {
          pending.resolve(item.result);
          await pending.promise;
        });

        // Reopened modal must stay open with all 6 edited fields, no error, no conflict alert.
        expect(screen.getByRole('dialog')).toBeTruthy();
        expect(parentInput.value).toBe('Trạm Cha T17');
        expect(nameInput.value).toBe(`Nháp Mới ${item.label}`);
        expect(typeInput.value).toBe('Chi nhánh (BRANCH)');
        expect(provinceInput.value).toBe('Nghệ An');
        expect(cityInput.value).toBe('Vinh');
        expect(activeBox.checked).toBe(false);
        expect(within(dialog).queryByRole('alert')).toBeNull();
        expect(within(dialog).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();

        if (item.expectSavedNotice) {
          expect(screen.getByText('Đã lưu trạm "Trạm A Đã Lưu Cũ".')).toBeTruthy();
        }

        fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      }

      // Also verify closing A and opening a DIFFERENT station B ignores late STALE_VERSION from A (T10-14).
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
      let dialogDiff = await screen.findByRole('dialog');
      const beforeDiffUpdates = deferreds.length;
      fireEvent.click(within(dialogDiff).getByRole('button', { name: 'Lưu' }));
      const pendingDiff = takeSingleNewDeferred(deferreds, beforeDiffUpdates, 'T10-17 diff B');
      fireEvent.click(within(dialogDiff).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Cha T17' }));
      dialogDiff = await screen.findByRole('dialog');
      await act(async () => {
        pendingDiff.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingDiff.promise;
      });
      expect(within(dialogDiff).getByLabelText<HTMLInputElement>(/Tên trạm/).value).toBe(
        'Trạm Cha T17',
      );
      expect(within(dialogDiff).queryByRole('alert')).toBeNull();
      expect(within(dialogDiff).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();

      // M14: Capture onLatestLoaded from modal B (different id) AND from an earlier openSeq of SAME station A,
      // then open A in conflict and invoke both stale callbacks -> A stays in conflict!
      const staleOnLatestLoadedFromB = stationModalSpyState.latestProps!.onLatestLoaded;
      fireEvent.click(within(dialogDiff).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
      const dialogAPrev = await screen.findByRole('dialog');
      const staleOnLatestLoadedFromSameA = stationModalSpyState.latestProps!.onLatestLoaded;
      fireEvent.click(within(dialogAPrev).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
      const dialogAConflict = await screen.findByRole('dialog');
      const beforeAConflictUpdates = deferreds.length;
      fireEvent.click(within(dialogAConflict).getByRole('button', { name: 'Lưu' }));
      const pendingAConflict = takeSingleNewDeferred(
        deferreds,
        beforeAConflictUpdates,
        'T10-17 A conflict',
      );
      await act(async () => {
        pendingAConflict.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingAConflict.promise;
      });
      await within(dialogAConflict).findByRole('button', { name: 'Tải bản mới' });
      act(() => {
        staleOnLatestLoadedFromB(stParent);
        staleOnLatestLoadedFromSameA(stA);
      });
      expect(within(dialogAConflict).queryByRole('button', { name: 'Tải bản mới' })).not.toBeNull();

      // M4 Constraint 3: Closing A & opening B while await cancelQueries is pending still refreshes list without marking B in conflict!
      fireEvent.click(within(dialogAConflict).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const cancelDeferred = createDeferred<void>();
      const cancelSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementationOnce(() => cancelDeferred.promise);
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      invalidateSpy.mockClear();

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
      const dialogACancel = await screen.findByRole('dialog');
      const beforeACancelUpdates = deferreds.length;
      fireEvent.click(within(dialogACancel).getByRole('button', { name: 'Lưu' }));
      const pendingACancel = takeSingleNewDeferred(
        deferreds,
        beforeACancelUpdates,
        'T10-17 A cancel',
      );
      await act(async () => {
        pendingACancel.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingACancel.promise;
      });
      expect(cancelSpy).toHaveBeenCalledTimes(1);

      // Close A and open B BEFORE cancelQueries resolves!
      fireEvent.click(within(dialogACancel).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Cha T17' }));
      const dialogBWhileCancel = await screen.findByRole('dialog');

      await act(async () => {
        cancelDeferred.resolve();
        await Promise.resolve();
      });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['org', 'listStations'] });
      expect(within(dialogBWhileCancel).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      expect(within(dialogBWhileCancel).queryByRole('alert')).toBeNull();
      cancelSpy.mockRestore();
      invalidateSpy.mockRestore();

      pageRender.unmount();

      // M4 Constraint 3 (session change during cancelQueries): changing session scope before cancelQueries settles must NOT invalidate for old session!
      function ScopeBumpHarness() {
        const { replaceSession } = useSession();
        return (
          <>
            <button
              type="button"
              onClick={() => replaceSession(makeMe({ id: 2, stations: { all: false, ids: [1] } }))}
            >
              bump-scope-during-cancel
            </button>
            <StationsPage />
          </>
        );
      }
      const scopeRender = renderPage(<ScopeBumpHarness />);
      await screen.findByText('Trạm A T17');
      const cancelScopeDeferred = createDeferred<void>();
      const cancelScopeSpy = vi
        .spyOn(queryClient, 'cancelQueries')
        .mockImplementationOnce(() => cancelScopeDeferred.promise);
      const invalidateScopeSpy = vi.spyOn(queryClient, 'invalidateQueries');
      invalidateScopeSpy.mockClear();

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T17' }));
      const dialogScope = await screen.findByRole('dialog');
      const beforeScopeUpdates = deferreds.length;
      fireEvent.click(within(dialogScope).getByRole('button', { name: 'Lưu' }));
      const pendingScope = takeSingleNewDeferred(
        deferreds,
        beforeScopeUpdates,
        'T10-17 scope cancel',
      );
      await act(async () => {
        pendingScope.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale', { current_version: 2 }),
        });
        await pendingScope.promise;
      });
      expect(cancelScopeSpy).toHaveBeenCalledTimes(1);

      // Change session BEFORE cancelQueries resolves -> invalidateQueries must NOT be called for old session!
      fireEvent.click(screen.getByRole('button', { name: 'bump-scope-during-cancel' }));
      await act(async () => {
        cancelScopeDeferred.resolve();
        await Promise.resolve();
      });
      expect(invalidateScopeSpy).not.toHaveBeenCalledWith({ queryKey: ['org', 'listStations'] });
      cancelScopeSpy.mockRestore();
      invalidateScopeSpy.mockRestore();
      scopeRender.unmount();

      // Directly verify getTargetKey includes openSeq so switching openSeq on the SAME station id remounts draft.
      const { rerender, unmount } = render(
        <MantineProvider env="test" theme={vpmTheme}>
          <StationFormModal
            opened
            target={{ kind: 'edit', station: stA, openSeq: 1 }}
            stations={[stA, stParent]}
            canSelectRoot
            isSubmitting={false}
            submitError={null}
            conflict={null}
            onLatestLoaded={() => {}}
            onClose={() => {}}
            onSubmit={() => {}}
          />
        </MantineProvider>,
      );
      const directDialog = await screen.findByRole('dialog');
      const directName = within(directDialog).getByLabelText<HTMLInputElement>(/Tên trạm/);
      fireEvent.change(directName, { target: { value: 'Nháp Cũ OpenSeq 1' } });
      expect(directName.value).toBe('Nháp Cũ OpenSeq 1');

      rerender(
        <MantineProvider env="test" theme={vpmTheme}>
          <StationFormModal
            opened
            target={{ kind: 'edit', station: stA, openSeq: 2 }}
            stations={[stA, stParent]}
            canSelectRoot
            isSubmitting={false}
            submitError={null}
            conflict={null}
            onLatestLoaded={() => {}}
            onClose={() => {}}
            onSubmit={() => {}}
          />
        </MantineProvider>,
      );
      expect(
        within(screen.getByRole('dialog')).getByLabelText<HTMLInputElement>(/Tên trạm/).value,
      ).toBe('Trạm A T17');
      unmount();
    });
  },
);
