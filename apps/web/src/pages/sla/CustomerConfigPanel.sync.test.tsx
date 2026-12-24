import { MantineProvider } from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import type { CustomerDto, Page, Permission, SlaConfigDto } from '@vpm/shared';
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
import { clearScopedWriteState, type ScopedWriteResult } from '../../queries/scoped-write';
import * as slaQueries from '../../queries/sla';
import { slaKeys } from '../../queries/sla';
import { vpmTheme } from '../../theme/theme';
import { CustomerConfigPanel } from './CustomerConfigPanel';

const ME_ID = 5;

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

const CUSTOMER_B: CustomerDto = {
  ...CUSTOMER_A,
  id: 102,
  name: 'Ngân hàng B',
  alias: 'NHB',
};

const CUSTOMERS_PAGE: Page<CustomerDto> = {
  items: [CUSTOMER_A, CUSTOMER_B],
  total: 2,
};

function makeConfig(customerId: number, overrides: Partial<SlaConfigDto> = {}): SlaConfigDto {
  return {
    customer_id: customerId,
    feedback_threshold_minutes: 30,
    early_arrival_warn_minutes: 180,
    subtract_pause: false,
    running_hours_per_day: 13,
    rule_version: null,
    is_default: true,
    ...overrides,
  };
}

async function waitForRunningHours(value: string) {
  await waitForSafe(
    () => screen.queryByTestId<HTMLInputElement>('sla-config-running-hours')?.value === value,
    'Biểu mẫu phải hiện đúng cấu hình của khách hàng đang chọn',
  );
}

function getReactOnSubmit(form: HTMLFormElement): (e: { preventDefault: () => void }) => void {
  const propKey = Object.keys(form).find((k) => k.startsWith('__reactProps$'));
  const props = propKey
    ? (form as unknown as Record<string, Record<string, unknown>>)[propKey]
    : {};
  return props?.['onSubmit'] as (e: { preventDefault: () => void }) => void;
}

function renderPanel(
  permissions: Permission[] = ['sla.manage', 'customer.view'],
  queryClient = createTestQueryClient(),
) {
  const session = createFakeSession({
    me: makeMe({ id: ME_ID, permissions }),
    scopeGeneration: 1,
  });
  const Wrapper = session.createWrapper(queryClient);
  const view = render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <CustomerConfigPanel />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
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

async function selectCustomer(name: string) {
  const input = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
  await waitFor(() => expect(input.disabled).toBe(false));
  fireEvent.click(input);
  const opt = await screen.findByRole('option', { name });
  fireEvent.click(opt);
}

describe('SLA-01 CustomerConfigPanel async sync (S1–S8 and denied cleanup)', () => {
  let media: MockMediaController;

  beforeEach(async () => {
    clearScopedWriteState();
    installClock();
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

  it('11-16.1: S1 switching customer A to B before invoking stale A submit callback triggers 0 PUT', async () => {
    const putSpy = vi.fn();
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101));
      }
      if (path === '/customers/102/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 16 }));
      }
      if (method === 'PUT') {
        putSpy();
      }
      return Promise.resolve(makeConfig(101));
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    const form = screen.getByTestId<HTMLFormElement>('sla-config-form');
    const staleSubmitA = getReactOnSubmit(form);

    await selectCustomer('Ngân hàng B');
    await waitForRunningHours('16');

    act(() => {
      staleSubmitA({ preventDefault: () => {} });
    });
    expect(putSpy).toHaveBeenCalledTimes(0);
  });

  it('11-16.2: S2 background cache update does not overwrite draft or base_version', async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config' && method === 'GET') {
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 3 }));
      }
      if (method === 'PUT') {
        putBodies.push(opts?.body as Record<string, unknown>);
        return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 4 }));
      }
      return Promise.resolve([]);
    });

    const { queryClient } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '15' } });

    act(() => {
      queryClient.setQueryData(
        slaKeys.getSlaConfig(ME_ID, 101),
        makeConfig(101, { is_default: false, rule_version: 4, running_hours_per_day: 20 }),
      );
    });

    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('15');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]?.['base_version']).toBe(3);
  });

  it('11-16.3a: S3 after A finishes loading, switching to B sends exactly 1 GET for B and renders B', async () => {
    let aCalls = 0;
    let bCalls = 0;
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        aCalls += 1;
        return Promise.resolve(makeConfig(101, { running_hours_per_day: 13 }));
      }
      if (path === '/customers/102/sla-config') {
        bCalls += 1;
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await waitForRunningHours('13');
    expect(aCalls).toBe(1);
    expect(bCalls).toBe(0);

    await selectCustomer('Ngân hàng B');
    await waitForSafe(() => bCalls === 1, 'Đổi sang B phải gửi đúng một GET của B');
    await waitForRunningHours('18');
    expect(aCalls).toBe(1);
  });

  it('11-16.3b: S3 late A data resolving after switching to B does not overwrite B', async () => {
    const getA = createDeferred<SlaConfigDto>();
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        return getA.promise;
      }
      if (path === '/customers/102/sla-config') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await selectCustomer('Ngân hàng B');
    await waitForRunningHours('18');

    await act(async () => {
      getA.resolve(makeConfig(101, { running_hours_per_day: 11 }));
      await getA.promise;
    });
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18');
  });

  it('11-16.3c: S3 late A error after switching to B does not show error or overwrite B', async () => {
    const getA = createDeferred<SlaConfigDto>();
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        return getA.promise;
      }
      if (path === '/customers/102/sla-config') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await selectCustomer('Ngân hàng B');
    await waitForRunningHours('18');

    await act(async () => {
      getA.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'late error A'));
      await getA.promise.catch(() => {});
    });
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('18');
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Lỗi GET muộn của khách hàng A không được hiện khi đang xem khách hàng B',
    );
  });

  it('11-16.3d: S3 unsaved switch prompt keeps draft when choosing Stay', async () => {
    vi.spyOn(http, 'request').mockImplementation((_method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/101/sla-config') {
        return Promise.resolve(makeConfig(101, { running_hours_per_day: 13 }));
      }
      if (path === '/customers/102/sla-config') {
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      return Promise.resolve([]);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '20' } });

    await selectCustomer('Ngân hàng B');
    await waitForSafe(
      () => screen.queryByTestId('sla-config-unsaved-stay') !== null,
      'Còn nháp thì phải hỏi trước khi đổi khách hàng',
    );
    fireEvent.click(screen.getByTestId('sla-config-unsaved-stay'));
    await waitFor(() => expect(screen.queryByTestId('sla-config-unsaved-stay')).toBeNull());
    expect(screen.getByTestId<HTMLInputElement>('sla-config-running-hours').value).toBe('20');
  });

  it('11-16.6a: S6 PUT A đang giữ khóa ghi thì vẫn gửi được PUT B', async () => {
    const putA = createDeferred<SlaConfigDto>();
    const puts = { a: 0, b: 0 };
    vi.spyOn(http, 'request').mockImplementation((method, path) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      const isA = path === '/customers/101/sla-config';
      if (method === 'PUT') {
        puts[isA ? 'a' : 'b'] += 1;
        return isA
          ? putA.promise
          : Promise.resolve(makeConfig(102, { is_default: false, rule_version: 1 }));
      }
      return Promise.resolve(makeConfig(isA ? 101 : 102));
    });

    // Rời màn khi PUT A còn chờ: khóa ghi của A nằm ngoài màn nên vẫn được giữ.
    const first = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByTestId('sla-config-save'));
    expect(puts.a).toBe(1);
    first.unmount();

    renderPanel(undefined, first.queryClient);
    await selectCustomer('Ngân hàng B');
    await screen.findByTestId('sla-config-running-hours');
    await act(async () => {
      fireEvent.click(screen.getByTestId('sla-config-save'));
      await Promise.resolve();
    });
    expect(puts.b).toBe(1);
    expect(puts.a).toBe(1);
  });

  it('11-16.6b: S6 A chờ tải lại thì vẫn lưu được B; quay lại A vẫn chờ, GET mới mở khóa và lưu tiếp v2', async () => {
    // Hoãn riêng bước xác nhận tải lại của B; `update` và khóa ghi vẫn là mã thật. Nhờ vậy, nếu A và B
    // dùng chung khóa thì GET của B không mở hộ pha chờ của A và PUT B bị chặn.
    const origUseConfigMutation = slaQueries.useSlaConfigMutation;
    vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => {
      const handle = origUseConfigMutation(customerId);
      return customerId === 102 ? { ...handle, acknowledgeReload: () => {} } : handle;
    });
    let aGets = 0;
    let bPuts = 0;
    const postWriteGetA = createDeferred<SlaConfigDto>();
    const returnGetA = createDeferred<SlaConfigDto>();
    const putBodiesA: Array<Record<string, unknown>> = [];
    let aServer = makeConfig(101);

    vi.spyOn(http, 'request').mockImplementation((method, path, opts) => {
      if (path === '/customers') {
        return Promise.resolve(CUSTOMERS_PAGE);
      }
      if (path === '/customers/102/sla-config') {
        if (method === 'PUT') {
          bPuts += 1;
        }
        return Promise.resolve(makeConfig(102, { running_hours_per_day: 18 }));
      }
      if (method === 'PUT') {
        const body = opts?.body as Record<string, unknown>;
        putBodiesA.push(body);
        aServer = makeConfig(101, {
          rule_version: (aServer.rule_version ?? 0) + 1,
          is_default: false,
          running_hours_per_day: body['running_hours_per_day'] as number,
        });
        return Promise.resolve(aServer);
      }
      aGets += 1;
      if (aGets === 2) {
        return postWriteGetA.promise;
      }
      return aGets === 3 ? returnGetA.promise : Promise.resolve(aServer);
    });

    renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() => expect(aGets).toBe(2));

    // PUT A đã xong, GET sau ghi của A còn bị giữ.
    await selectCustomer('Ngân hàng B');
    await waitForRunningHours('18');
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitForSafe(() => bPuts === 1, 'Phải gửi đúng một PUT của B khi A còn chờ tải lại');
    expect(putBodiesA).toHaveLength(1);
    expect(aGets).toBe(2);

    // Quay lại A, GET #3 lỗi: A vẫn ở pha chờ tải lại của riêng nó.
    await selectCustomer('Ngân hàng A');
    await waitFor(() => expect(aGets).toBe(3));
    await act(async () => {
      returnGetA.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'reload A err'));
      await returnGetA.promise.catch(() => {});
    });
    await waitForSafe(
      () => screen.queryByTestId('sla-config-retry-reload') !== null,
      'A phải vẫn chờ tải lại sau khi xem B',
    );

    // GET #4 trả v1 mới: A mở khóa và lưu v2 với base_version 1.
    fireEvent.click(screen.getByTestId('sla-config-retry-reload'));
    await waitForSafe(
      () => screen.queryByTestId<HTMLInputElement>('sla-config-running-hours')?.readOnly === false,
      'GET mới của A phải mở khóa biểu mẫu',
    );
    fireEvent.change(screen.getByTestId('sla-config-running-hours'), { target: { value: '17' } });
    fireEvent.click(screen.getByTestId('sla-config-save'));
    await waitFor(() => expect(putBodiesA).toHaveLength(2));
    expect(putBodiesA[1]!['base_version']).toBe(1);
  });

  it('11-16.7: S7 config write resolving error after scope change displays no error', async () => {
    const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
    const updateMock = vi.fn(() => pendingUpdate.promise);
    const origUseConfigMutation = slaQueries.useSlaConfigMutation;
    vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => ({
      ...origUseConfigMutation(customerId),
      update: updateMock,
    }));
    vi.spyOn(http, 'request').mockImplementation((_m, path) =>
      path === '/customers' ? Promise.resolve(CUSTOMERS_PAGE) : Promise.resolve(makeConfig(101)),
    );

    const { session } = renderPanel();
    await selectCustomer('Ngân hàng A');
    await screen.findByTestId('sla-config-running-hours');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));

    session.setScopeGeneration(2);
    await act(async () => {
      pendingUpdate.resolve({
        status: 'error',
        error: new ApiRequestError(500, 'INTERNAL_ERROR', 'boom'),
      });
      await pendingUpdate.promise;
    });

    await waitFor(() =>
      expect(screen.getByTestId<HTMLButtonElement>('sla-config-save').disabled).toBe(false),
    );
    expectSafe(
      !document.body.textContent?.includes('Máy chủ gặp sự cố'),
      'Lỗi cấu hình trả về sau đổi thế hệ không được hiển thị',
    );
  });

  it.each(['lỗi', 'thành công'] as const)(
    '11-16.7b: S7 kết quả %s về sau khi đổi thế hệ mà màn chưa dựng lại thì bị bỏ',
    async (outcome) => {
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
      const updateMock = vi.fn(() => pendingUpdate.promise);
      let liveScope = 1;
      const origUseConfigMutation = slaQueries.useSlaConfigMutation;
      vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => {
        const real = origUseConfigMutation(customerId);
        return {
          ...real,
          // Thế hệ lúc dựng giữ nguyên, chỉ getter trực tiếp đổi: cô lập chốt sau await.
          scopeGenAtRender: 1,
          deps: { ...real.deps, getScopeGeneration: () => liveScope },
          update: updateMock,
        };
      });
      vi.spyOn(http, 'request').mockImplementation((_m, path) =>
        path === '/customers' ? Promise.resolve(CUSTOMERS_PAGE) : Promise.resolve(makeConfig(101)),
      );

      renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByTestId('sla-config-save'));
      expect(updateMock).toHaveBeenCalledTimes(1);
      const customerInput = screen.getByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
      expect(customerInput.disabled).toBe(true);

      liveScope = 2;
      await act(async () => {
        pendingUpdate.resolve(
          outcome === 'lỗi'
            ? { status: 'error', error: new ApiRequestError(500, 'INTERNAL_ERROR', 'boom') }
            : {
                status: 'succeeded',
                data: makeConfig(101, { is_default: false, rule_version: 1 }),
                writeCompletedAt: 2000,
              },
        );
        await pendingUpdate.promise;
      });

      // Ô khách hàng mở lại khi màn đã xử lý xong kết quả PUT, dù chốt có chặn hay không.
      await waitForSafe(() => !customerInput.disabled, 'Màn phải xử lý xong kết quả PUT');
      expectSafe(
        !document.body.textContent?.includes('Máy chủ gặp sự cố'),
        'Lỗi của thế hệ cũ không được hiển thị',
      );
      expectSafe(
        screen.queryByTestId('sla-config-saved-notice') === null,
        'Thông báo đã lưu của thế hệ cũ không được hiển thị',
      );
    },
  );

  it.each([
    { change: 'đổi thế hệ, khóa dựng lại với dữ liệu mới', marked: false, conflict: false },
    { change: 'màn đã gỡ', marked: true, conflict: false },
    {
      change: 'nguồn bị từ chối rồi tải lại nên đã sang lượt nháp khác',
      marked: true,
      conflict: false,
    },
    { change: 'không có gì đổi', marked: true, conflict: true },
  ])(
    '#177: trong lúc hủy GET sau 409 mà $change: vẫn khóa gửi, đánh dấu cũ: $marked, báo xung đột: $conflict',
    async ({ change, marked, conflict }) => {
      const CONFIG_KEY = slaKeys.getSlaConfig(ME_ID, 101);
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
      const updateMock = vi.fn(() => pendingUpdate.promise);
      let liveScope = 1;
      const origUseConfigMutation = slaQueries.useSlaConfigMutation;
      vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => {
        const real = origUseConfigMutation(customerId);
        return {
          ...real,
          scopeGenAtRender: 1,
          deps: { ...real.deps, getScopeGeneration: () => liveScope },
          update: updateMock,
        };
      });
      let isDenied = false;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        return isDenied
          ? Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied'))
          : Promise.resolve(makeConfig(101));
      });
      const { queryClient, unmount } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      const cancel = createDeferred<void>();
      const original = queryClient.cancelQueries.bind(queryClient);
      vi.spyOn(queryClient, 'cancelQueries').mockImplementation((filters, options) =>
        filters?.exact === true
          ? cancel.promise.then(() => original(filters, options))
          : original(filters, options),
      );
      const form = screen.getByTestId('sla-config-form');
      fireEvent.submit(form);
      await act(async () => {
        pendingUpdate.resolve({
          status: 'error',
          error: new ApiRequestError(409, 'STALE_VERSION', 'stale'),
        });
        await pendingUpdate.promise;
      });
      fireEvent.submit(form);
      expectSafe(updateMock.mock.calls.length === 1, 'Đang hủy GET thì vẫn phải khóa gửi');

      const state = () => queryClient.getQueryState(CONFIG_KEY);
      if (change.startsWith('đổi thế hệ')) {
        liveScope = 2;
        act(() => {
          queryClient.removeQueries({ queryKey: CONFIG_KEY, exact: true });
          queryClient.setQueryData(CONFIG_KEY, makeConfig(101, { running_hours_per_day: 17 }));
        });
      } else if (change === 'màn đã gỡ') {
        unmount();
      } else if (change.startsWith('nguồn bị từ chối')) {
        isDenied = true;
        await act(() => queryClient.refetchQueries({ queryKey: CONFIG_KEY }));
        isDenied = false;
        fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
        await screen.findByTestId('sla-config-running-hours');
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
        const customerInput = screen.getByRole<HTMLInputElement>('combobox', {
          name: 'Khách hàng',
        });
        await waitForSafe(() => !customerInput.disabled, 'Màn phải xử lý xong kết quả PUT');
      }
      expect(state()?.isInvalidated).toBe(marked);
      expect(screen.queryByTestId('stale-load-latest') !== null).toBe(conflict);
    },
  );

  describe('#179-5: 409 về khi khối đã gỡ, đã sang lượt nháp khác hoặc đã đổi thế hệ', () => {
    const CONFIG_KEY = slaKeys.getSlaConfig(ME_ID, 101);
    const isPanelUnlocked = () =>
      !screen.getByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' }).disabled;

    /** Chọn khách hàng, gửi PUT và giữ phản hồi. `reject409` trả 409 cho PUT đó. */
    async function submitAndHold() {
      const pending = createDeferred<ScopedWriteResult<SlaConfigDto>>();
      const scope = { live: 1 };
      const origUseConfigMutation = slaQueries.useSlaConfigMutation;
      vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => {
        const real = origUseConfigMutation(customerId);
        return {
          ...real,
          scopeGenAtRender: 1,
          deps: { ...real.deps, getScopeGeneration: () => scope.live },
          update: () => pending.promise,
        };
      });
      const server = { gets: 0, nextGets: [] as Array<() => Promise<SlaConfigDto>> };
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        server.gets += 1;
        return server.nextGets.shift()?.() ?? Promise.resolve(makeConfig(101));
      });
      const view = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByTestId('sla-config-save'));
      const { queryClient } = view;
      return {
        ...view,
        server,
        scope,
        state: () => queryClient.getQueryState<SlaConfigDto>(CONFIG_KEY),
        /** GET nền của khóa này, còn chờ đến khi ca cho về. */
        startGet: () => {
          const get = createDeferred<SlaConfigDto>();
          void queryClient
            .fetchQuery({ queryKey: CONFIG_KEY, queryFn: () => get.promise })
            .catch(() => undefined);
          return get;
        },
        /** Cấu hình bị 403 nên cache bị xóa và nháp bị bỏ. */
        denyConfig: async () => {
          server.nextGets.push(() =>
            Promise.reject(new ApiRequestError(403, 'FORBIDDEN', 'denied')),
          );
          await act(() => queryClient.refetchQueries({ queryKey: CONFIG_KEY }));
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

    it('khối đã gỡ: hủy GET còn chờ và đánh dấu cũ, GET đó về muộn không gỡ dấu', async () => {
      const { unmount, startGet, reject409, state } = await submitAndHold();
      unmount();
      const get = startGet();
      expect(state()?.fetchStatus).toBe('fetching');
      await reject409();
      await waitForSafe(() => state()?.isInvalidated === true, 'Phải đánh dấu cache cũ');
      expect(state()?.fetchStatus).toBe('idle');
      await act(async () => {
        get.resolve(makeConfig(101));
        await get.promise;
      });
      expect(state()?.isInvalidated).toBe(true);
    });

    it('nguồn bị từ chối rồi tải lại nên đã sang lượt nháp khác: đánh dấu cũ, không báo xung đột', async () => {
      const { denyConfig, reject409, state } = await submitAndHold();
      fireEvent.click(await denyConfig());
      await screen.findByTestId('sla-config-running-hours');
      expect(state()?.isInvalidated).toBe(false);
      await reject409();
      await waitForSafe(isPanelUnlocked, 'Khối phải xử lý xong kết quả PUT');
      expect(state()?.isInvalidated).toBe(true);
      expect(screen.queryByTestId('stale-load-latest')).toBeNull();
      expect(screen.queryByTestId('sla-config-running-hours')).not.toBeNull();
    });

    it('đã đổi thế hệ: không hủy GET và không đánh dấu cache của thế hệ mới', async () => {
      const { queryClient, scope, server, reject409, state } = await submitAndHold();
      // Khóa dựng lại thì màn tự phát GET mới, còn chờ khi 409 của thế hệ cũ về.
      const get = createDeferred<SlaConfigDto>();
      server.nextGets.push(() => get.promise);
      scope.live = 2;
      act(() => {
        queryClient.removeQueries({ queryKey: CONFIG_KEY, exact: true });
        queryClient.setQueryData(CONFIG_KEY, makeConfig(101));
      });
      await waitForSafe(() => state()?.fetchStatus === 'fetching', 'Thế hệ mới phải tải lại');
      await reject409();
      await waitForSafe(isPanelUnlocked, 'Khối phải xử lý xong kết quả PUT');
      expect(state()?.fetchStatus).toBe('fetching');
      expect(state()?.isInvalidated).toBe(false);
      expect(screen.queryByTestId('stale-load-latest')).toBeNull();
      await act(async () => {
        get.resolve(makeConfig(101));
        await get.promise;
      });
    });

    it('cache đã bị xóa vì mất quyền: không dựng lại, 0 GET', async () => {
      const { denyConfig, reject409, server, state } = await submitAndHold();
      const retry = await denyConfig();
      const before = server.gets;
      await reject409();
      await waitForSafe(isPanelUnlocked, 'Khối phải xử lý xong kết quả PUT');
      expectSafe(state()?.data === undefined, 'Cache đã xóa thì không được có lại dữ liệu');
      expect(server.gets).toBe(before);
      fireEvent.click(retry);
      await screen.findByTestId('sla-config-running-hours');
    });

    it('mất quyền rồi đang thử lại, chưa có dữ liệu: thay GET còn chờ bằng GET mới, tự tải xong', async () => {
      const { denyConfig, reject409, server } = await submitAndHold();
      const retry = await denyConfig();
      const held = createDeferred<SlaConfigDto>();
      server.nextGets.push(() => held.promise);
      const before = server.gets;
      fireEvent.click(retry);
      await waitForSafe(() => server.gets === before + 1, 'Thử lại phải phát GET');
      await reject409();
      await waitForSafe(() => server.gets === before + 2, 'GET phát trước 409 phải được thay');
      await screen.findByTestId('sla-config-running-hours');
    });
  });

  it.each([403, 404] as const)(
    '11-16.8a: S8 config GET returning %i evicts config cache and hides form',
    async (status) => {
      let calls = 0;
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (path === '/customers/101/sla-config') {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve(makeConfig(101));
          }
          return Promise.reject(
            new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
          );
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');

      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      await waitForSafe(
        () => queryClient.getQueryData(slaKeys.getSlaConfig(ME_ID, 101)) === undefined,
        '403/404 cấu hình phải xóa đúng khóa khỏi cache',
      );
      expect(screen.queryByTestId('sla-config-running-hours')).toBeNull();
    },
  );

  it.each([403, 404] as const)(
    '11-16.8b: config saved notice disappears on %i and stays hidden on Retry (pending, 500, or later 200)',
    async (status) => {
      let gets = 0;
      const retryPending = createDeferred<SlaConfigDto>();
      vi.spyOn(http, 'request').mockImplementation((method, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (path === '/customers/101/sla-config' && method === 'GET') {
          gets += 1;
          if (gets <= 2) {
            return Promise.resolve(
              makeConfig(101, { is_default: gets === 1, rule_version: gets === 1 ? null : 1 }),
            );
          }
          if (gets === 3) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          if (gets === 4) {
            return retryPending.promise;
          }
          return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 1 }));
        }
        if (path === '/customers/101/sla-config' && method === 'PUT') {
          return Promise.resolve(makeConfig(101, { is_default: false, rule_version: 1 }));
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
      await screen.findByTestId('sla-config-saved-notice');

      act(() => {
        void queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      await waitForSafe(
        () => screen.queryByTestId('sla-config-saved-notice') === null,
        '403/404 cấu hình phải xóa thông báo đã lưu',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => expect(gets).toBe(4));
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();

      await act(async () => {
        retryPending.reject(new ApiRequestError(500, 'INTERNAL_ERROR', 'err'));
        await retryPending.promise.catch(() => {});
      });
      await waitForSafe(
        () => document.body.textContent?.includes('Máy chủ gặp sự cố') === true,
        'GET thử lại trả 500 phải hiện lỗi chung',
      );
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();

      // Even after a subsequent Retry succeeds (200), stale pre-403 saved notice must NOT reappear
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await screen.findByTestId('sla-config-running-hours');
      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();
    },
  );

  it.each([403, 404] as const)(
    '11-16.8c: config %i arriving before submit handler sets saved notice prevents saved notice from ever appearing',
    async (status) => {
      const pendingUpdate = createDeferred<ScopedWriteResult<SlaConfigDto>>();
      const retryPending = createDeferred<SlaConfigDto>();
      let gets = 0;

      const origUseConfigMutation = slaQueries.useSlaConfigMutation;
      vi.spyOn(slaQueries, 'useSlaConfigMutation').mockImplementation((customerId) => ({
        ...origUseConfigMutation(customerId),
        update: vi.fn(() => pendingUpdate.promise),
      }));
      vi.spyOn(http, 'request').mockImplementation((_m, path) => {
        if (path === '/customers') {
          return Promise.resolve(CUSTOMERS_PAGE);
        }
        if (path === '/customers/101/sla-config') {
          gets += 1;
          if (gets === 1) {
            return Promise.resolve(makeConfig(101));
          }
          if (gets === 2) {
            return Promise.reject(
              new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', 'denied'),
            );
          }
          return retryPending.promise;
        }
        return Promise.resolve([]);
      });

      const { queryClient } = renderPanel();
      await selectCustomer('Ngân hàng A');
      await screen.findByTestId('sla-config-running-hours');
      fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));

      // 403/404 arrives BEFORE pendingUpdate resolves, then user clicks Retry (GET #3 pending)
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: slaKeys.getSlaConfig(ME_ID, 101) });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await waitFor(() => expect(gets).toBe(3));

      // Now update resolves succeeded while Retry GET #3 is pending
      await act(async () => {
        pendingUpdate.resolve({
          status: 'succeeded',
          data: makeConfig(101, { is_default: false, rule_version: 1 }),
          writeCompletedAt: 2000,
        });
        await pendingUpdate.promise;
      });

      expect(screen.queryByTestId('sla-config-saved-notice')).toBeNull();
      expect(screen.queryByTestId('sla-config-running-hours')).toBeNull();
    },
  );
});
