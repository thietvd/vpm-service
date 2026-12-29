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

    it('T10-13b: STALE_VERSION keeps all six fields editable, triggers one real GET after treeQuery re-enables, Load latest replaces all six fields, clears nameRequiredError, rebuilds parent options from new base, and saves base_version 2', async () => {
      // Non-zero staleTime separates invalidation from default staleTime=0 refetch-on-enable.
      queryClient.setQueryDefaults(['org', 'listStations'], { staleTime: 60_000 });
      const parent1 = makeStation({ id: 10, parent_id: null, name: 'Trạm Cha 10', version: 1 });
      const parent2 = makeStation({ id: 11, parent_id: null, name: 'Trạm Cha 11', version: 1 });
      const targetV1 = makeStation({
        id: 20,
        parent_id: 10,
        name: 'Trạm Sửa V1',
        type: 'OPT',
        province: 'Hà Nội',
        city: 'Ba Đình',
        active: true,
        version: 1,
      });
      // Server V2 moved target under outside-scope parent 99 and changed all 6 fields!
      const targetV2 = makeStation({
        id: 20,
        parent_id: 99,
        name: 'Trạm Sửa V2 Máy Chủ',
        type: 'BRANCH',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: false,
        version: 2,
      });

      let getCount = 0;
      const reloadDeferred = createDeferred<StationDto[]>();
      const putBodies: Array<Record<string, unknown>> = [];

      server.use(
        mswHttp.get('*/api/v1/me', () =>
          HttpResponse.json(makeMe({ stations: { all: false, ids: [10, 11, 20] } })),
        ),
        mswHttp.get('*/api/v1/stations', () => {
          getCount += 1;
          if (getCount === 1) {
            return HttpResponse.json([parent1, parent2, targetV1]);
          }
          if (getCount === 2) {
            return reloadDeferred.promise.then((list) => HttpResponse.json(list));
          }
          return HttpResponse.json([parent1, parent2, { ...targetV2, version: 3 }]);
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
          return HttpResponse.json({ ...targetV2, name: String(body['name']), version: 3 });
        }),
      );

      renderPage();
      await screen.findByText('Trạm Sửa V1');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm Sửa V1' }));
      const dialog = await screen.findByRole('dialog');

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

      // First trigger nameRequiredError, then restore a non-empty name and change all 6 fields.
      fireEvent.change(nameInput, { target: { value: '   ' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
      expect(dialog.textContent).toContain('Vui lòng nhập tên trạm.');

      selectMantineOption(parentInput, 'Trạm Cha 11');
      fireEvent.change(nameInput, { target: { value: 'Nháp 6 Ô' } });
      selectMantineOption(typeInput, 'Chi nhánh (BRANCH)');
      fireEvent.change(provinceInput, { target: { value: 'Hải Phòng' } });
      fireEvent.change(cityInput, { target: { value: 'Ngô Quyền' } });
      fireEvent.click(activeBox);

      const getsBeforeSave = getCount;
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      // Wait for ConflictAlert + real GET /stations triggered once query re-enabled.
      const loadLatestBtn = await within(dialog).findByRole<HTMLButtonElement>('button', {
        name: 'Tải bản mới',
      });
      await waitFor(() => expect(getCount).toBe(getsBeforeSave + 1));
      expect(loadLatestBtn.disabled).toBe(true);
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
      // All 6 draft fields kept and still editable.
      expect(parentInput.value).toBe('Trạm Cha 11');
      expect(nameInput.value).toBe('Nháp 6 Ô');
      expect(typeInput.value).toBe('Chi nhánh (BRANCH)');
      expect(provinceInput.value).toBe('Hải Phòng');
      expect(cityInput.value).toBe('Ngô Quyền');
      expect(activeBox.checked).toBe(false);
      expect(nameInput.disabled).toBe(false);

      // Resolve reload GET with V2 (outside-scope parent 99).
      act(() => reloadDeferred.resolve([parent1, parent2, targetV2]));
      await waitFor(() => expect(loadLatestBtn.disabled).toBe(false));
      expect(getCount - getsBeforeSave).toBe(1);

      fireEvent.click(loadLatestBtn);
      await waitFor(() => {
        expect(within(dialog).queryByRole('button', { name: 'Tải bản mới' })).toBeNull();
      });

      // All 6 fields replaced by V2, parent option rebuilt with outside-scope parent #99 and hint shown.
      expect(parentInput.value).toContain('#99');
      expect(dialog.textContent).toContain(
        'Giữ nguyên lựa chọn này để không làm thay đổi trạm cha nằm ngoài phạm vi của bạn.',
      );
      expect(nameInput.value).toBe('Trạm Sửa V2 Máy Chủ');
      expect(typeInput.value).toBe('Chi nhánh (BRANCH)');
      expect(provinceInput.value).toBe('Đà Nẵng');
      expect(cityInput.value).toBe('Hải Châu');
      expect(activeBox.checked).toBe(false);
      expect(dialog.textContent).not.toContain('Vui lòng nhập tên trạm.');

      // Save again -> sends base_version 2 with outside-scope parent_id 99 preserved.
      fireEvent.change(nameInput, { target: { value: 'Trạm Sửa V2 Đã Lưu' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => expect(putBodies).toHaveLength(2));
      expect(putBodies[1]).toStrictEqual({
        parent_id: 99,
        name: 'Trạm Sửa V2 Đã Lưu',
        type: 'BRANCH',
        province: 'Đà Nẵng',
        city: 'Hải Châu',
        active: false,
        base_version: 2,
      });
    });

    it('T10-14 (Stations): GET 500 after conflict offers GET-only Reload; missing station shows missing message with Close button; late STALE_VERSION does not touch newly opened station B', async () => {
      const stA = makeStation({ id: 1, parent_id: null, name: 'Trạm A T14', version: 1 });
      const stB = makeStation({ id: 2, parent_id: null, name: 'Trạm B T14', version: 1 });
      let getMode: 'normal' | 'fail500' | 'missingA' = 'normal';
      let getCalls = 0;
      let putCalls = 0;

      server.use(
        mswHttp.get('*/api/v1/me', () => HttpResponse.json(makeMe())),
        mswHttp.get('*/api/v1/stations', () => {
          getCalls += 1;
          if (getMode === 'fail500') {
            return HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 });
          }
          if (getMode === 'missingA') {
            return HttpResponse.json([stB]);
          }
          return HttpResponse.json([stA, stB]);
        }),
        mswHttp.put('*/api/v1/stations/1', () => {
          putCalls += 1;
          return HttpResponse.json(
            { code: 'STALE_VERSION', message: 'stale', details: { current_version: 2 } },
            { status: 409 },
          );
        }),
      );

      renderPage();
      await screen.findByText('Trạm A T14');

      // 1. GET fails with 500 -> Reload button calls ONLY GET.
      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T14' }));
      let dialog = await screen.findByRole('dialog');
      getMode = 'fail500';
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      const reloadBtn = await within(dialog).findByRole('button', { name: 'Tải lại' });
      const getsBefore = getCalls;
      const putsBefore = putCalls;
      getMode = 'normal';
      fireEvent.click(reloadBtn);

      await waitFor(() => expect(getCalls).toBe(getsBefore + 1));
      await within(dialog).findByRole('button', { name: 'Tải bản mới' });
      expect(putCalls).toBe(putsBefore);

      // 2. Missing station -> shows missing alert, Cancel button turns into Close.
      fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      fireEvent.click(screen.getByRole('button', { name: 'Sửa trạm Trạm A T14' }));
      dialog = await screen.findByRole('dialog');
      getMode = 'missingA';
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));

      await waitFor(() => {
        expect(dialog.textContent).toContain('Bản ghi này không còn trong danh sách đang xem.');
      });
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(
        true,
      );
      expect(within(dialog).queryByRole('button', { name: 'Hủy' })).toBeNull();
      const closeBtns = within(dialog).getAllByRole('button', { name: 'Đóng' });
      expect(closeBtns.length).toBeGreaterThanOrEqual(2);
      fireEvent.click(closeBtns[closeBtns.length - 1]!);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('T10-17: late responses (error, STALE_VERSION, succeeded) from a previous openSeq on the SAME station A do not touch reopened modal A, and getTargetKey resets draft across openSeq', async () => {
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
        fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
        const pending = deferreds.at(-1)!;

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
      fireEvent.click(within(dialogDiff).getByRole('button', { name: 'Lưu' }));
      const pendingDiff = deferreds.at(-1)!;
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

      pageRender.unmount();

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
