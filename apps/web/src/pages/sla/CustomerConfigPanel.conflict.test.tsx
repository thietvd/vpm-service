import { MantineProvider } from '@mantine/core';
import { onlineManager } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { CustomerDto, SlaConfigDto } from '@vpm/shared';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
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
import { CustomerConfigPanel } from './CustomerConfigPanel';
import type { StaleVersionPanelProps } from './StaleVersionPanel';

const stalePanelSpy: { props: StaleVersionPanelProps | null } = { props: null };

vi.mock('./StaleVersionPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./StaleVersionPanel')>();
  return {
    ...actual,
    StaleVersionPanel: function WrappedStaleVersionPanel(props: StaleVersionPanelProps) {
      stalePanelSpy.props = props;
      return <actual.StaleVersionPanel {...props} />;
    },
  };
});

const ME_ID = 5;
const CONFIG_KEY = slaKeys.getSlaConfig(ME_ID, 101);

const CUSTOMER_A: CustomerDto = {
  id: 101,
  name: 'Ngân hàng A',
  alias: 'NHA',
  level: 'VIP',
  email: 'a@example.com',
  register_address: 'Số 1 Đường Mẫu, Hà Nội',
  active: true,
  version: 1,
  created_at: '2026-12-20T08:00:00+07:00',
  updated_at: '2026-12-20T08:00:00+07:00',
};

const CUSTOMER_B: CustomerDto = { ...CUSTOMER_A, id: 102, name: 'Ngân hàng B', alias: 'NHB' };

function makeConfig(version: number, overrides: Partial<SlaConfigDto> = {}): SlaConfigDto {
  return {
    customer_id: 101,
    feedback_threshold_minutes: 30,
    early_arrival_warn_minutes: 180,
    subtract_pause: false,
    running_hours_per_day: 13,
    rule_version: version,
    is_default: false,
    ...overrides,
  };
}

/** `onGet` và `onPut` nhận số thứ tự lệnh gọi, tính từ 1. */
function mockConfigApi(
  onGet: (index: number) => Promise<SlaConfigDto>,
  onPut: (index: number) => Promise<SlaConfigDto>,
) {
  const api = { gets: 0, putBodies: [] as Array<Record<string, unknown>> };
  vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
    if (path === '/customers/101/sla-config' && method === 'GET') {
      api.gets += 1;
      return onGet(api.gets);
    }
    if (path === '/customers/101/sla-config' && method === 'PUT') {
      api.putBodies.push(opts?.body as Record<string, unknown>);
      return onPut(api.putBodies.length);
    }
    if (path === '/customers/102/sla-config') {
      return Promise.resolve(makeConfig(1, { customer_id: 102 }));
    }
    return Promise.resolve({ items: [CUSTOMER_A, CUSTOMER_B], total: 2 });
  });
  return api;
}

async function selectCustomer(name: string) {
  const input = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
  await waitForSafe(() => !input.disabled, 'Ô chọn khách hàng phải dùng được');
  fireEvent.click(input);
  fireEvent.click(await screen.findByRole('option', { name }));
}

function renderPanel() {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions: ['sla.manage', 'customer.view'] }),
    scopeGeneration: 1,
  });
  const queryClient = createTestQueryClient();
  const Wrapper = session.createWrapper(queryClient);
  render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <CustomerConfigPanel />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );
  return { queryClient, session };
}

async function renderPanelWithCustomer() {
  const { queryClient } = renderPanel();
  await selectCustomer('Ngân hàng A');
  await screen.findByTestId('sla-config-feedback');
  return queryClient;
}

const staleError = () => new ApiRequestError(409, 'STALE_VERSION', 'stale');
const saveButton = () => screen.getByTestId<HTMLButtonElement>('sla-config-save');
const inputValue = (testId: string) => screen.getByTestId<HTMLInputElement>(testId).value;
const isPressed = (testId: string) =>
  screen.getByTestId(testId).getAttribute('aria-pressed') === 'true';

function changeInput(testId: string, value: string) {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

/** Hàm gửi mà React đang gắn vào biểu mẫu, để gọi lại sau khi màn đã sang lượt nháp khác. */
function holdFormSubmit(): () => void {
  const form = screen.getByTestId('sla-config-form');
  const propsKey = Object.keys(form).find((key) => key.startsWith('__reactProps$'));
  const props = (form as unknown as Record<string, unknown>)[propsKey!] as {
    onSubmit: (event: { preventDefault: () => void }) => void;
  };
  return () => props.onSubmit({ preventDefault: () => {} });
}

describe('SLA-01 CustomerConfigPanel: hủy chồng và nguồn đổi khi đang chọn xung đột', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    stalePanelSpy.props = null;
    clearScopedWriteState();
    media = mockMediaWidth(80);
    Element.prototype.scrollIntoView = vi.fn();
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
    const put = createDeferred<SlaConfigDto>();
    const loadGet = createDeferred<SlaConfigDto>();
    const loadIndex = id === 'R-02b' ? 4 : 3;
    const api = mockConfigApi(
      (index) =>
        // R-02b có thêm một GET nền đang chờ (GET 3) trước GET tải bản mới.
        index <= 2
          ? Promise.resolve(makeConfig(3))
          : index <= loadIndex
            ? loadGet.promise
            : Promise.resolve(makeConfig(4, { running_hours_per_day: 17 })),
      () => put.promise,
    );
    const queryClient = await renderPanelWithCustomer();
    changeInput('sla-config-feedback', '45');
    fireEvent.click(saveButton());

    await act(async () => {
      put.reject(staleError());
      await put.promise.catch(() => {});
    });

    const loadButton = await screen.findByTestId('stale-load-latest');
    // GET nền phát sau 409 gỡ dấu cũ mà 409 đã đặt, nên lúc bấm phải đánh dấu lại.
    await act(() => queryClient.refetchQueries({ queryKey: CONFIG_KEY }));
    expect(api.gets).toBe(2);
    expect(queryClient.getQueryState(CONFIG_KEY)?.isInvalidated).toBe(false);
    if (id === 'R-02b') {
      // GET này bắt đầu khi v3 lại hợp lệ nên trạng thái khôi phục của nó là v3 hợp lệ.
      act(() => {
        void queryClient.refetchQueries({ queryKey: CONFIG_KEY });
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
    expect(inputValue('sla-config-feedback')).toBe('45');
    expect(saveButton().disabled).toBe(true);

    fireEvent.click(screen.getByTestId('stale-retry-load'));
    await waitForSafe(
      () => screen.queryByTestId('stale-merge') !== null,
      'Thử lại thành công thì được chọn Ghép',
    );
    expect(api.putBodies).toHaveLength(1);
  });

  it.each(['về trước khi đổi khách hàng', 'chưa về lúc đổi khách hàng'] as const)(
    '#177: GET nền phát trước 409 mang v3 %s, chọn lại khách hàng mà GET mới bị hủy thì không dựng nháp từ v3',
    async (late) => {
      const put = createDeferred<SlaConfigDto>();
      const background = createDeferred<SlaConfigDto>();
      const reselect = createDeferred<SlaConfigDto>();
      const api = mockConfigApi(
        (index) =>
          [Promise.resolve(makeConfig(3)), background.promise, reselect.promise][index - 1] ??
          Promise.resolve(makeConfig(4, { running_hours_per_day: 17 })),
        () => put.promise,
      );
      const queryClient = await renderPanelWithCustomer();
      changeInput('sla-config-feedback', '45');
      fireEvent.click(saveButton());
      await waitForSafe(() => api.putBodies.length === 1, 'Phải gửi PUT');
      act(() => {
        void queryClient.refetchQueries({ queryKey: CONFIG_KEY });
      });
      expect(api.gets).toBe(2);
      await act(async () => {
        put.reject(staleError());
        await put.promise.catch(() => {});
      });
      await screen.findByTestId('stale-load-latest');
      if (late === 'về trước khi đổi khách hàng') {
        await act(async () => {
          background.resolve(makeConfig(3));
          await background.promise;
        });
      }

      await selectCustomer('Ngân hàng B');
      fireEvent.click(await screen.findByTestId('sla-config-unsaved-confirm'));
      await screen.findByTestId('sla-config-feedback');
      await selectCustomer('Ngân hàng A');
      await waitForSafe(() => api.gets === 3, 'Chọn lại khách hàng phải phát GET mới');
      // Hủy đưa cache về trạng thái lúc GET này bắt đầu: phải là v3 đã đánh dấu cũ.
      await act(() => queryClient.cancelQueries({ queryKey: CONFIG_KEY }));
      expect(queryClient.getQueryState(CONFIG_KEY)?.fetchStatus).toBe('idle');
      expectSafe(
        screen.queryByTestId('sla-config-feedback') === null,
        'Chưa có bản mới thì không được dựng biểu mẫu',
      );

      fireEvent.click(await screen.findByTestId('sla-config-retry-base'));
      await screen.findByTestId('sla-config-feedback');
      expect(api.gets).toBe(4);
      expect(inputValue('sla-config-running-hours')).toBe('17');
      expectSafe(
        screen.queryByTestId('sla-config-retry-base') === null,
        'Không được hiện nút Thử lại',
      );
      expect(api.putBodies).toHaveLength(1);
    },
  );

  it.each(['đã có nháp', 'chưa có nháp'] as const)(
    '#179-2: %s: đang tải thì báo và khóa nút Thử lại, tải lỗi thì trả tiêu điểm, không giành của người dùng',
    async (draft) => {
      const nextGets: Array<() => Promise<SlaConfigDto>> = [];
      const api = mockConfigApi(
        () => nextGets.shift()?.() ?? Promise.resolve(makeConfig(3)),
        () => Promise.resolve(makeConfig(4)),
      );
      const { queryClient } = renderPanel();
      if (draft === 'đã có nháp') {
        await selectCustomer('Ngân hàng A');
        await screen.findByTestId('sla-config-feedback');
        await act(() =>
          queryClient.invalidateQueries({ queryKey: CONFIG_KEY, refetchType: 'none' }),
        );
      } else {
        nextGets.push(() => createDeferred<SlaConfigDto>().promise);
        await selectCustomer('Ngân hàng A');
        await waitForSafe(() => api.gets === 1, 'Chọn khách hàng phải phát GET');
        await act(() => queryClient.cancelQueries({ queryKey: CONFIG_KEY }));
      }

      const retry = () => screen.queryByTestId<HTMLButtonElement>('sla-config-retry-base');
      const canRetry = () => retry()?.disabled === false;
      const says = (text: string) =>
        retry()?.closest('[role="alert"]')?.textContent?.includes(text) === true;
      const inPanel = () => screen.getByTestId('sla-config-panel').contains(document.activeElement);
      /** Bấm nút đang giữ tiêu điểm, trả hàm kết thúc lần tải. */
      const pressRetry = async () => {
        const get = createDeferred<SlaConfigDto>();
        nextGets.push(() => get.promise);
        const before = api.gets;
        fireEvent.click(document.activeElement!);
        await waitForSafe(() => api.gets === before + 1 && !canRetry(), 'Phải tải và khóa nút');
        // Trình duyệt thật bỏ tiêu điểm khỏi phần tử bị khóa, jsdom thì không: phải ở chỗ dùng được.
        expectSafe(
          inPanel() && !document.activeElement!.matches(':disabled'),
          'Đang tải thì tiêu điểm phải ở phần tử còn dùng được trong khối',
        );
        if (draft === 'chưa có nháp') {
          expectSafe(retry() === null, 'Chưa có nháp thì đang tải chỉ hiện khung chờ');
        } else {
          expectSafe(
            says('Đang tải...') && !says('Chưa có bản mới nhất') && retry()!.disabled,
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
              get.resolve(makeConfig(3));
            }
            await get.promise.catch(() => undefined);
          });
      };

      await waitForSafe(canRetry, 'Phải hiện nút Thử lại');
      expectSafe(
        says('Chưa có bản mới nhất') && !says('Đang tải...'),
        'Chưa tải thì phải yêu cầu tải lại',
      );
      act(() => retry()!.focus());
      let finish = await pressRetry();
      await finish('lỗi');
      await waitForSafe(canRetry, 'Tải lỗi thì nút phải mở lại');
      expectSafe(document.activeElement === retry(), 'Tải lỗi thì tiêu điểm phải ở nút Thử lại');
      if (draft === 'chưa có nháp') {
        expectSafe(says('Máy chủ gặp sự cố'), 'Chưa có nháp mà tải lỗi thì phải nêu lỗi');
      }

      finish = await pressRetry();
      const elsewhere = screen.getByRole('textbox', { name: 'Tìm khách hàng' });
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
      await screen.findByTestId('sla-config-feedback');
      await waitForSafe(() => retry() === null, 'Tải xong thì khối Thử lại phải biến mất');
      expectSafe(inPanel(), 'Tải xong thì tiêu điểm phải vẫn trong khối');
    },
  );

  describe('#179-2: bị từ chối hoặc đổi khách hàng lúc đang tải lại', () => {
    const retry = () => screen.queryByTestId<HTMLButtonElement>('sla-config-retry-base');
    const isRetryFocused = () => retry() !== null && document.activeElement === retry();

    it.each([403, 404] as const)(
      'bấm Thử lại mà bị %i thì tiêu điểm về nút Thử lại mới, thử tiếp được',
      async (status) => {
        const gets = [createDeferred<SlaConfigDto>(), createDeferred<SlaConfigDto>()];
        const failWith = (index: number, code: number) =>
          act(async () => {
            gets[index]!.reject(new ApiRequestError(code, 'FORBIDDEN', 'raw denied'));
            await gets[index]!.promise.catch(() => undefined);
          });
        const api = mockConfigApi(
          (index) =>
            index === 1
              ? Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'))
              : (gets[index - 2]?.promise ?? Promise.resolve(makeConfig(3))),
          () => Promise.resolve(makeConfig(4)),
        );
        renderPanel();
        await selectCustomer('Ngân hàng A');
        await waitForSafe(() => retry()?.disabled === false, 'Tải lỗi thì phải có nút Thử lại');
        // Lượt đầu bị từ chối từ lỗi 500, lượt sau bị từ chối khi đang ở màn từ chối.
        for (const index of [0, 1]) {
          act(() => retry()!.focus());
          fireEvent.click(retry()!);
          await waitForSafe(() => api.gets === index + 2, 'Thử lại phải phát GET');
          expectSafe(
            document.activeElement ===
              screen.getByRole('region', { name: 'Cấu hình theo khách hàng' }),
            'Đang tải thì khối phải giữ tiêu điểm',
          );
          await failWith(index, status);
          await waitForSafe(isRetryFocused, 'Bị từ chối thì tiêu điểm phải về nút Thử lại');
          expectSafe(!retry()!.disabled, 'Bị từ chối thì nút phải bấm được');
        }
        fireEvent.click(retry()!);
        await screen.findByTestId('sla-config-feedback');
        expect(api.gets).toBe(4);
      },
    );

    it('[Hồi quy] đổi khách hàng lúc đang tải lại: GET của khách cũ và mới về không giành tiêu điểm', async () => {
      const oldGet = createDeferred<SlaConfigDto>();
      const api = mockConfigApi(
        (index) =>
          index === 1
            ? Promise.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'))
            : oldGet.promise,
        () => Promise.resolve(makeConfig(4)),
      );
      renderPanel();
      await selectCustomer('Ngân hàng A');
      await waitForSafe(() => retry()?.disabled === false, 'Tải lỗi thì phải có nút Thử lại');
      act(() => retry()!.focus());
      fireEvent.click(retry()!);
      await waitForSafe(() => api.gets === 2, 'Thử lại phải phát GET');
      const picker = screen.getByRole('combobox', { name: 'Khách hàng' });
      act(() => picker.focus());
      await selectCustomer('Ngân hàng B');
      await screen.findByTestId('sla-config-feedback');
      expectSafe(document.activeElement === picker, 'Khách mới tải xong không được dời tiêu điểm');
      await act(async () => {
        oldGet.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'raw 500'));
        await oldGet.promise.catch(() => undefined);
      });
      expectSafe(document.activeElement === picker, 'GET của khách cũ về không được dời tiêu điểm');
    });
  });

  describe('#177: chưa có nháp thì chỉ báo chưa tải được khi truy vấn đã dừng', () => {
    let observer: MutationObserver | null = null;

    /** Ghi lại mọi lần nút Thử lại được đưa vào trang, kể cả khi bị gỡ ngay sau đó. */
    function watchRetry() {
      const seen = { count: 0 };
      observer = new MutationObserver((records) => {
        for (const node of records.flatMap((record) => [...record.addedNodes])) {
          if (
            node instanceof Element &&
            (node.matches('[data-testid="sla-config-retry-base"]') ||
              node.querySelector('[data-testid="sla-config-retry-base"]') !== null)
          ) {
            seen.count += 1;
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return seen;
    }

    // Chạy cả khi ca đỏ, nên ca sau không còn bộ theo dõi của ca trước.
    afterEach(() => {
      observer?.disconnect();
      observer = null;
      onlineManager.setOnline(true);
    });

    it('tải bình thường, đổi khách hàng và chọn lại: không nháy nút Thử lại', async () => {
      const get = createDeferred<SlaConfigDto>();
      mockConfigApi(
        (index) => (index === 1 ? get.promise : Promise.resolve(makeConfig(4))),
        () => Promise.resolve(makeConfig(4)),
      );
      const seen = watchRetry();
      renderPanel();
      await selectCustomer('Ngân hàng A');
      expectSafe(
        screen.queryByTestId('sla-config-retry-base') === null,
        'Không được hiện nút Thử lại',
      );
      await act(async () => {
        get.resolve(makeConfig(3));
        await get.promise;
      });
      await screen.findByTestId('sla-config-feedback');
      await selectCustomer('Ngân hàng B');
      await screen.findByTestId('sla-config-feedback');
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-feedback');
      expect(seen.count).toBe(0);
    });

    it('mất mạng: truy vấn tạm dừng thì vẫn là đang tải, có mạng lại thì tự tải xong', async () => {
      const api = mockConfigApi(
        () => Promise.resolve(makeConfig(3)),
        () => Promise.resolve(makeConfig(4)),
      );
      const { queryClient } = renderPanel();
      const input = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
      await waitForSafe(() => !input.disabled, 'Ô chọn khách hàng phải dùng được');
      fireEvent.click(input);
      const option = await screen.findByRole('option', { name: 'Ngân hàng A' });
      act(() => onlineManager.setOnline(false));
      const seen = watchRetry();
      fireEvent.click(option);
      await waitForSafe(
        () => queryClient.getQueryState(CONFIG_KEY)?.fetchStatus === 'paused',
        'Mất mạng thì truy vấn phải tạm dừng',
      );
      expect(api.gets).toBe(0);
      act(() => onlineManager.setOnline(true));
      await screen.findByTestId('sla-config-feedback');
      expect(seen.count).toBe(0);
    });

    it('phiên đang kiểm lại nên truy vấn bị tắt: vẫn là đang tải, phiên sẵn sàng thì tự tải xong', async () => {
      const first = createDeferred<SlaConfigDto>();
      const api = mockConfigApi(
        (index) => (index === 1 ? first.promise : Promise.resolve(makeConfig(3))),
        () => Promise.resolve(makeConfig(4)),
      );
      const { queryClient, session } = renderPanel();
      const seen = watchRetry();
      await selectCustomer('Ngân hàng A');
      await waitForSafe(() => api.gets === 1, 'Chọn khách hàng phải phát GET');
      act(() => session.update({ isRevalidating: true }));
      await act(async () => {
        first.resolve(makeConfig(3));
        await first.promise;
      });
      await waitForSafe(
        () => queryClient.getQueryState(CONFIG_KEY)?.fetchStatus === 'idle',
        'GET của phiên chưa sẵn sàng phải bị bỏ',
      );
      expectSafe(
        screen.queryByTestId('sla-config-feedback') === null,
        'Chưa có bản mới thì không được dựng biểu mẫu',
      );
      act(() => session.update({ isRevalidating: false }));
      await screen.findByTestId('sla-config-feedback');
      expect(seen.count).toBe(0);
    });
  });

  describe('R-03: nguồn đổi khi mới chọn một trong hai ô xung đột', () => {
    const FEEDBACK = 'feedback_threshold_minutes';
    const RUNNING = 'running_hours_per_day';

    /** GET 1 là v3, GET 2 là v4 (bản mới được chốt), từ GET 3 là v5. */
    async function openPartlyResolved() {
      const versions = [
        makeConfig(3),
        makeConfig(4, { [FEEDBACK]: 90, [RUNNING]: 18 }),
        makeConfig(5, { [FEEDBACK]: 120, [RUNNING]: 20 }),
      ];
      const api = mockConfigApi(
        (index) => Promise.resolve(versions[Math.min(index, 3) - 1]!),
        (index) => (index === 1 ? Promise.reject(staleError()) : Promise.resolve(makeConfig(6))),
      );
      const queryClient = await renderPanelWithCustomer();
      changeInput('sla-config-feedback', '60');
      changeInput('sla-config-running-hours', '15');
      fireEvent.click(saveButton());
      fireEvent.click(await screen.findByTestId('stale-load-latest'));
      fireEvent.click(await screen.findByTestId('stale-merge'));
      fireEvent.click(await screen.findByTestId(`stale-choose-mine-${FEEDBACK}`));
      return { api, queryClient };
    }

    function expectChoiceKeptAndLocked() {
      expectSafe(
        screen.queryByTestId('stale-version-panel') !== null &&
          isPressed(`stale-choose-mine-${FEEDBACK}`),
        'Phải giữ lựa chọn đã làm',
      );
      expectSafe(
        !isPressed(`stale-choose-mine-${RUNNING}`) && !isPressed(`stale-choose-theirs-${RUNNING}`),
        'Ô chưa chọn vẫn phải chờ chọn',
      );
      expect(inputValue('sla-config-feedback')).toBe('60');
      expect(saveButton().disabled).toBe(true);
    }

    async function saveAndExpectFrozenBase(api: { putBodies: Array<Record<string, unknown>> }) {
      fireEvent.click(saveButton());
      await waitFor(() => expect(api.putBodies).toHaveLength(2));
      expect(api.putBodies[1]).toStrictEqual({
        feedback_threshold_minutes: 60,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 18,
        base_version: 4,
      });
    }

    it('(a) bị đánh dấu cũ bằng refetchType none: khóa Lưu, có nút Tải lại, giữ lựa chọn và bản gốc v4', async () => {
      const { api, queryClient } = await openPartlyResolved();
      const markStale = () =>
        act(async () => {
          await queryClient.invalidateQueries({ queryKey: CONFIG_KEY, refetchType: 'none' });
        });

      await markStale();
      expectChoiceKeptAndLocked();
      await waitForSafe(
        () => screen.queryByTestId('sla-config-retry-base') !== null,
        'Nguồn bị đánh dấu cũ phải có nút Tải lại',
      );
      fireEvent.click(screen.getByTestId('sla-config-retry-base'));
      await waitForSafe(
        () => screen.queryByTestId('sla-config-retry-base') === null && api.gets === 3,
        'Tải lại xong thì hết nhắc tải lại',
      );
      expectChoiceKeptAndLocked();

      // Chọn hết trong lúc nguồn lại cũ: chỉ còn chốt nguồn giữ nút Lưu.
      await markStale();
      fireEvent.click(screen.getByTestId(`stale-choose-theirs-${RUNNING}`));
      expect(inputValue('sla-config-running-hours')).toBe('18');
      expect(saveButton().disabled).toBe(true);
      fireEvent.click(screen.getByTestId('sla-config-retry-base'));
      await waitForSafe(() => !saveButton().disabled, 'Chọn hết và nguồn sẵn sàng thì Lưu mở');
      await saveAndExpectFrozenBase(api);
    });

    it('(b) GET nền thành công: giữ lựa chọn và bản gốc v4, Lưu khóa đến khi chọn hết', async () => {
      const { api, queryClient } = await openPartlyResolved();
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: CONFIG_KEY });
      });
      expect(api.gets).toBe(3);
      expect(queryClient.getQueryState(CONFIG_KEY)?.isInvalidated).toBe(false);
      expectChoiceKeptAndLocked();

      fireEvent.click(screen.getByTestId(`stale-choose-theirs-${RUNNING}`));
      expect(inputValue('sla-config-running-hours')).toBe('18');
      expect(saveButton().disabled).toBe(false);
      await saveAndExpectFrozenBase(api);
    });
  });

  describe('N-03: callback giữ từ trước khi ghép không còn tác dụng sau khi ghép', () => {
    const FEEDBACK = 'feedback_threshold_minutes';

    const loadLatest = async () => {
      fireEvent.click(await screen.findByTestId('stale-load-latest'));
      await screen.findByTestId('stale-merge');
    };

    it.each(['Bỏ', 'Ghép', 'Lưu'] as const)(
      'gọi lại %s cũ sau khi đã ghép, chọn xong và sửa thêm: nháp không đổi, 0 PUT',
      async (held) => {
        const api = mockConfigApi(
          (index) =>
            Promise.resolve(
              index === 1
                ? makeConfig(3)
                : makeConfig(4, { [FEEDBACK]: 90, early_arrival_warn_minutes: 240 }),
            ),
          () => Promise.reject(staleError()),
        );
        await renderPanelWithCustomer();
        changeInput('sla-config-feedback', '60');
        const oldSave = holdFormSubmit();
        fireEvent.click(saveButton());
        await loadLatest();
        const { onDiscard, onMerge } = stalePanelSpy.props!;
        const callOld = { Bỏ: onDiscard, Ghép: onMerge, Lưu: oldSave }[held];

        fireEvent.click(screen.getByTestId('stale-merge'));
        fireEvent.click(await screen.findByTestId(`stale-choose-mine-${FEEDBACK}`));
        changeInput('sla-config-running-hours', '16');
        await act(async () => {
          callOld();
          await Promise.resolve();
        });

        expect(inputValue('sla-config-feedback')).toBe('60');
        expect(inputValue('sla-config-warn')).toBe('240');
        expect(inputValue('sla-config-running-hours')).toBe('16');
        expect(api.putBodies).toHaveLength(1);
      },
    );

    it('gọi lại Chọn của lần ghép trước sau lần ghép thứ hai: nháp và lựa chọn không đổi, 0 PUT', async () => {
      const api = mockConfigApi(
        (index) => Promise.resolve(makeConfig(index + 2, { [FEEDBACK]: 30 * index })),
        () => Promise.reject(staleError()),
      );
      await renderPanelWithCustomer();
      changeInput('sla-config-feedback', '45');
      fireEvent.click(saveButton());
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      const chooseMine = await screen.findByTestId(`stale-choose-mine-${FEEDBACK}`);
      const oldChoose = stalePanelSpy.props!.onResolveConflict;
      fireEvent.click(chooseMine);
      fireEvent.click(saveButton());
      await loadLatest();
      fireEvent.click(screen.getByTestId('stale-merge'));
      await screen.findByTestId(`stale-choose-mine-${FEEDBACK}`);
      expect(inputValue('sla-config-feedback')).toBe('90');

      act(() => oldChoose(FEEDBACK, 'theirs'));

      expect(inputValue('sla-config-feedback')).toBe('90');
      expectSafe(!isPressed(`stale-choose-theirs-${FEEDBACK}`), 'Lựa chọn cũ không được ghi nhận');
      expect(saveButton().disabled).toBe(true);
      expect(api.putBodies).toHaveLength(2);
    });
  });
});
