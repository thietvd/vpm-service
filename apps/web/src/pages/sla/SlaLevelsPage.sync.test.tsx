import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { Permission, SlaLevelDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import { seedK7Cache } from '../../../test/helpers/k7';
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

/**
 * Đồng hồ của ca: mỗi lần đọc tăng `step` ms, nên GET xong sau lần ghi luôn mới hơn mốc ghi.
 * Đặt `step = 0` rồi gán `now` để dựng mốc bằng hoặc nhỏ hơn.
 */
function installClock() {
  const clock = { now: Date.parse('2026-12-23T08:00:00+07:00'), step: 1 };
  vi.spyOn(Date, 'now').mockImplementation(() => (clock.now += clock.step));
  return clock;
}

describe('SLA-01 SlaLevelsPage async sync, S4–S8, and denied cleanup', () => {
  let media: MockMediaController;
  let clock: ReturnType<typeof installClock>;

  beforeEach(async () => {
    modalSpy.props = null;
    clearScopedWriteState();
    clock = installClock();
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

  it('11-16.4a: S4 duplicate submit guard fires only 1 write while pending', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
    const updateMock = vi.fn(() => pendingUpdate.promise);
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
      ...origUseMutations(),
      update: updateMock,
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    renderPage();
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
  });

  it('11-16.4b: S4 unmount while PUT is pending still invalidates sla, equipment, and audit', async () => {
    const putDeferred = createDeferred<SlaLevelDto>();
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/sla/levels' && method === 'GET') {
        return Promise.resolve([makeLevel(10, { name: 'Mức 10' })]);
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        return putDeferred.promise;
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const qc = createTestQueryClient();
    const [, , , , , eqKey, slaKey, auditKey] = seedK7Cache(qc, ME_ID);
    qc.setQueryData(slaKey!, [makeLevel(10, { name: 'Mức 10' })]);
    const ctx = renderPage(['sla.manage'], qc);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), {
      target: { value: 'Mức Sau Ghi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    ctx.unmount();

    act(() => {
      putDeferred.resolve(makeLevel(10, { name: 'Mức Sau Ghi' }));
    });
    await waitForSafe(
      () => [slaKey!, eqKey!, auditKey!].every((key) => qc.getQueryState(key)?.isInvalidated),
      'Rời màn khi PUT đang chờ vẫn phải làm mới sla, equipment, audit',
    );
  });

  it.each([
    ['bằng', 0],
    ['nhỏ hơn', -1],
  ] as const)(
    '11-16.5a: S5 & R-15 GET sau ghi xong với mốc %s mốc ghi thì vẫn khóa, có nút Tải lại, bấm chỉ gọi GET',
    async (_label, delta) => {
      let gets = 0;
      let puts = 0;
      const secondGet = createDeferred<SlaLevelDto[]>();
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        if (path === '/sla/levels' && method === 'GET') {
          gets += 1;
          return gets === 2
            ? secondGet.promise
            : Promise.resolve([makeLevel(10, { name: gets === 1 ? 'Mức TS' : 'Mức TS 2' })]);
        }
        if (path === '/sla/levels/10' && method === 'PUT') {
          puts += 1;
          return Promise.resolve(makeLevel(10, { name: 'Mức TS 2' }));
        }
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      });

      const qc = createTestQueryClient();
      renderPage(['sla.manage'], qc);
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức TS' }));
      fireEvent.change(await screen.findByTestId('sla-level-name'), {
        target: { value: 'Mức TS 2' },
      });

      // Đứng đồng hồ: mốc ghi đúng bằng writeAt.
      const writeAt = clock.now + 1000;
      clock.step = 0;
      clock.now = writeAt;
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
      await waitFor(() => expect(gets).toBe(2));

      clock.now = writeAt + delta;
      await act(async () => {
        secondGet.resolve([makeLevel(10, { name: 'Mức TS' })]);
        await secondGet.promise;
      });
      const state = qc.getQueryState(slaKeys.listSlaLevels(ME_ID));
      expectSafe(
        state?.fetchStatus === 'idle' &&
          !state.isInvalidated &&
          state.dataUpdatedAt === writeAt + delta,
        'GET sau ghi phải xong với đúng mốc đã đặt',
      );
      expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(true);
      await waitForSafe(
        () => screen.queryByTestId('sla-levels-retry-reload') !== null,
        'Mốc chưa vượt mốc ghi phải có nút Tải lại',
      );

      clock.now = writeAt + 1;
      fireEvent.click(screen.getByTestId('sla-levels-retry-reload'));
      await waitForSafe(
        () => !screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled,
        'GET mới hơn mốc ghi thì mở khóa',
      );
      expect(gets).toBe(3);
      expect(puts).toBe(1);
    },
  );

  it('11-16.5b: S5 post-write GET failure shows saved-but-reload-failed alert and retry ONLY calls GET', async () => {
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

    renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), {
      target: { value: 'Mức 10 mới' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    await screen.findByTestId('sla-levels-awaiting-reload');
    expect(levelPuts).toBe(1);
    const getsBeforeRetry = levelGets;

    fireEvent.click(screen.getByTestId('sla-levels-retry-reload'));
    await waitForSafe(() => levelGets === getsBeforeRetry + 1, 'Nút Tải lại phải gọi thêm một GET');
    expect(levelPuts).toBe(1);
    await waitFor(() => expect(screen.queryByTestId('sla-levels-awaiting-reload')).toBeNull());
    expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(false);
  });

  it('11-16.5c: S5 unmount AFTER entering awaiting_reload, remount, and receive fresh GET unlocks and returns to idle', async () => {
    const postWriteGet = createDeferred<SlaLevelDto[]>();
    let gets = 0;
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/sla/levels' && method === 'GET') {
        gets += 1;
        if (gets === 1) {
          return Promise.resolve([makeLevel(10, { name: 'Mức 10' })]);
        }
        return postWriteGet.promise;
      }
      if (path === '/sla/levels/10' && method === 'PUT') {
        return Promise.resolve(makeLevel(10, { name: 'Mức Mới' }));
      }
      return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
    });

    const qc = createTestQueryClient();
    const first = renderPage(['sla.manage'], qc);
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    fireEvent.change(await screen.findByTestId('sla-level-name'), {
      target: { value: 'Mức Mới' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

    await waitFor(() => expect(screen.queryByTestId('sla-level-name')).toBeNull());
    expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(true);

    first.unmount();
    renderPage(['sla.manage'], qc);
    expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(true);

    await act(async () => {
      postWriteGet.resolve([makeLevel(10, { name: 'Mức Mới' })]);
      await postWriteGet.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(false),
    );
    await act(async () => {
      await qc.invalidateQueries({
        queryKey: slaKeys.listSlaLevels(ME_ID),
        refetchType: 'none',
      });
    });
    expect(screen.getByTestId<HTMLButtonElement>('sla-level-create-btn').disabled).toBe(false);
  });

  it('11-16.7: S7 write resolving error after scope change closes modal and shows no error', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
    const updateMock = vi.fn(() => pendingUpdate.promise);
    const origUseMutations = slaQueries.useSlaLevelMutations;
    vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
      ...origUseMutations(),
      update: updateMock,
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/sla/levels'
        ? Promise.resolve([makeLevel(10, { name: 'Mức 10' })])
        : Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null }),
    );

    const { session } = renderPage();
    await screen.findByTestId('sla-level-row-10');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
    await screen.findByTestId('sla-level-name');
    fireEvent.change(screen.getByTestId('sla-level-name'), { target: { value: 'Mức S7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));

    session.setScopeGeneration(2);
    await act(async () => {
      pendingUpdate.resolve({
        status: 'error',
        error: new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'),
      });
      await pendingUpdate.promise;
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Lỗi trả về sau đổi thế hệ không được hiển thị',
    );
  });

  it.each([403, 404] as const)(
    '11-16.8a: S8 levels GET returning %i evicts cache and closes edit modal',
    async (status) => {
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

      const { queryClient } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức 10' }));
      await screen.findByTestId('sla-level-name');

      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
      });
      await waitForSafe(
        () => queryClient.getQueryData(slaKeys.listSlaLevels(ME_ID)) === undefined,
        '403/404 danh sách mức phải xóa cache',
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it.each([403, 404] as const)(
    '11-16.8b: levels GET returning %i also closes CREATE modal and evicts cache',
    async (status) => {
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

      const { queryClient } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByTestId('sla-level-create-btn'));
      await screen.findByTestId('sla-level-name');

      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
      });
      await waitForSafe(
        () => queryClient.getQueryData(slaKeys.listSlaLevels(ME_ID)) === undefined,
        '403/404 danh sách mức phải xóa cache khi đang mở hộp tạo',
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it.each([403, 404] as const)(
    '11-16.8c: saved notice with level name disappears on %i and stays hidden on Retry while pending or 500',
    async (status) => {
      let gets = 0;
      const retryPending = createDeferred<SlaLevelDto[]>();
      const secretLevelName = 'Mức Bảo Mật S8';
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        if (path === '/sla/levels' && method === 'GET') {
          gets += 1;
          if (gets === 1) {
            return Promise.resolve([makeLevel(10, { name: 'Mức Ban Đầu' })]);
          }
          if (gets === 2) {
            return Promise.resolve([makeLevel(10, { name: secretLevelName })]);
          }
          if (gets === 3) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          return retryPending.promise;
        }
        if (path === '/sla/levels/10' && method === 'PUT') {
          return Promise.resolve(makeLevel(10, { name: secretLevelName }));
        }
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      });

      const { queryClient } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức Ban Đầu' }));
      fireEvent.change(await screen.findByTestId('sla-level-name'), {
        target: { value: secretLevelName },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

      await screen.findByTestId('sla-levels-saved-notice');
      expectSafe(
        document.body.textContent?.includes(secretLevelName) === true,
        'Thông báo đã lưu phải hiện tên mức vừa lưu',
      );

      // Trigger 403/404 -> saved notice and level name disappear
      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
      });
      await waitForSafe(
        () =>
          screen.queryByTestId('sla-levels-saved-notice') === null &&
          !document.body.textContent?.includes(secretLevelName),
        '403/404 phải xóa ngay thông báo đã lưu chứa tên mức',
      );

      // Click Retry -> GET is pending -> saved notice must NOT reappear
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => expect(gets).toBe(4));
      expectSafe(
        screen.queryByTestId('sla-levels-saved-notice') === null &&
          !document.body.textContent?.includes(secretLevelName),
        'Khi bấm Thử lại và GET đang chờ không được hiện lại tên mức',
      );

      // Retry GET returns 500 -> saved notice must STILL NOT reappear
      await act(async () => {
        retryPending.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'err'));
        await retryPending.promise.catch(() => {});
      });
      await waitForSafe(
        () => document.body.textContent?.includes('Máy chủ gặp sự cố') === true,
        'GET 500 phải hiện lỗi chung',
      );
      expectSafe(
        screen.queryByTestId('sla-levels-saved-notice') === null &&
          !document.body.textContent?.includes(secretLevelName),
        'Khi GET thử lại trả 500 không được hiện lại thông báo đã lưu cũ',
      );
    },
  );

  it.each([
    [403, 'pending'],
    [404, 'pending'],
    [403, '200'],
    [404, '200'],
  ] as const)(
    '11-16.8d: %i arriving before submit handler sets saved notice prevents saved notice from ever appearing (Retry GET: %s)',
    async (status, retry) => {
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaLevelDto>>();
      const retryPending = createDeferred<SlaLevelDto[]>();
      const secretLevelName = 'Mức Đua 403';
      let gets = 0;

      const origUseMutations = slaQueries.useSlaLevelMutations;
      vi.spyOn(slaQueries, 'useSlaLevelMutations').mockImplementation(() => ({
        ...origUseMutations(),
        update: vi.fn(() => pendingUpdate.promise),
      }));
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/sla/levels') {
          gets += 1;
          if (gets === 1) {
            return Promise.resolve([makeLevel(10, { name: 'Mức Gốc' })]);
          }
          if (gets === 2) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          return retry === 'pending'
            ? retryPending.promise
            : Promise.resolve([makeLevel(10, { name: 'Mức Gốc' })]);
        }
        return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
      });

      const { queryClient } = renderPage();
      await screen.findByTestId('sla-level-row-10');
      fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức Gốc' }));
      fireEvent.change(await screen.findByTestId('sla-level-name'), {
        target: { value: secretLevelName },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));

      // 403/404 arrives BEFORE pendingUpdate resolves, then user clicks Retry (GET #3 pending)
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: slaKeys.listSlaLevels(ME_ID) });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => expect(gets).toBe(3));

      if (retry === '200') {
        // Cache lại có dữ liệu: chỉ còn mã lượt mở hộp chặn kết quả của PUT cũ.
        await screen.findByTestId('sla-level-row-10');
      }

      // Now update resolves succeeded while Retry GET #3 is pending or already done
      await act(async () => {
        pendingUpdate.resolve({
          status: 'succeeded',
          data: makeLevel(10, { name: secretLevelName }),
          writeCompletedAt: 2000,
        });
        await pendingUpdate.promise;
      });

      expectSafe(
        screen.queryByTestId('sla-levels-saved-notice') === null &&
          !document.body.textContent?.includes(secretLevelName),
        'Không được đặt thông báo đã lưu khi GET đã trả 403/404 trước đó (kể cả sau Thử lại)',
      );
    },
  );
});
