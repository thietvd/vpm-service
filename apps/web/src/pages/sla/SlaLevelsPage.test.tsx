import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { Permission, SlaLevelDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { expectK7Invalidated, seedK7Cache } from '../../../test/helpers/k7';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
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
    commitments: {
      without_part: null,
      with_part: null,
    },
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

describe('SLA-01 SlaLevelsPage', () => {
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

  it('11-2 & 11-14: shows four seed levels with Chưa khai and saves SLA-01 columns with empty filters_json', async () => {
    const fourLevels = [makeLevel(1), makeLevel(2), makeLevel(3), makeLevel(4)];
    const prefPuts: Array<Record<string, unknown>> = [];
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/sla/levels') {
        return Promise.resolve(fourLevels);
      }
      if (path === '/me/preferences' && method === 'GET') {
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      }
      if (path === '/me/preferences' && method === 'PUT') {
        prefPuts.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(opts?.body);
      }
      return Promise.resolve({ items: [], total: 0, page: 1, page_size: 50 });
    });

    renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-1');
    expect(screen.getAllByText('Chưa khai').length).toBeGreaterThanOrEqual(8);

    // Open column preferences, toggle updated_at off, save -> screen_code 'SLA-01', bare column names, empty filters_json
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

    // Cache is settled ('idle') on first render while query.isFetching is true -> must NOT init with 'Tên cũ'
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

  it('11-16.2: S1 old openSeq callback, source invalidation/refetch/error, and scope change before submit trigger 0 writes', async () => {
    const updateMock = vi.fn(() =>
      Promise.resolve<ScopedWriteResult<SlaLevelDto>>({
        status: 'succeeded',
        data: makeLevel(10),
        writeCompletedAt: Date.now(),
      }),
    );
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
      ...origUseMutations(),
      update: updateMock,
    }));

    const refetchDeferred = createDeferred<SlaLevelDto[]>();
    let getCount = 0;
    vi.spyOn(http, 'request').mockImplementation((_m, path) => {
      if (path === '/sla/levels') {
        getCount += 1;
        if (getCount === 1) {
          return Promise.resolve([makeLevel(10, { name: 'Mức 10' })]);
        }
        if (getCount === 2) {
          return refetchDeferred.promise;
        }
        return Promise.reject(new Error('reload error'));
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const { session, queryClient } = renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');

    // (a) Old openSeq callback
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

    // Capture current submit & openSeq
    const currentSubmit = modalSpy.props!.onSubmit;
    const currentOpenSeq = modalSpy.props!.target.openSeq;
    const validPayload = {
      kind: 'edit' as const,
      openSeq: currentOpenSeq,
      id: 10,
      base: makeLevel(10),
      input: { name: 'Đổi hợp lệ' },
    };

    // (b1) Source invalidated with refetchType: 'none'
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: slaKeys.listSlaLevels(ME_ID),
        refetchType: 'none',
      });
    });
    act(() => {
      currentSubmit(validPayload);
    });
    expect(updateMock).toHaveBeenCalledTimes(0);

    // (b2) Source currently refetching
    act(() => {
      void queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
    });
    act(() => {
      currentSubmit(validPayload);
    });
    expect(updateMock).toHaveBeenCalledTimes(0);

    // (b3) Source errored on refetch
    act(() => {
      refetchDeferred.reject(new Error('failed'));
    });
    act(() => {
      currentSubmit(validPayload);
    });
    expect(updateMock).toHaveBeenCalledTimes(0);

    // (c) Scope generation changed without re-rendering
    act(() => {
      queryClient.setQueryData(slaKeys.listSlaLevels(ME_ID), [makeLevel(10)]);
    });
    session.setScopeGeneration(99);
    act(() => {
      currentSubmit(validPayload);
    });
    expect(updateMock).toHaveBeenCalledTimes(0);
  });

  it('11-16.3: S4 duplicate submit guard, unmount still invalidates K7, S5 awaiting_reload & remount, S7 error after scope change, S8 403/404 evicts', async () => {
    // S4 duplicate submit + S7 error after scope change
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
    const updateMock = vi.fn(() => pendingUpdate.promise);
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
      ...origUseMutations(),
      update: updateMock,
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) => {
      if (path === '/sla/levels') {
        return Promise.resolve([makeLevel(10, { name: 'Mức 10' })]);
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const ctx1 = renderPage(['sla.manage']);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    const submitFn = modalSpy.props!.onSubmit;
    const seq = modalSpy.props!.target.openSeq;

    act(() => {
      submitFn({ kind: 'edit', openSeq: seq, id: 10, base: makeLevel(10), input: { name: 'A' } });
      submitFn({ kind: 'edit', openSeq: seq, id: 10, base: makeLevel(10), input: { name: 'A' } });
    });
    expect(updateMock).toHaveBeenCalledTimes(1);

    // S7: change scope while pending, then resolve with error -> no error alert shown
    ctx1.session.setScopeGeneration(2);
    act(() => {
      pendingUpdate.resolve({
        status: 'error',
        error: new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'),
      });
    });
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Lỗi trả về sau đổi thế hệ không được hiển thị',
    );
    ctx1.unmount();

    // S5: post-write GET fails -> awaiting_reload message, retry ONLY calls GET, remount acknowledges when fresh
    cleanup();
    vi.restoreAllMocks();
    clearScopedWriteState();

    let levelGets = 0;
    let levelPuts = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/sla/levels' && method === 'GET') {
        levelGets += 1;
        if (levelGets === 2) {
          return Promise.reject(new Error('reload fail'));
        }
        return Promise.resolve([makeLevel(10, { name: levelGets >= 3 ? 'Mức 10 mới' : 'Mức 10' })]);
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        levelPuts += 1;
        return Promise.resolve(makeLevel(10, { name: 'Mức 10 mới' }));
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const qc5 = createTestQueryClient();
    renderPage(['sla.manage'], qc5);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    const nameInput5 = await screen.findByTestId<HTMLInputElement>('sla-level-name');
    fireEvent.change(nameInput5, { target: { value: 'Mức 10 mới' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    await screen.findByTestId('sla-levels-awaiting-reload');
    expect(levelPuts).toBe(1);
    const getsBeforeRetry = levelGets;

    // Retry ONLY calls GET, PUT remains 1
    fireEvent.click(screen.getByTestId('sla-levels-retry-reload'));
    await waitFor(() => expect(levelGets).toBe(getsBeforeRetry + 1));
    expect(levelPuts).toBe(1);
    await waitFor(() => expect(screen.queryByTestId('sla-levels-awaiting-reload')).toBeNull());

    // S2: open modal at commitment version 3, update cache to version 4, Save still sends base_version 3
    cleanup();
    vi.restoreAllMocks();
    clearScopedWriteState();
    const s2PutBodies: Array<Record<string, unknown>> = [];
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
        s2PutBodies.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(baseWithV3);
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });
    const qcS2 = createTestQueryClient();
    renderPage(['sla.manage'], qcS2);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức V3' }));
    await screen.findByTestId('sla-without_part-tat_hours');
    fireEvent.change(screen.getByTestId('sla-without_part-tat_hours'), { target: { value: '6' } });
    act(() => {
      qcS2.setQueryData(slaKeys.listSlaLevels(ME_ID), [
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
    await waitFor(() => expect(s2PutBodies).toHaveLength(1));
    const sentCommits = s2PutBodies[0]?.['commitments'] as Array<Record<string, unknown>>;
    expect(sentCommits[0]?.['base_version']).toBe(3);

    // S4 unmount while PUT pending still invalidates sla, equipment, audit; S5 remount acknowledges
    cleanup();
    vi.restoreAllMocks();
    clearScopedWriteState();
    const putDeferred = createDeferred<SlaLevelDto>();
    let remountGets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/sla/levels' && method === 'GET') {
        remountGets += 1;
        return Promise.resolve([
          makeLevel(10, { name: remountGets >= 2 ? 'Mức Sau Ghi' : 'Mức 10' }),
        ]);
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        return putDeferred.promise;
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });
    const qcS4 = createTestQueryClient();
    const [, , , , , eqKey, slaKey, auditKey] = seedK7Cache(qcS4, ME_ID);
    qcS4.setQueryData(slaKey!, [makeLevel(10, { name: 'Mức 10' })]);
    const ctxS4 = renderPage(['sla.manage'], qcS4);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), {
      target: { value: 'Mức Sau Ghi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    ctxS4.unmount();

    act(() => {
      putDeferred.resolve(makeLevel(10, { name: 'Mức Sau Ghi' }));
    });
    await waitFor(() => {
      expectK7Invalidated(
        qcS4,
        [slaKey!, eqKey!, auditKey!],
        'Rời màn khi PUT đang chờ vẫn phải làm mới sla, equipment, audit',
      );
    });

    // Remount while awaiting_reload -> fresh GET unlocks create button
    renderPage(['sla.manage'], qcS4);
    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(false),
    );

    // S5 timestamp guard: cache with dataUpdatedAt <= writeCompletedAt does NOT exit awaiting_reload
    cleanup();
    vi.restoreAllMocks();
    clearScopedWriteState();
    let tsGets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/sla/levels' && method === 'GET') {
        tsGets += 1;
        if (tsGets === 1) {
          return Promise.resolve([makeLevel(10, { name: 'Mức TS' })]);
        }
        return new Promise<SlaLevelDto[]>(() => {});
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        return Promise.resolve(makeLevel(10, { name: 'Mức TS 2' }));
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });
    const qcTs = createTestQueryClient();
    renderPage(['sla.manage'], qcTs);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức TS' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), {
      target: { value: 'Mức TS 2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(screen.queryByTestId('sla-level-name')).toBeNull());
    // Force stale timestamp <= writeCompletedAt while idle & non-invalidated
    act(() => {
      const q = qcTs.getQueryCache().find({ queryKey: slaKeys.listSlaLevels(ME_ID), exact: true });
      q?.setState({
        status: 'success',
        fetchStatus: 'idle',
        isInvalidated: false,
        data: [makeLevel(10, { name: 'Mức TS' })],
        dataUpdatedAt: 1,
      });
    });
    expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(true);

    // S8: 403 and 404 on levels list evict cache and close modal
    for (const status of [403, 404] as const) {
      cleanup();
      clearScopedWriteState();
      let calls = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/sla/levels') {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve([makeLevel(10, { name: 'Mức 10' })]);
          }
          return Promise.reject(
            new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
          );
        }
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      });
      const ctx8 = renderPage(['sla.manage']);
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
      await screen.findByTestId('sla-level-name');
      act(() => {
        void ctx8.queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
      });
      await waitForSafe(
        () => ctx8.queryClient.getQueryData(slaKeys.listSlaLevels(ME_ID)) === undefined,
        '403/404 danh sách mức phải xóa cache',
      );
      expect(screen.queryByTestId('sla-level-name')).toBeNull();
    }
  });
});
