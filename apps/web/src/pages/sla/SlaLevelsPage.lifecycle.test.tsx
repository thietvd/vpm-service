import { MantineProvider } from '@mantine/core';
import { hashKey } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { Permission, SlaCommitmentDto, SlaLevelDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { mockMediaWidth, type MockMediaController } from '../../../test/helpers/media';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../../test/helpers/session';
import { http } from '../../api/http';
import i18n from '../../i18n';
import { clearScopedWriteState, type ScopedWriteResult } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { slaKeys } from '../../queries/sla';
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

function makeCommitment(overrides: Partial<SlaCommitmentDto> = {}): SlaCommitmentDto {
  return {
    id: 1,
    sla_level_id: 10,
    with_part: false,
    response_hours: 1,
    handling_hours: 2,
    tat_hours: 4,
    early_arrival_warn_minutes: 30,
    version: 3,
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function makeLevel(id: number, overrides: Partial<SlaLevelDto> = {}): SlaLevelDto {
  return {
    id,
    name: `Mức ${id}`,
    active: true,
    commitments: { without_part: makeCommitment({ sla_level_id: id }), with_part: null },
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function renderPage(
  permissions: Permission[] = ['sla.manage'],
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

describe('SLA-01 SlaLevelsPage lifecycle hardening (08-S6b.4, R-02, R-03, R-08)', () => {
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

  it.each([
    [403, 'create'],
    [404, 'create'],
    [403, 'edit'],
    [404, 'edit'],
  ] as const)(
    '08-S6b.4: GET /sla/levels returning %i while %s modal callback fires before re-render triggers 0 writes',
    async (status, kind) => {
      const writeSpy = vi.fn(() => new Promise<never>(() => {}));
      const origUseMutations = slaQueries.useSlaLevelMutations;
      vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
        ...origUseMutations(),
        create: writeSpy,
        update: writeSpy,
      }));
      let gets = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/sla/levels') {
          gets += 1;
          if (gets === 1) {
            return Promise.resolve([makeLevel(10, { name: 'Mức 10' })]);
          }
          return Promise.reject(
            new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
          );
        }
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      });

      const { queryClient } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      if (kind === 'create') {
        fireEvent.click(screen.getByTestId('sla-level-create-btn'));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
      }
      await screen.findByTestId('sla-level-name');

      const submitFn = modalSpy.props!.onSubmit;
      const openSeq = modalSpy.props!.target.openSeq;
      const listKeyHash = hashKey(slaKeys.listSlaLevels(ME_ID));
      let dialogStillOpen = false;

      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'removed' && event.query.queryHash === listKeyHash) {
          dialogStillOpen = screen.queryByRole('dialog') !== null;
          if (kind === 'create') {
            submitFn({ kind: 'create', openSeq, input: { name: 'Tạo Sau 403', active: true } });
          } else {
            submitFn({
              kind: 'edit',
              openSeq,
              id: 10,
              base: makeLevel(10),
              input: { name: 'Sửa Sau 403' },
            });
          }
        }
      });

      await act(async () => {
        await queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
      });
      unsubscribe();

      expectSafe(dialogStillOpen, 'Callback phải chạy trước khi màn kịp đóng hộp');
      expect(writeSpy).toHaveBeenCalledTimes(0);
      await waitForSafe(() => screen.queryByRole('dialog') === null, 'Sau 403/404 hộp phải đóng');
    },
  );

  it('R-02: cancelled load-latest GET after 409 does not accept reverted v3 cache; keeps draft, locks Save, and offers retry', async () => {
    const cancelledGet = createDeferred<SlaLevelDto[]>();
    let gets = 0;
    const baseV3 = makeLevel(10, {
      name: 'Mức V3',
      commitments: { without_part: makeCommitment({ tat_hours: 4, version: 3 }), with_part: null },
    });
    const freshV4 = makeLevel(10, {
      name: 'Mức V3',
      commitments: { without_part: makeCommitment({ tat_hours: 9, version: 4 }), with_part: null },
    });

    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/sla/levels' && method === 'GET') {
        gets += 1;
        if (gets === 1) {
          return Promise.resolve([baseV3]);
        }
        if (gets === 2) {
          return cancelledGet.promise;
        }
        return Promise.resolve([freshV4]);
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const { queryClient } = renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức V3' }));
    const respInput = await screen.findByTestId<HTMLInputElement>(
      'sla-without_part-response_hours',
    );
    fireEvent.change(respInput, { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    await screen.findByTestId('stale-load-latest');
    expect(queryClient.getQueryState(slaKeys.listSlaLevels(ME_ID))?.isInvalidated).toBe(true);

    // Start Load Latest GET #2, then cancel ['sla'] (simulating concurrent config write!)
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await waitFor(() => expect(gets).toBe(2));
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: ['sla'] });
    });

    // Must fall into load_error (NOT loaded with reverted v3!), keep draft, lock Save, show Retry
    await waitForSafe(
      () =>
        screen.queryByTestId('stale-merge') !== null ||
        screen.queryByTestId('stale-retry-load') !== null,
      'Lần tải bản mới phải kết thúc',
    );
    expectSafe(
      screen.queryByTestId('stale-merge') === null,
      'GET bị hủy thì không được nhận bản khôi phục từ cache làm bản mới',
    );
    expect(respInput.value).toBe('1.5');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);

    // Retry GET #3 succeeds with v4 -> loads latest cleanly
    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await screen.findByTestId('stale-merge');
  });

  it('R-03: during conflict resolution, background GET error locks Save and shows Reload; retry keeps frozen base (S2)', async () => {
    let gets = 0;
    let putCount = 0;
    const baseV3 = makeLevel(10, {
      name: 'Mức R3',
      commitments: { without_part: makeCommitment({ tat_hours: 4, version: 3 }), with_part: null },
    });
    const latestV4 = makeLevel(10, {
      name: 'Mức R3',
      commitments: { without_part: makeCommitment({ tat_hours: 10, version: 4 }), with_part: null },
    });
    const bgV5 = makeLevel(10, {
      name: 'Mức R3',
      commitments: { without_part: makeCommitment({ tat_hours: 12, version: 5 }), with_part: null },
    });
    const putBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/sla/levels' && method === 'GET') {
        gets += 1;
        if (gets === 1) return Promise.resolve([baseV3]);
        if (gets === 2) return Promise.resolve([latestV4]);
        if (gets === 3) return Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'bg err'));
        return Promise.resolve([bgV5]);
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        putCount += 1;
        if (putCount === 1) {
          return Promise.reject(new ApiRequestError(409, 'STALE_VERSION', 'stale'));
        }
        putBodies.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(latestV4);
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const { queryClient } = renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức R3' }));
    fireEvent.change(await screen.findByTestId('sla-without_part-tat_hours'), {
      target: { value: '7' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await screen.findByTestId('stale-load-latest');
    fireEvent.click(screen.getByTestId('stale-load-latest'));
    await screen.findByTestId('stale-merge');
    fireEvent.click(screen.getByTestId('stale-merge'));

    fireEvent.click(await screen.findByTestId('stale-choose-mine-without_part.tat_hours'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(false);

    // Background GET #3 fails 500 -> Save locks and Reload button appears in modal
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
    });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(true);
    const retryBtn = await screen.findByTestId('sla-level-retry-base');

    // Click Retry -> GET #4 returns v5, Save unlocks, frozen base stays v4 (S2!)
    fireEvent.click(retryBtn);
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu' }).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    const sent = putBodies[0]?.['commitments'] as Array<Record<string, unknown>>;
    expect(sent[0]?.['base_version']).toBe(4);
  });

  it('R-08a: isolated post-await scope guard suppresses error when render scope has not updated yet', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
    const updateMock = vi.fn(() => pendingUpdate.promise);
    let liveScope = 1;
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => {
      const real = origUseMutations();
      return {
        ...real,
        scopeGenAtRender: 1,
        deps: { ...real.deps, getScopeGeneration: () => liveScope },
        update: updateMock,
      };
    });
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức R8A' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức R8A' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), { target: { value: 'Đổi R8A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect(updateMock).toHaveBeenCalledTimes(1);
    const createButton = screen.getByTestId<HTMLButtonElement>('sla-level-create-btn');
    expect(createButton.disabled).toBe(true);

    liveScope = 2;
    await act(async () => {
      pendingUpdate.resolve({
        status: 'error',
        error: new ApiRequestError(500, 'INTERNAL_ERROR', 'late err'),
      });
      await pendingUpdate.promise;
    });

    // Nút tạo mở lại khi màn đã xử lý xong kết quả PUT, dù chốt thế hệ có chặn hay không.
    await waitForSafe(() => !createButton.disabled, 'Màn phải xử lý xong kết quả PUT');
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Chốt thế hệ sau await phải chặn hiển thị lỗi khi scopeGenAtRender chưa kịp đổi',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    { change: 'đổi thế hệ, khóa dựng lại với dữ liệu mới', marked: false, conflict: false },
    { change: 'màn đã gỡ', marked: true, conflict: false },
    { change: 'nguồn bị từ chối rồi tải lại nên hộp đã đóng', marked: true, conflict: false },
    { change: 'không có gì đổi', marked: true, conflict: true },
  ])(
    '#177: trong lúc hủy GET sau 409 mà $change: vẫn khóa gửi, đánh dấu cũ: $marked, báo xung đột: $conflict',
    async ({ change, marked, conflict }) => {
      const LIST_KEY = slaKeys.listSlaLevels(ME_ID);
      const level = makeLevel(10, { name: 'Mức 177' });
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
      const updateMock = vi.fn(() => pendingUpdate.promise);
      let liveScope = 1;
      const origUseMutations = slaQueries.useSlaLevelMutations;
      vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => {
        const real = origUseMutations();
        return {
          ...real,
          scopeGenAtRender: 1,
          deps: { ...real.deps, getScopeGeneration: () => liveScope },
          update: updateMock,
        };
      });
      let isDenied = false;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path !== '/sla/levels') {
          return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
        }
        return isDenied
          ? Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied'))
          : Promise.resolve([level]);
      });
      const { queryClient, unmount } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 177' }));
      fireEvent.change(await screen.findByTestId('sla-level-name'), {
        target: { value: 'Đổi 177' },
      });
      const cancel = createDeferred<void>();
      const original = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters, options) =>
        filters?.exact === true
          ? cancel.promise.then(() => original(filters, options))
          : original(filters, options),
      );
      const { onSubmit, target } = modalSpy.props!;
      const submit = () =>
        onSubmit({
          kind: 'edit',
          openSeq: target.openSeq,
          id: 10,
          base: level,
          input: { name: 'Đổi 177' },
        });
      act(submit);
      await act(async () => {
        pendingUpdate.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale'),
        });
        await pendingUpdate.promise;
      });
      act(submit);
      expectSafe(updateMock.mock.calls.length === 1, 'Đang hủy GET thì vẫn phải khóa gửi');

      const state = () => queryClient.getQueryState(LIST_KEY);
      if (change.startsWith('đổi thế hệ')) {
        liveScope = 2;
        act(() => {
          queryClient.removeQueries({ queryKey: LIST_KEY, exact: true });
          queryClient.setQueryData(LIST_KEY, [makeLevel(10, { name: 'Mức của thế hệ mới' })]);
        });
      } else if (change === 'màn đã gỡ') {
        unmount();
      } else if (change.startsWith('nguồn bị từ chối')) {
        isDenied = true;
        await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
        isDenied = false;
        fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
        await screen.findByTestId('sla-level-row-10');
      }
      await waitForSafe(
        () => state()?.status === 'success' && state()?.fetchStatus === 'idle',
        'Nguồn phải ổn định trước khi hủy xong',
      );
      expect(state()?.isInvalidated).toBe(false);

      await act(async () => {
        cancel.resolve();
        await cancel.promise;
      });
      if (change !== 'màn đã gỡ') {
        const createButton = screen.getByTestId<HTMLButtonElement>('sla-level-create-btn');
        await waitForSafe(() => !createButton.disabled, 'Màn phải xử lý xong kết quả PUT');
      }
      expect(state()?.isInvalidated).toBe(marked);
      expect(screen.queryByTestId('stale-load-latest') !== null).toBe(conflict);
      expect(screen.queryByRole('dialog') !== null).toBe(conflict);
    },
  );

  describe('#179-5: 409 về khi màn đã gỡ, đã sang lượt khác hoặc đã đổi thế hệ', () => {
    const LIST_KEY = slaKeys.listSlaLevels(ME_ID);
    const createButton = () => screen.getByTestId<HTMLButtonElement>('sla-level-create-btn');

    /** Mở hộp sửa, gửi PUT và giữ phản hồi. `reject409` trả 409 cho PUT đó. */
    async function submitAndHold() {
      const pending = createDeferred<ScopedWriteResult<SlaLevelDto>>();
      const scope = { live: 1 };
      const origUseMutations = slaQueries.useSlaLevelMutations;
      vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => {
        const real = origUseMutations();
        return {
          ...real,
          scopeGenAtRender: 1,
          deps: { ...real.deps, getScopeGeneration: () => scope.live },
          update: () => pending.promise,
        };
      });
      const server = { gets: 0, nextGets: [] as Array<() => Promise<SlaLevelDto[]>> };
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path !== '/sla/levels') {
          return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
        }
        server.gets += 1;
        return server.nextGets.shift()?.() ?? Promise.resolve([makeLevel(10)]);
      });
      const view = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
      fireEvent.change(await screen.findByTestId('sla-level-name'), { target: { value: 'Đổi' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
      const { queryClient } = view;
      return {
        ...view,
        server,
        scope,
        state: () => queryClient.getQueryState<SlaLevelDto[]>(LIST_KEY),
        /** GET nền của khóa này, còn chờ đến khi ca cho về. */
        startGet: () => {
          const get = createDeferred<SlaLevelDto[]>();
          void queryClient
            .fetchQuery({ queryKey: LIST_KEY, queryFn: () => get.promise })
            .catch(() => undefined);
          return get;
        },
        /** Danh sách bị 403 nên cache bị xóa và hộp đóng. */
        denyList: async () => {
          server.nextGets.push(() =>
            Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied')),
          );
          await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
          return screen.findByRole('button', { name: 'Thử lại' });
        },
        reject409: () =>
          act(async () => {
            pending.resolve({
              status: 'error',
              error: new ApiRequestError(409, 'STALE_VERSION', 'stale'),
            });
            await pending.promise;
          }),
      };
    }

    it('màn đã gỡ: hủy GET còn chờ và đánh dấu cũ, GET đó về muộn không gỡ dấu', async () => {
      const { unmount, startGet, reject409, state } = await submitAndHold();
      unmount();
      const get = startGet();
      expect(state()?.fetchStatus).toBe('fetching');
      await reject409();
      await waitForSafe(() => state()?.isInvalidated === true, 'Phải đánh dấu cache cũ');
      expect(state()?.fetchStatus).toBe('idle');
      await act(async () => {
        get.resolve([makeLevel(10)]);
        await get.promise;
      });
      expect(state()?.isInvalidated).toBe(true);
    });

    it('nguồn bị từ chối rồi tải lại nên hộp đã đóng: đánh dấu cũ, không đụng giao diện', async () => {
      const { denyList, reject409, state } = await submitAndHold();
      fireEvent.click(await denyList());
      await screen.findByTestId('sla-level-row-10');
      expect(state()?.isInvalidated).toBe(false);
      await reject409();
      await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả PUT');
      expect(state()?.isInvalidated).toBe(true);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByTestId('stale-load-latest')).toBeNull();
    });

    it('đã đổi thế hệ: không hủy GET và không đánh dấu cache của thế hệ mới', async () => {
      const { queryClient, scope, server, reject409, state } = await submitAndHold();
      // Khóa dựng lại thì màn tự phát GET mới, còn chờ khi 409 của thế hệ cũ về.
      const get = createDeferred<SlaLevelDto[]>();
      server.nextGets.push(() => get.promise);
      scope.live = 2;
      act(() => {
        queryClient.removeQueries({ queryKey: LIST_KEY, exact: true });
        queryClient.setQueryData(LIST_KEY, [makeLevel(10)]);
      });
      await waitForSafe(() => state()?.fetchStatus === 'fetching', 'Thế hệ mới phải tải lại');
      await reject409();
      await waitForSafe(() => !createButton().disabled, 'Màn phải xử lý xong kết quả PUT');
      expect(state()?.fetchStatus).toBe('fetching');
      expect(state()?.isInvalidated).toBe(false);
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => {
        get.resolve([makeLevel(10)]);
        await get.promise;
      });
    });

    it('cache đã bị xóa vì mất quyền: không dựng lại, 0 GET', async () => {
      const { denyList, reject409, server, state } = await submitAndHold();
      const retry = await denyList();
      const before = server.gets;
      await reject409();
      expectSafe(state()?.data === undefined, 'Cache đã xóa thì không được có lại dữ liệu');
      expect(server.gets).toBe(before);
      fireEvent.click(retry);
      await waitForSafe(() => !createButton().disabled, 'Thử lại được thì màn phải mở khóa');
    });

    it('mất quyền rồi đang thử lại, chưa có dữ liệu: thay GET còn chờ bằng GET mới, không kẹt đang tải', async () => {
      const { denyList, reject409, server } = await submitAndHold();
      const retry = await denyList();
      const held = createDeferred<SlaLevelDto[]>();
      server.nextGets.push(() => held.promise);
      const before = server.gets;
      fireEvent.click(retry);
      await waitForSafe(() => server.gets === before + 1, 'Thử lại phải phát GET');
      await reject409();
      await waitForSafe(() => server.gets === before + 2, 'GET phát trước 409 phải được thay');
      await waitForSafe(() => !createButton().disabled, 'GET mới về thì màn phải mở khóa');
    });
  });

  it.each([
    { change: 'thế hệ đã đổi', live: 2, newGets: 0 },
    { change: 'thế hệ như cũ', live: 1, newGets: 1 },
  ])(
    '#179-4: bấm Tải bản mới khi $change: $newGets GET và $newGets lần đánh dấu cache cũ',
    async ({ live, newGets }) => {
      const LIST_KEY = slaKeys.listSlaLevels(ME_ID);
      let liveScope = 1;
      const origUseMutations = slaQueries.useSlaLevelMutations;
      vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => {
        const real = origUseMutations();
        return {
          ...real,
          scopeGenAtRender: 1,
          deps: { ...real.deps, getScopeGeneration: () => liveScope },
          update: () =>
            Promise.resolve({
              status: 'error',
              error: new ApiRequestError(409, 'STALE_VERSION', 'stale'),
            }),
        };
      });
      let gets = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path !== '/sla/levels') {
          return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
        }
        gets += 1;
        return Promise.resolve([makeLevel(10)]);
      });
      const { queryClient } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
      fireEvent.change(await screen.findByTestId('sla-level-name'), { target: { value: 'Đổi' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
      const loadButton = await screen.findByTestId('stale-load-latest');
      // Danh sách đã tải lại nên cache không còn dấu cũ của 409.
      await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
      const isInvalidated = () => queryClient.getQueryState(LIST_KEY)?.isInvalidated;
      expect(isInvalidated()).toBe(false);

      liveScope = live;
      const before = gets;
      let marks = 0;
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'updated' && event.action.type === 'invalidate') {
          marks += 1;
        }
      });
      fireEvent.click(loadButton);
      const next = newGets === 0 ? 'stale-retry-load' : 'stale-merge';
      await waitForSafe(() => screen.queryByTestId(next) !== null, 'Lần tải phải kết thúc');
      unsubscribe();
      expect(gets - before).toBe(newGets);
      expect(marks).toBe(newGets);
      expect(isInvalidated()).toBe(false);
    },
  );

  it('R-08b: isolated post-await scope guard suppresses saved notice when write succeeds after scope bump', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
      ...origUseMutations(),
      update: vi.fn(() => pendingUpdate.promise),
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức R8B' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    const { session } = renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức R8B' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), {
      target: { value: 'Mức Lộ Phạm Vi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    session.bumpScopeGeneration();
    await act(async () => {
      pendingUpdate.resolve({
        status: 'succeeded',
        data: makeLevel(10, { name: 'Mức Lộ Phạm Vi' }),
        writeCompletedAt: 2000,
      });
      await pendingUpdate.promise;
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expectSafe(
      screen.queryByTestId('sla-levels-saved-notice') === null &&
        !document.body.textContent?.includes('Mức Lộ Phạm Vi'),
      'Chốt thế hệ sau await phải chặn hiện thông báo đã lưu chứa tên mức ở phạm vi mới',
    );
  });

  it('R-08c: render-time scope change closes edit modal immediately while write is still pending', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
      ...origUseMutations(),
      update: vi.fn(() => pendingUpdate.promise),
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức R8C' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    const { session } = renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức R8C' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), { target: { value: 'Đổi R8C' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    act(() => {
      session.bumpScopeGeneration();
      session.update({ scopeSeq: 1 });
    });
    await waitForSafe(
      () => screen.queryByRole('dialog') === null,
      'Đổi thế hệ phiên phải đóng hộp sửa dù PUT còn chờ',
    );
  });
});
