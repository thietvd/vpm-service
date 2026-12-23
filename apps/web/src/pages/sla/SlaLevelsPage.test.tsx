import { MantineProvider } from '@mantine/core';
import type { Permission, SlaLevelDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { buildManagementNavItems } from '../../layout/nav-items';
import { clearScopedWriteState, type ScopedWriteResult } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { slaKeys } from '../../queries/sla';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';
import { vpmTheme } from '../../theme/theme';
import type { LevelFormModalProps } from './LevelFormModal';
import { SlaLevelsPage } from './SlaLevelsPage';

const ME_ID = 5;

const modalSpy: { props: LevelFormModalProps | null } = { props: null };

vi.mock('./LevelFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./LevelFormModal')>();
  return {
    ...actual,
    LevelFormModal: function WrappedLevelFormModal(props: LevelFormModalProps) {
      modalSpy.props = props;
      return <actual.LevelFormModal {...props} />;
    },
  };
});

function makeLevel(id: number, overrides: Partial<SlaLevelDto> = {}): SlaLevelDto {
  return {
    id,
    name: `Mức ${id}`,
    active: true,
    commitments: { without_part: null, with_part: null },
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function renderPage(
  permissions: Permission[] = ['sla.manage', 'customer.view'],
  queryClient = createTestQueryClient(),
) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions }),
    scopeGeneration: 1,
  });
  const Wrapper = session.createWrapper(queryClient);
  const view = render(
    <MemoryRouter initialEntries={['/sla']}>
      <I18nextProvider i18n={i18n}>
        <MantineProvider env="test" theme={vpmTheme}>
          <Wrapper>
            <SlaLevelsPage />
          </Wrapper>
        </MantineProvider>
      </I18nextProvider>
    </MemoryRouter>,
  );
  return { ...view, session, queryClient };
}

function setupOpenEditWithMockUpdate() {
  const updateMock = vi.fn(() =>
    Promise.resolve<ScopedWriteResult<SlaLevelDto>>({
      status: 'succeeded',
      data: makeLevel(10),
      writeCompletedAt: 1000,
    }),
  );
  const origUseMutations = slaQueries.useSlaLevelMutations;
  vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
    ...origUseMutations(),
    update: updateMock,
  }));
  return { updateMock };
}

describe('SLA-01 SlaLevelsPage (routes, columns, S1, S2)', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    modalSpy.props = null;
    clearScopedWriteState();
    media = mockMediaWidth(80);
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    cleanup();
    media.restore();
    vi.restoreAllMocks();
    clearScopedWriteState();
    await i18n.changeLanguage('vi');
  });

  it('11-1: managementRoutes registers /sla with sla.manage and hides nav/access when missing', () => {
    const slaRoute = managementRoutes.find((r) => r.path === '/sla');
    expect(slaRoute).toBeDefined();
    expect(slaRoute?.nav?.order).toBe(90);
    expect(slaRoute?.nav?.labelKey).toBe('nav:sla');

    const withPerm = makeMe({ permissions: ['sla.manage'] });
    const withoutPerm = makeMe({ permissions: ['customer.view'] });

    expect(canEnter('/sla', withPerm, managementRoutes)).toBe(true);
    expect(canEnter('/sla', withoutPerm, managementRoutes)).toBe(false);

    const nav = buildManagementNavItems(managementRoutes);
    const slaNav = nav.find((item) => item.path === '/sla');
    expect(slaNav).toBeDefined();
    expect(hasRouteAccess(withPerm, slaNav!.access)).toBe(true);
    expect(hasRouteAccess(withoutPerm, slaNav!.access)).toBe(false);
  });

  it('11-2: shows four seed levels with Chưa khai for both commitment columns', async () => {
    const fourLevels = [makeLevel(1), makeLevel(2), makeLevel(3), makeLevel(4)];
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/sla/levels') {
        return Promise.resolve(fourLevels);
      }
      if (path === '/me/preferences') {
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      }
      return Promise.resolve({ items: [], total: 0 });
    });

    renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-1');
    await screen.findByTestId('sla-level-row-4');
    expect(screen.getAllByText('Chưa khai').length).toBeGreaterThanOrEqual(8);
  });

  it('11-14: saves SLA-01 bare column names with empty filters_json', async () => {
    const prefPuts: Array<Record<string, unknown>> = [];
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/sla/levels') {
        return Promise.resolve([makeLevel(1)]);
      }
      if (path === '/me/preferences' && method === 'GET') {
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      }
      if (path === '/me/preferences' && method === 'PUT') {
        prefPuts.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(opts?.body);
      }
      return Promise.resolve({ items: [], total: 0 });
    });

    renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-1');

    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const updatedCheckbox = await screen.findByRole('checkbox', { name: 'Cập nhật lúc' });
    fireEvent.click(updatedCheckbox);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tùy chọn' }));

    await waitFor(() => expect(prefPuts).toHaveLength(1));
    expect(prefPuts[0]?.['screen_code']).toBe('SLA-01');
    expect(prefPuts[0]?.['filters_json']).toStrictEqual({});
    expect(prefPuts[0]?.['columns_json']).toStrictEqual(['without_part', 'with_part', 'active']);
  });

  it('11-16.1: S1 stale cache while refetching does not initialize modal draft with stale name', async () => {
    const origUseList = slaQueries.useListSlaLevels;
    let simulateFetching = true;
    vi.spyOn(slaQueries, 'useListSlaLevels').mockImplementation((enabled) => {
      const res = origUseList(enabled);
      return simulateFetching ? { ...res, isFetching: true } : res;
    });
    vi.spyOn(http, 'request').mockImplementation((_m, path) => {
      if (path === '/sla/levels') {
        return Promise.resolve([makeLevel(10, { name: 'Tên cũ' })]);
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(slaKeys.listSlaLevels(ME_ID), [makeLevel(10, { name: 'Tên cũ' })]);
    const view = renderPage(['sla.manage'], queryClient);

    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Tên cũ' }));

    expect(screen.queryByTestId('sla-level-name')).toBeNull();

    simulateFetching = false;
    act(() => {
      queryClient.setQueryData(slaKeys.listSlaLevels(ME_ID), [makeLevel(10, { name: 'Tên mới' })]);
    });
    const nameInput = await screen.findByTestId<HTMLInputElement>('sla-level-name');
    expect(nameInput.value).toBe('Tên mới');
    view.unmount();
  });

  it('11-16.2a: S1 callback from previous modal openSeq triggers 0 writes', async () => {
    const { updateMock } = setupOpenEditWithMockUpdate();
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');

    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    const oldSubmit = modalSpy.props!.onSubmit;
    const oldOpenSeq = modalSpy.props!.target.openSeq;

    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');

    act(() => {
      oldSubmit({
        kind: 'edit',
        openSeq: oldOpenSeq,
        id: 10,
        base: makeLevel(10),
        input: { name: 'Đổi từ callback cũ' },
      });
    });
    expect(updateMock).toHaveBeenCalledTimes(0);
  });

  it('11-16.2b: S1 source invalidated with refetchType none before submit triggers 0 writes', async () => {
    const { updateMock } = setupOpenEditWithMockUpdate();
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    const { queryClient } = renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    const currentSubmit = modalSpy.props!.onSubmit;
    const openSeq = modalSpy.props!.target.openSeq;

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: slaKeys.listSlaLevels(ME_ID),
        refetchType: 'none',
      });
    });
    act(() => {
      currentSubmit({
        kind: 'edit',
        openSeq,
        id: 10,
        base: makeLevel(10),
        input: { name: 'Đổi khi cũ' },
      });
    });
    expect(updateMock).toHaveBeenCalledTimes(0);
  });

  it('11-16.2c: S1 source refetching before submit triggers 0 writes', async () => {
    const { updateMock } = setupOpenEditWithMockUpdate();
    const refetchDeferred = createDeferred<SlaLevelDto[]>();
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((_m, path) => {
      if (path === '/sla/levels') {
        gets += 1;
        return gets === 1
          ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
          : refetchDeferred.promise;
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const { queryClient } = renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    const currentSubmit = modalSpy.props!.onSubmit;
    const openSeq = modalSpy.props!.target.openSeq;

    act(() => {
      void queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
    });
    act(() => {
      currentSubmit({
        kind: 'edit',
        openSeq,
        id: 10,
        base: makeLevel(10),
        input: { name: 'Đổi khi đang tải' },
      });
    });
    expect(updateMock).toHaveBeenCalledTimes(0);
  });

  it('11-16.2d: S1 source refetch error before submit triggers 0 writes', async () => {
    const { updateMock } = setupOpenEditWithMockUpdate();
    const refetchDeferred = createDeferred<SlaLevelDto[]>();
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((_m, path) => {
      if (path === '/sla/levels') {
        gets += 1;
        return gets === 1
          ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
          : refetchDeferred.promise;
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const { queryClient } = renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    const currentSubmit = modalSpy.props!.onSubmit;
    const openSeq = modalSpy.props!.target.openSeq;

    let refetchPromise: Promise<void>;
    act(() => {
      refetchPromise = queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
    });
    await act(async () => {
      refetchDeferred.reject(new Error('network error'));
      await refetchPromise!.catch(() => {});
    });

    act(() => {
      currentSubmit({
        kind: 'edit',
        openSeq,
        id: 10,
        base: makeLevel(10),
        input: { name: 'Đổi khi lỗi' },
      });
    });
    expect(updateMock).toHaveBeenCalledTimes(0);
  });

  it('11-16.2e: S1 scope generation changing before submit triggers 0 writes', async () => {
    const { updateMock } = setupOpenEditWithMockUpdate();
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    const { session } = renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    const currentSubmit = modalSpy.props!.onSubmit;
    const openSeq = modalSpy.props!.target.openSeq;

    session.setScopeGeneration(99);
    act(() => {
      currentSubmit({
        kind: 'edit',
        openSeq,
        id: 10,
        base: makeLevel(10),
        input: { name: 'Đổi sau đổi thế hệ' },
      });
    });
    expect(updateMock).toHaveBeenCalledTimes(0);
  });

  it('11-16.3: S2 background cache update does not overwrite commitment base_version', async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    const baseWithV3 = makeLevel(10, {
      name: 'Mức V3',
      commitments: {
        without_part: {
          id: 1,
          sla_level_id: 10,
          with_part: false,
          response_hours: 1,
          handling_hours: 2,
          tat_hours: 4,
          early_arrival_warn_minutes: null,
          version: 3,
          created_at: '2026-12-20T08:00:00+07:00',
          updated_at: '2026-12-20T08:00:00+07:00',
        },
        with_part: null,
      },
    });
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/sla/levels' && method === 'GET') {
        return Promise.resolve([baseWithV3]);
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        putBodies.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(baseWithV3);
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const qc = createTestQueryClient();
    renderPage(['sla.manage'], qc);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức V3' }));
    await screen.findByTestId('sla-without_part-tat_hours');
    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '6' } });

    act(() => {
      qc.setQueryData(slaKeys.listSlaLevels(ME_ID), [
        {
          ...baseWithV3,
          commitments: {
            ...baseWithV3.commitments,
            without_part: { ...baseWithV3.commitments.without_part!, version: 4, tat_hours: 9 },
          },
        },
      ]);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    const sentCommits = putBodies[0]?.['commitments'] as Array<Record<string, unknown>>;
    expect(sentCommits[0]?.['base_version']).toBe(3);
  });
});
