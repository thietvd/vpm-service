import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { SlaCommitmentDto, SlaLevelDto } from '@vpm/shared';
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
import { clearScopedWriteState } from '../../queries/scoped-write';
import { slaKeys } from '../../queries/sla';
import { vpmTheme } from '../../theme/theme';
import type { LevelFormModalProps } from './LevelFormModal';
import { SlaLevelsPage } from './SlaLevelsPage';

const ME_ID = 5;
const LIST_KEY = slaKeys.listSlaLevels(ME_ID);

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

function makeLevel(commitment: Partial<SlaCommitmentDto> = {}): SlaLevelDto {
  return {
    id: 10,
    name: 'Mức Vàng',
    active: true,
    commitments: {
      without_part: {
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
        ...commitment,
      },
      with_part: null,
    },
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
  };
}

type Write = { method: string; body: Record<string, unknown> };

/** `onGet` nhận số thứ tự GET danh sách (từ 1), `onWrite` nhận số thứ tự lệnh ghi (từ 1). */
function mockLevelsApi(
  onGet: (index: number) => Promise<SlaLevelDto[]>,
  onWrite: (index: number) => Promise<SlaLevelDto> = () => Promise.resolve(makeLevel()),
) {
  const api = { gets: 0, writes: [] as Write[] };
  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (path === '/sla/levels' && method === 'GET') {
      api.gets += 1;
      return onGet(api.gets);
    }
    if (path.startsWith('/sla/levels')) {
      api.writes.push({ method, body: opts?.body as Record<string, unknown> });
      return onWrite(api.writes.length);
    }
    return Promise.resolve({ screen_code: 'SLA-01', columns_json: null, filters_json: null });
  });
  return api;
}

function renderPage() {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions: ['sla.manage'] }),
    scopeGeneration: 1,
  });
  const queryClient = createTestQueryClient();
  const Wrapper = session.createWrapper(queryClient);
  render(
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
  return queryClient;
}

const staleError = () => new ApiRequestError(409, 'STALE_VERSION', 'stale');
const saveButton = (name = 'Lưu') => screen.getByRole<HTMLButtonElement>('button', { name });
const inputValue = (testId: string) => screen.getByTestId<HTMLInputElement>(testId).value;
const isPressed = (testId: string) =>
  screen.getByTestId(testId).getAttribute('aria-pressed') === 'true';

async function openEdit() {
  await screen.findByTestId('sla-level-row-10');
  fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức Vàng' }));
  await screen.findByTestId('sla-level-name');
}

function changeInput(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

describe('SLA-01 SlaLevelsPage: nguồn chưa sẵn sàng, xung đột và lỗi khi ghi', () => {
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
    { id: 'R-02b', order: 'GET nền phát sau 409 bị hủy có revert ngay sau khi bấm Tải bản mới' },
    { id: 'R-02c', order: 'GET nền phát sau 409 xong với v3 trước khi bấm Tải bản mới' },
  ])('$id: $order rồi hủy GET tải mới thì không nhận v3', async ({ id }) => {
    const put = createDeferred<SlaLevelDto>();
    const loadGet = createDeferred<SlaLevelDto[]>();
    const loadIndex = id === 'R-02b' ? 4 : 3;
    const api = mockLevelsApi(
      (index) =>
        // R-02b có thêm một GET nền đang chờ (GET 3) trước GET tải bản mới.
        index <= 2
          ? Promise.resolve([makeLevel()])
          : index <= loadIndex
            ? loadGet.promise
            : Promise.resolve([makeLevel({ version: 4, tat_hours: 9 })]),
      () => put.promise,
    );
    const queryClient = renderPage();
    await openEdit();
    changeInput('sla-without_part-response_hours', '1.5');
    fireEvent.click(saveButton());

    await act(async () => {
      put.reject(staleError());
      await put.promise.catch(() => {});
    });

    const loadButton = await screen.findByTestId('stale-load-latest');
    // GET nền phát sau 409 gỡ dấu cũ mà 409 đã đặt, nên lúc bấm phải đánh dấu lại.
    await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
    expect(api.gets).toBe(2);
    expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(false);
    if (id === 'R-02b') {
      // GET này bắt đầu khi v3 lại hợp lệ nên trạng thái khôi phục của nó là v3 hợp lệ.
      act(() => {
        void queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      expect(api.gets).toBe(3);
    }
    await act(async () => {
      fireEvent.click(loadButton);
      if (id === 'R-02b') {
        await queryClient.cancelQueries({ queryKey: ['sla'] }, { revert: true });
      }
    });
    await waitFor(() => expect(api.gets).toBe(loadIndex));
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: ['sla'] }, { revert: true });
    });
    await waitForSafe(
      () =>
        screen.queryByTestId('stale-merge') !== null ||
        screen.queryByTestId('stale-retry-load') !== null,
      'Lần tải bản mới phải kết thúc',
    );

    expectSafe(
      screen.queryByTestId('stale-merge') === null,
      'Không được nhận v3 khôi phục từ cache làm bản mới',
    );
    expect(inputValue('sla-without_part-response_hours')).toBe('1.5');
    expect(saveButton().disabled).toBe(true);

    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await waitForSafe(
      () => screen.queryByTestId('stale-merge') !== null,
      'Thử lại thành công thì được chọn Ghép',
    );
    expect(api.writes).toHaveLength(1);
  });

  it('#177: GET nền phát trước 409 về muộn với v3 thì đóng, mở lại vẫn không dựng nháp từ v3', async () => {
    const put = createDeferred<SlaLevelDto>();
    const late = createDeferred<SlaLevelDto[]>();
    const latest = makeLevel({ version: 4, tat_hours: 9 });
    const api = mockLevelsApi(
      (index) =>
        [Promise.resolve([makeLevel()]), late.promise][index - 1] ?? Promise.resolve([latest]),
      () => put.promise,
    );
    const queryClient = renderPage();
    await openEdit();
    changeInput('sla-without_part-response_hours', '1.5');
    fireEvent.click(saveButton());
    await waitForSafe(() => api.writes.length === 1, 'Phải gửi PUT');
    act(() => {
      void queryClient.refetchQueries({ queryKey: LIST_KEY });
    });
    expect(api.gets).toBe(2);
    await act(async () => {
      put.reject(staleError());
      await put.promise.catch(() => {});
    });
    await screen.findByTestId('stale-load-latest');
    await act(async () => {
      late.resolve([makeLevel()]);
      await late.promise;
    });
    fireEvent.click(saveButton('Hủy'));
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa mức SLA Mức Vàng' }));
    await screen.findByRole('dialog');
    expect(screen.queryByTestId('sla-level-name')).toBeNull();
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('sla-level-retry-base'));
    await screen.findByTestId('sla-level-name');
    expect(inputValue('sla-without_part-tat_hours')).toBe('9');
    expect(api.writes).toHaveLength(1);
  });

  it.each(['tạo', 'sửa, đã có nháp', 'sửa, chưa dựng nháp'] as const)(
    '#179-2: hộp %s: đang tải thì báo và khóa nút Thử lại, tải lỗi thì trả tiêu điểm, không giành của người dùng',
    async (kind) => {
      const nextGets: Array<() => Promise<SlaLevelDto[]>> = [];
      const api = mockLevelsApi(() => nextGets.shift()?.() ?? Promise.resolve([makeLevel()]));
      const queryClient = renderPage();
      await screen.findByTestId('sla-level-row-10');
      const markStale = () =>
        act(() => queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' }));
      if (kind === 'tạo') {
        fireEvent.click(screen.getByTestId('sla-level-create-btn'));
        await screen.findByTestId('sla-level-name');
        await markStale();
      } else if (kind === 'sửa, đã có nháp') {
        await openEdit();
        await markStale();
      } else {
        await markStale();
        fireEvent.click(screen.getByRole('button', { name: 'Sửa mức SLA Mức Vàng' }));
        await screen.findByRole('dialog');
      }

      const retry = () => screen.queryByTestId<HTMLButtonElement>('sla-level-retry-base');
      const canRetry = () => retry()?.disabled === false;
      const says = (text: string) =>
        retry()?.closest('[role="alert"]')?.textContent?.includes(text) === true;
      const unavailable =
        kind === 'tạo' ? 'Chưa có danh sách mức SLA mới nhất' : 'Chưa có bản mới nhất của mức SLA';
      const inDialog = () => screen.getByRole('dialog').contains(document.activeElement);
      /** Bấm nút đang giữ tiêu điểm, trả hàm kết thúc lần tải. */
      const pressRetry = async () => {
        const get = createDeferred<SlaLevelDto[]>();
        nextGets.push(() => get.promise);
        const before = api.gets;
        fireEvent.click(document.activeElement!);
        await waitForSafe(() => api.gets === before + 1 && !canRetry(), 'Phải tải và khóa nút');
        // Trình duyệt thật bỏ tiêu điểm khỏi phần tử bị khóa, jsdom thì không: phải ở chỗ dùng được.
        expectSafe(
          inDialog() && !document.activeElement!.matches(':disabled'),
          'Đang tải thì tiêu điểm phải ở phần tử còn dùng được trong hộp',
        );
        if (kind === 'sửa, chưa dựng nháp') {
          expectSafe(retry() === null, 'Chưa có nháp thì đang tải chỉ hiện khung chờ');
        } else {
          expectSafe(
            says('Đang tải...') && !says(unavailable) && retry()!.disabled,
            'Đang tải thì phải báo đang tải và khóa nút',
          );
          fireEvent.click(retry()!);
          expect(api.gets).toBe(before + 1);
        }
        return (outcome: 'lỗi' | 'xong') =>
          act(async () => {
            if (outcome === 'lỗi') {
              get.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
            } else {
              get.resolve([makeLevel()]);
            }
            await get.promise.catch(() => undefined);
          });
      };

      await waitForSafe(canRetry, 'Phải hiện nút Thử lại');
      expectSafe(says(unavailable) && !says('Đang tải...'), 'Chưa tải thì phải yêu cầu tải lại');
      act(() => retry()!.focus());
      let finish = await pressRetry();
      await finish('lỗi');
      await waitForSafe(canRetry, 'Tải lỗi thì nút phải mở lại');
      expectSafe(document.activeElement === retry(), 'Tải lỗi thì tiêu điểm phải ở nút Thử lại');

      finish = await pressRetry();
      const elsewhere = screen.getByRole('button', { name: 'Hủy' });
      act(() => elsewhere.focus());
      await finish('lỗi');
      await waitForSafe(canRetry, 'Tải lỗi lần hai thì nút phải mở lại');
      expectSafe(
        document.activeElement === elsewhere,
        'Người dùng đã sang chỗ khác thì không được giành lại tiêu điểm',
      );

      act(() => retry()!.focus());
      finish = await pressRetry();
      await finish('xong');
      await screen.findByTestId('sla-level-name');
      await waitForSafe(() => retry() === null, 'Tải xong thì khối Thử lại phải biến mất');
      expectSafe(inDialog(), 'Tải xong thì tiêu điểm phải vẫn trong hộp');
    },
  );

  describe('N-01: hộp tạo khi danh sách chưa sẵn sàng', () => {
    const postCount = (api: { writes: Write[] }) =>
      api.writes.filter((write) => write.method === 'POST').length;

    async function openCreateWithDraft() {
      fireEvent.click(screen.getByTestId('sla-level-create-btn'));
      await screen.findByTestId('sla-level-name');
      changeInput('sla-level-name', 'Mức Nháp');
    }

    /** Gọi thẳng hàm gửi, không qua nút Lưu đang khóa. */
    async function callSubmit() {
      const { onSubmit, target } = modalSpy.props!;
      await act(async () => {
        onSubmit({
          kind: 'create',
          openSeq: target.openSeq,
          input: { name: 'Mức Nháp', active: true },
        });
        await Promise.resolve();
      });
    }

    async function expectSavesOnceAfterReady(api: { writes: Write[] }) {
      await waitForSafe(() => !saveButton().disabled, 'Danh sách sẵn sàng thì Lưu mở lại');
      expect(inputValue('sla-level-name')).toBe('Mức Nháp');
      fireEvent.click(saveButton());
      await waitForSafe(() => postCount(api) === 1, 'Lưu lại phải gửi đúng một POST');
    }

    it('bị đánh dấu cũ sau 409: 0 POST, khóa Lưu, giữ nháp, tải lại trong hộp thì lưu được', async () => {
      const api = mockLevelsApi(
        () => Promise.resolve([makeLevel()]),
        (index) => (index === 1 ? Promise.reject(staleError()) : Promise.resolve(makeLevel())),
      );
      renderPage();
      await openEdit();
      changeInput('sla-without_part-tat_hours', '7');
      fireEvent.click(saveButton());
      await screen.findByTestId('stale-load-latest');
      fireEvent.click(saveButton('Hủy'));

      await openCreateWithDraft();
      await callSubmit();
      expect(postCount(api)).toBe(0);
      expect(saveButton().disabled).toBe(true);
      expect(inputValue('sla-level-name')).toBe('Mức Nháp');
      expect(api.gets).toBe(1);

      await waitForSafe(
        () => screen.queryByTestId('sla-level-retry-base') !== null,
        'Hộp tạo bị chặn phải có nút Tải lại',
      );
      fireEvent.click(screen.getByTestId('sla-level-retry-base'));
      await expectSavesOnceAfterReady(api);
    });

    it('đang tải: 0 POST, khóa Lưu, giữ nháp, tải xong thì lưu được', async () => {
      const pendingGet = createDeferred<SlaLevelDto[]>();
      const api = mockLevelsApi((index) =>
        index === 2 ? pendingGet.promise : Promise.resolve([makeLevel()]),
      );
      const queryClient = renderPage();
      await screen.findByTestId('sla-level-row-10');
      await openCreateWithDraft();
      act(() => {
        void queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      expect(queryClient.getQueryState(LIST_KEY)?.fetchStatus).toBe('fetching');

      await callSubmit();
      expect(postCount(api)).toBe(0);
      expect(saveButton().disabled).toBe(true);
      expect(inputValue('sla-level-name')).toBe('Mức Nháp');

      await act(async () => {
        pendingGet.resolve([makeLevel()]);
        await pendingGet.promise;
      });
      await expectSavesOnceAfterReady(api);
    });

    it('vừa lỗi: 0 POST, khóa Lưu, giữ nháp, tải lại trong hộp thì lưu được', async () => {
      const api = mockLevelsApi((index) =>
        index === 2
          ? Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'))
          : Promise.resolve([makeLevel()]),
      );
      const queryClient = renderPage();
      await screen.findByTestId('sla-level-row-10');
      await openCreateWithDraft();
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      expect(queryClient.getQueryState(LIST_KEY)?.status).toBe('error');

      await callSubmit();
      expect(postCount(api)).toBe(0);
      expect(saveButton().disabled).toBe(true);
      expect(inputValue('sla-level-name')).toBe('Mức Nháp');

      await waitForSafe(
        () => screen.queryByTestId('sla-level-retry-base') !== null,
        'Hộp tạo bị chặn phải có nút Tải lại',
      );
      fireEvent.click(screen.getByTestId('sla-level-retry-base'));
      await expectSavesOnceAfterReady(api);
    });
  });

  describe('R-03: nguồn đổi khi mới chọn một trong hai ô xung đột', () => {
    const HANDLING = 'without_part.handling_hours';
    const TAT = 'without_part.tat_hours';

    /** GET 1 là v3, GET 2 là v4 (bản mới được chốt), từ GET 3 là v5. */
    async function openPartlyResolved() {
      const versions = [
        makeLevel(),
        makeLevel({ version: 4, handling_hours: 5, tat_hours: 10 }),
        makeLevel({ version: 5, handling_hours: 6, tat_hours: 12 }),
      ];
      const api = mockLevelsApi(
        (index) => Promise.resolve([versions[Math.min(index, 3) - 1]!]),
        (index) => (index === 1 ? Promise.reject(staleError()) : Promise.resolve(makeLevel())),
      );
      const queryClient = renderPage();
      await openEdit();
      changeInput('sla-without_part-handling_hours', '3.5');
      changeInput('sla-without_part-tat_hours', '7');
      fireEvent.click(saveButton());
      fireEvent.click(await screen.findByTestId('stale-load-latest'));
      fireEvent.click(await screen.findByTestId('stale-merge'));
      fireEvent.click(await screen.findByTestId(`stale-choose-mine-${HANDLING}`));
      return { api, queryClient };
    }

    function expectChoiceKeptAndLocked() {
      expectSafe(isPressed(`stale-choose-mine-${HANDLING}`), 'Phải giữ lựa chọn đã làm');
      expectSafe(
        !isPressed(`stale-choose-mine-${TAT}`) && !isPressed(`stale-choose-theirs-${TAT}`),
        'Ô chưa chọn vẫn phải chờ chọn',
      );
      expect(inputValue('sla-without_part-handling_hours')).toBe('3.5');
      expect(saveButton().disabled).toBe(true);
    }

    async function saveAndExpectFrozenBase(api: { writes: Write[] }) {
      fireEvent.click(saveButton());
      await waitForSafe(() => api.writes.length === 2, 'Bấm Lưu lại phải gửi thêm một PUT');
      const [sent] = api.writes[1]!.body['commitments'] as Array<Record<string, unknown>>;
      expect(sent!['base_version']).toBe(4);
      expect(sent!['handling_hours']).toBe(3.5);
      expect(sent!['tat_hours']).toBe(10);
    }

    it('(a) bị đánh dấu cũ bằng refetchType none: khóa Lưu, có nút Tải lại, giữ lựa chọn và bản gốc v4', async () => {
      const { api, queryClient } = await openPartlyResolved();
      const markStale = () =>
        act(async () => {
          await queryClient.invalidateQueries({ queryKey: LIST_KEY, refetchType: 'none' });
        });

      await markStale();
      expectChoiceKeptAndLocked();
      await waitForSafe(
        () => screen.queryByTestId('sla-level-retry-base') !== null,
        'Nguồn bị đánh dấu cũ phải có nút Tải lại trong hộp',
      );
      fireEvent.click(screen.getByTestId('sla-level-retry-base'));
      await waitForSafe(
        () => screen.queryByTestId('sla-level-retry-base') === null && api.gets === 3,
        'Tải lại xong thì hết nhắc tải lại',
      );
      expectChoiceKeptAndLocked();

      // Chọn hết trong lúc nguồn lại cũ: chỉ còn chốt nguồn giữ nút Lưu.
      await markStale();
      fireEvent.click(screen.getByTestId(`stale-choose-theirs-${TAT}`));
      expect(inputValue('sla-without_part-tat_hours')).toBe('10');
      expect(saveButton().disabled).toBe(true);
      fireEvent.click(screen.getByTestId('sla-level-retry-base'));
      await waitForSafe(() => !saveButton().disabled, 'Chọn hết và nguồn sẵn sàng thì Lưu mở');
      await saveAndExpectFrozenBase(api);
    });

    it('(b) GET nền thành công: giữ lựa chọn và bản gốc v4, Lưu khóa đến khi chọn hết', async () => {
      const { api, queryClient } = await openPartlyResolved();
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: LIST_KEY });
      });
      expect(api.gets).toBe(3);
      expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(false);
      expectChoiceKeptAndLocked();

      fireEvent.click(screen.getByTestId(`stale-choose-theirs-${TAT}`));
      expect(inputValue('sla-without_part-tat_hours')).toBe('10');
      expect(saveButton().disabled).toBe(false);
      await saveAndExpectFrozenBase(api);
    });
  });

  it.each([
    {
      status: 404,
      error: new ApiRequestError(404, 'NOT_FOUND', 'raw level 404'),
      vi: 'Không tìm thấy dữ liệu yêu cầu',
      en: 'not found',
      forbidden: ['raw level 404', 'NOT_FOUND'],
    },
    {
      status: 429,
      error: new ApiRequestError(429, 'RATE_LIMITED', 'raw level 429', {
        reason: 'LOCK_TIMEOUT',
        current_version: 7654321,
      }),
      vi: 'Hệ thống đang bận xử lý dữ liệu liên quan',
      en: 'related data',
      forbidden: ['raw level 429', 'RATE_LIMITED', 'LOCK_TIMEOUT', '7654321'],
    },
  ])(
    'R-09: PUT mức trả $status thì hiện câu dịch vi/en, không lộ dữ liệu thô, giữ nháp và lưu lại được',
    async ({ error, vi: viText, en: enText, forbidden }) => {
      const api = mockLevelsApi(
        () => Promise.resolve([makeLevel()]),
        () => Promise.reject(error),
      );
      renderPage();
      await openEdit();
      changeInput('sla-level-name', 'Mức Giữ Nháp');
      fireEvent.click(saveButton());

      const shows = (text: string) => document.body.textContent?.includes(text) === true;
      await waitForSafe(() => shows(viText), 'Lỗi PUT mức phải hiện câu dịch tiếng Việt');
      expectSafe(!forbidden.some(shows), 'Tiếng Việt không được lộ message, mã lỗi hay phiên bản');
      expect(inputValue('sla-level-name')).toBe('Mức Giữ Nháp');
      expect(saveButton().disabled).toBe(false);

      await act(async () => {
        await i18n.changeLanguage('en');
      });
      expectSafe(shows(enText), 'Lỗi PUT mức phải đổi sang tiếng Anh');
      expectSafe(!forbidden.some(shows), 'Tiếng Anh không được lộ message, mã lỗi hay phiên bản');

      fireEvent.click(saveButton('Save'));
      await waitForSafe(() => api.writes.length === 2, 'Bấm Lưu lại phải gửi thêm một PUT');
      expect(api.writes[1]!.body['name']).toBe('Mức Giữ Nháp');
    },
  );
});
