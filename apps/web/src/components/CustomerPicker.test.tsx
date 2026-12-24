import { MantineProvider, type PaginationProps, type SelectProps } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import { ApiRequestError, type RequestOptions } from '@vpm/api-client';
import type { CustomerDto, Permission } from '@vpm/shared';
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { queryIs, settle } from '../../test/helpers/customers';
import { createDeferred } from '../../test/helpers/deferred';
import { createTestQueryClient } from '../../test/helpers/query';
import { waitForSafe } from '../../test/helpers/safe-dom';
import { createFakeSession, makeMe } from '../../test/helpers/session';
import { http } from '../api/http';
import i18n from '../i18n';
import { vpmTheme } from '../theme/theme';
import { CustomerPicker, type CustomerPickerProps } from './CustomerPicker';

const mantineSpy: { select: SelectProps | null; pagination: PaginationProps | null } = {
  select: null,
  pagination: null,
};

vi.mock('@mantine/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mantine/core')>();
  return {
    ...actual,
    Select: function Wrapped(props: SelectProps) {
      mantineSpy.select = props;
      return <actual.Select {...props} />;
    },
    Pagination: function Wrapped(props: PaginationProps) {
      mantineSpy.pagination = props;
      return <actual.Pagination {...props} />;
    },
  };
});

const ME_ID = 5;
const LIST_KEY = ['customers', 'listCustomers', ME_ID, { page: 1, page_size: 50 }];
const RAW_CANARY = 'CANARY_PICKER_RAW';

function customer(id: number, name = `Khách ${id}`): CustomerDto {
  return {
    id,
    name,
    alias: null,
    register_address: 'Địa chỉ mẫu',
    email: null,
    level: null,
    active: true,
    version: 1,
    created_at: '2026-12-20T08:00:00Z',
    updated_at: '2026-12-20T08:00:00Z',
  };
}

/** Trang 1 có khách hàng 1 đến 50, trang 2 có khách hàng 51. */
function mockCustomers(handler?: (path: string) => unknown) {
  const gets: { path: string; query: Record<string, unknown> }[] = [];
  vi.spyOn(http, 'request').mockImplementation(
    (_method: string, path: string, opts?: RequestOptions) => {
      gets.push({ path, query: { ...opts?.query } });
      return Promise.resolve().then(() => {
        const handled = handler?.(path);
        if (handled !== undefined) return handled;
        const id = Number(/^\/customers\/(\d+)$/.exec(path)?.[1]);
        if (id) return customer(id, `Chi tiết ${id}`);
        const items =
          opts?.query?.['page'] === 2
            ? [customer(51)]
            : Array.from({ length: 50 }, (_, index) => customer(index + 1));
        return { items, total: 51 };
      });
    },
  );
  const countOf = (path: string) => gets.filter((item) => item.path === path).length;
  return { gets, countOf };
}

type HarnessProps = Partial<Omit<CustomerPickerProps, 'onChange'>>;

function setup(
  props: HarnessProps = {},
  {
    permissions = ['customer.view'],
    queryClient = createTestQueryClient(),
  }: { permissions?: Permission[]; queryClient?: QueryClient } = {},
) {
  const session = createFakeSession({ me: makeMe({ id: ME_ID, roles: ['QL_MAU'], permissions }) });
  const Wrapper = session.createWrapper(queryClient);
  const changes: (number | null)[] = [];
  function Harness({ value: initial = null, ...rest }: HarnessProps) {
    const [value, setValue] = useState<number | null>(initial);
    return (
      <CustomerPicker
        {...rest}
        value={value}
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    );
  }
  const tree = (current: HarnessProps) => (
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <Harness {...current} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>
  );
  const view = render(tree(props));
  return {
    changes,
    queryClient,
    session,
    setProps: (next: HarnessProps) => view.rerender(tree(next)),
  };
}

const select = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Khách hàng' });
const searchInput = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Tìm khách hàng' });
const shows = (text: string) =>
  select().value.includes(text) || (document.body.textContent ?? '').includes(text);

function choose(option: string): void {
  fireEvent.click(select());
  const listbox = document.getElementById(select().getAttribute('aria-controls') ?? '');
  const target = Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []).find(
    (item) => item.textContent?.trim() === option,
  );
  expectSafe(target !== undefined, 'Danh sách phải có khách hàng cần chọn');
  fireEvent.click(target!);
}

describe('CustomerPicker', () => {
  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {};
    }
  });

  beforeEach(async () => {
    mantineSpy.select = null;
    mantineSpy.pagination = null;
    await i18n.changeLanguage('vi');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await i18n.changeLanguage('vi');
  });

  it('10-9.1: chọn được khách hàng ở trang 2, về trang 1 vẫn hiện đúng tên', async () => {
    const { gets } = mockCustomers();
    const { changes } = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Trang 2' }));
    await waitForSafe(() => !select().disabled, 'Trang 2 phải tải xong');
    expectSafe(
      gets.at(-1)?.path === '/customers' && queryIs(gets.at(-1)?.query, { page: 2, page_size: 50 }),
      'Phải đọc đúng trang 2',
    );
    choose('Khách 51');
    expect(changes).toEqual([51]);
    fireEvent.click(screen.getByRole('button', { name: 'Trang 1' }));
    await waitForSafe(
      () => select().value === 'Chi tiết 51',
      'Khách hàng ngoài trang phải có tên từ GET chi tiết',
    );
  });

  it('10-9.2: tìm gửi q đã cắt khoảng trắng và về trang 1', async () => {
    const { gets } = mockCustomers();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Trang 2' }));
    fireEvent.change(searchInput(), { target: { value: '  mẫu  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm' }));
    await waitForSafe(() => gets.length === 3, 'Bấm Tìm phải gửi một GET');
    expectSafe(
      gets.at(-1)?.path === '/customers' &&
        queryIs(gets.at(-1)?.query, { page: 1, page_size: 50, q: 'mẫu' }),
      'Phải đọc trang 1 với từ khóa đã cắt khoảng trắng',
    );
  });

  it('10-9.3: tên lấy từ dòng trong trang trước, dù có fallbackLabel', async () => {
    mockCustomers();
    setup({ value: 7, fallbackLabel: 'Tên Dự Phòng' });
    await waitForSafe(() => select().value === 'Khách 7', 'Dòng trong trang phải được ưu tiên');
  });

  it('10-9.4: ngoài trang mà có fallbackLabel thì dùng nó, không GET chi tiết', async () => {
    const { countOf } = mockCustomers();
    setup({ value: 77, fallbackLabel: 'Tên Dự Phòng' });
    await waitForSafe(() => !select().disabled, 'Danh sách phải tải xong');
    await settle();
    expectSafe(select().value === 'Tên Dự Phòng', 'Phải hiện fallbackLabel');
    expect(countOf('/customers/77')).toBe(0);
  });

  it('10-9.5: ngoài trang, không có fallbackLabel thì lấy tên bằng GET chi tiết', async () => {
    const { countOf } = mockCustomers();
    setup({ value: 77 });
    await waitForSafe(() => select().value === 'Chi tiết 77', 'Phải hiện tên từ GET chi tiết');
    expect(countOf('/customers/77')).toBe(1);
  });

  it('10-9.6: không nguồn nào có tên thì hiện nhãn chung theo ngôn ngữ, không hiện id', async () => {
    mockCustomers((path) => {
      if (path === '/customers/776655') {
        throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
      }
      return undefined;
    });
    setup({ value: 776655 });
    await screen.findByTestId('source-error-customer');
    expectSafe(
      select().value === 'Khách hàng hiện tại' && !shows('776655') && !shows(RAW_CANARY),
      'Chỉ được hiện nhãn chung',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      screen.getByRole<HTMLInputElement>('combobox', { name: 'Customer' }).value ===
        'Current customer',
      'Nhãn chung phải theo ngôn ngữ',
    );
  });

  /** Cache còn tên từ lúc người dùng có quyền. */
  function seededClient(): QueryClient {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(LIST_KEY, { items: [customer(7, 'Tên Trong Trang')], total: 1 });
    queryClient.setQueryData(['customers', 'getCustomer', ME_ID, 7], customer(7, 'Tên Chi Tiết'));
    queryClient.setQueryData(['customers', 'getCustomer', ME_ID, 8], customer(8, 'Tên Chi Tiết'));
    return queryClient;
  }

  it.each([
    ['trong trang', 7, 'Tên Dự Phòng', 'Tên Dự Phòng'],
    ['ngoài trang', 8, 'Tên Dự Phòng', 'Tên Dự Phòng'],
    ['trong trang, không có fallbackLabel', 7, null, 'Khách hàng hiện tại'],
    ['ngoài trang, không có fallbackLabel', 8, null, 'Khách hàng hiện tại'],
  ] as const)(
    '10-9.7: thiếu customer.view, khách hàng %s thì không dùng tên trong cache, 0 GET, nêu quyền thiếu',
    async (_label, value, fallbackLabel, expected) => {
      const { gets } = mockCustomers();
      setup({ value, fallbackLabel }, { permissions: [], queryClient: seededClient() });
      await settle();
      expectSafe(
        select().value === expected && !shows('Tên Trong Trang') && !shows('Tên Chi Tiết'),
        'Thiếu quyền thì chỉ được dùng fallbackLabel rồi nhãn chung',
      );
      expectSafe(
        select().disabled && shows('Thiếu quyền Xem khách hàng'),
        'Phải khóa ô và nêu quyền còn thiếu',
      );
      expect(gets.length).toBe(0);
    },
  );

  it('10-9.8: clearable thì xóa được về null', async () => {
    mockCustomers();
    const { changes } = setup({ value: 7, clearable: true });
    await waitForSafe(() => select().value === 'Khách 7', 'Danh sách phải tải xong');
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn khách hàng' }));
    expect(changes).toEqual([null]);
    expectSafe(select().value === '', 'Ô phải trống sau khi xóa');
  });

  it.each([
    ['required', { clearable: true, required: true }],
    ['không clearable', {}],
  ] as const)('10-9.9: %s thì không có đường xóa', async (_label, props) => {
    mockCustomers();
    const { changes } = setup({ value: 7, ...props });
    await waitForSafe(() => select().value === 'Khách 7', 'Danh sách phải tải xong');
    expectSafe(
      screen.queryByRole('button', { name: 'Bỏ chọn khách hàng' }) === null,
      'Không được có nút xóa',
    );
    act(() => mantineSpy.select!.onChange!(null, null));
    expect(changes.length).toBe(0);
  });

  it('10-9.10: Enter trong ô tìm không gửi biểu mẫu ngoài và vẫn tìm', async () => {
    const { gets } = mockCustomers();
    setup();
    await waitForSafe(() => !select().disabled, 'Danh sách phải tải xong');
    fireEvent.change(searchInput(), { target: { value: 'mẫu' } });
    const event = createEvent.keyDown(searchInput(), { key: 'Enter', cancelable: true });
    fireEvent(searchInput(), event);
    expect(event.defaultPrevented).toBe(true);
    await waitForSafe(() => gets.at(-1)?.query['q'] === 'mẫu', 'Enter phải tìm');
  });

  it.each([
    ['disabled', { disabled: true }],
    ['sourcesEnabled = false', { sourcesEnabled: false }],
  ] as const)('10-9.11: dựng với %s thì 0 GET', async (_label, props) => {
    const { gets } = mockCustomers();
    setup({ value: 7, ...props });
    await settle();
    expect(gets.length).toBe(0);
  });

  it.each([
    ['disabled', { disabled: true }],
    ['sourcesEnabled = false', { sourcesEnabled: false }],
  ] as const)(
    '10-9.12: chuyển sang %s thì tìm, phân trang, chọn, xóa đều không có tác dụng',
    async (_label, props) => {
      const { gets } = mockCustomers();
      const { changes, setProps } = setup({ value: 7, clearable: true });
      await waitForSafe(() => select().value === 'Khách 7', 'Danh sách phải tải xong');
      const before = gets.length;
      const clearButton = screen.getByRole('button', { name: 'Bỏ chọn khách hàng' });
      setProps({ value: 7, clearable: true, ...props });

      fireEvent.change(searchInput(), { target: { value: 'mẫu' } });
      fireEvent.keyDown(searchInput(), { key: 'Enter' });
      act(() => mantineSpy.pagination!.onChange!(2));
      act(() => mantineSpy.select!.onChange!('9', null));
      fireEvent.click(clearButton);
      await settle();
      expect(changes.length).toBe(0);
      // Hỏi lại sau khi bật, vì đổi trang hay từ khóa lúc tắt chỉ lộ ra ở lần GET kế tiếp.
      setProps({ value: 7, clearable: true });
      await settle();
      expectSafe(
        gets
          .slice(before)
          .every((item) => item.query['page'] === 1 && item.query['q'] === undefined),
        'Trang và từ khóa không được đổi khi đang tắt',
      );
    },
  );

  it.each([
    ['danh sách', '/customers', 'source-error-customers', 7],
    ['chi tiết', '/customers/77', 'source-error-customer', 77],
  ] as const)(
    '10-9.13: GET %s lỗi thì thử lại đúng GET đó, đang tắt thì bấm thử lại cũng 0 GET',
    async (_label, failingPath, testId, value) => {
      let fail = true;
      const { gets, countOf } = mockCustomers((path) => {
        if (path === failingPath && fail) {
          throw new ApiRequestError(500, 'INTERNAL_ERROR', RAW_CANARY);
        }
        return undefined;
      });
      const { setProps } = setup({ value });
      const error = await screen.findByTestId(testId);
      const retry = within(error).getByRole('button', { name: 'Thử lại' });
      const before = gets.length;
      setProps({ value, disabled: true });
      fireEvent.click(retry);
      await settle();
      expect(gets.length).toBe(before);

      fail = false;
      setProps({ value });
      await settle();
      const count = countOf(failingPath);
      const errorNow = screen.queryByTestId(testId);
      if (errorNow !== null) {
        fireEvent.click(within(errorNow).getByRole('button', { name: 'Thử lại' }));
        await waitForSafe(() => countOf(failingPath) === count + 1, 'Thử lại phải gửi một GET');
      }
      await waitForSafe(
        () => screen.queryByTestId(testId) === null,
        'Tải được thì phải hết báo lỗi',
      );
    },
  );

  it.each([403, 404] as const)(
    '10-9.14: danh sách trả %i sau khi có dữ liệu thì xóa cache, bỏ tên cũ, chờ bấm thử lại',
    async (status) => {
      let denied = false;
      const { countOf } = mockCustomers((path) => {
        if (path === '/customers' && denied) {
          throw new ApiRequestError(status, 'FORBIDDEN', RAW_CANARY);
        }
        return undefined;
      });
      const { queryClient } = setup({ value: 7 });
      await waitForSafe(() => select().value === 'Khách 7', 'Danh sách phải tải xong');
      denied = true;
      await act(() => queryClient.refetchQueries({ queryKey: LIST_KEY }));
      const error = await screen.findByTestId('source-error-customers');
      expectSafe(queryClient.getQueryData(LIST_KEY) === undefined, 'Cache phải được xóa');
      expectSafe(
        select().value === 'Khách hàng hiện tại' && !shows('Khách 7'),
        'Tên cũ không được còn trên màn',
      );
      const count = countOf('/customers');
      await settle();
      expect(countOf('/customers')).toBe(count);
      denied = false;
      fireEvent.click(within(error).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => select().value === 'Khách 7', 'Thử lại được thì hiện lại tên');
      expect(countOf('/customers')).toBe(count + 1);
    },
  );

  it.each([403, 404] as const)(
    '10-9.15: GET chi tiết của khách hàng đang chọn trả %i thì bỏ cả tên trong trang lấy từ cache, thử lại xong mới hiện',
    async (status) => {
      const retried = createDeferred<void>();
      let step: 'denied' | 'retry' = 'denied';
      const { countOf } = mockCustomers((path) => {
        if (path !== '/customers/7') return undefined;
        if (step === 'retry') return retried.promise.then(() => customer(7));
        throw new ApiRequestError(status, 'FORBIDDEN', RAW_CANARY);
      });
      setup({ value: 7 });
      await waitForSafe(() => select().value === 'Khách 7', 'Trang 1 phải vào cache');
      fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
      await screen.findByTestId('source-error-customer');
      fireEvent.click(screen.getByRole('button', { name: 'Trang 1' }));
      await waitForSafe(() => !select().disabled, 'Trang 1 phải hiện lại');
      const isNeutral = () => select().value === 'Khách hàng hiện tại' && !shows('Khách 7');
      expectSafe(isNeutral(), 'Trang trong cache không được trả lại tên');
      const error = screen.queryByTestId('source-error-customer');
      expectSafe(error !== null, 'Trang có dòng đó thì vẫn phải còn đường thử lại');

      step = 'retry';
      fireEvent.click(within(error!).getByRole('button', { name: 'Thử lại' }));
      await waitForSafe(() => countOf('/customers/7') === 2, 'Thử lại phải gửi một GET chi tiết');
      expectSafe(isNeutral(), 'GET thử lại còn chờ thì chưa được hiện tên');
      await act(async () => {
        retried.resolve();
        await Promise.resolve();
      });
      await waitForSafe(() => select().value === 'Khách 7', 'Thử lại được thì hiện lại tên');
      expectSafe(
        screen.queryByTestId('source-error-customer') === null && countOf('/customers/7') === 2,
        'Thử lại xong phải hết báo lỗi và không gửi thêm GET',
      );
    },
  );

  describe('#179-3: chủ động đổi từ khóa hoặc trang thì bỏ dấu từ chối của danh sách', () => {
    /** Danh sách bị từ chối theo `isDenied`, đọc truy vấn của lệnh GET vừa gửi. */
    function setupDenied(
      status: 403 | 404,
      isDenied: (query: Record<string, unknown>) => boolean,
      props: HarnessProps = {},
    ) {
      let allowed = false;
      const api: ReturnType<typeof mockCustomers> = mockCustomers((path) => {
        if (path === '/customers' && !allowed && isDenied(api.gets.at(-1)!.query)) {
          throw new ApiRequestError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND', RAW_CANARY);
        }
        if (path === '/customers/77') {
          throw new ApiRequestError(status, 'FORBIDDEN', RAW_CANARY);
        }
        return undefined;
      });
      return {
        ...api,
        ...setup(props),
        allow: () => {
          allowed = true;
        },
        countWhere: (key: string, value: unknown) =>
          api.gets.filter((item) => item.query[key] === value).length,
      };
    }
    const find = (q: string) => {
      fireEvent.change(searchInput(), { target: { value: q } });
      fireEvent.keyDown(searchInput(), { key: 'Enter' });
    };
    const isListFailed = () => screen.queryByTestId('source-error-customers') !== null;
    const waitForList = () =>
      waitForSafe(() => !select().disabled && !isListFailed(), 'Danh sách phải tải xong');
    const waitForDenied = () => waitForSafe(isListFailed, 'Bị từ chối thì phải báo lỗi');

    it.each([403, 404] as const)(
      'tìm A bị %i, tìm B được, tìm lại A khi đã có quyền: đúng một GET mới, hết báo lỗi',
      async (status) => {
        const { allow, countWhere } = setupDenied(status, (query) => query['q'] === 'A');
        await waitForList();
        find('A');
        await waitForDenied();
        await settle();
        expect(countWhere('q', 'A')).toBe(1);
        find('B');
        await waitForList();
        allow();
        find('A');
        await waitForSafe(() => countWhere('q', 'A') === 2, 'Tìm lại A phải gửi GET mới');
        await waitForList();
        await settle();
        expect(countWhere('q', 'A')).toBe(2);
      },
    );

    it.each([403, 404] as const)(
      'trang 2 bị %i, về trang 1 rồi sang lại trang 2 khi đã có quyền: đúng một GET mới, hết báo lỗi',
      async (status) => {
        const { allow, countWhere } = setupDenied(status, (query) => query['page'] === 2);
        await waitForList();
        const changePage = mantineSpy.pagination!.onChange!;
        act(() => changePage(2));
        await waitForDenied();
        expect(countWhere('page', 2)).toBe(1);
        act(() => changePage(1));
        await waitForList();
        allow();
        act(() => changePage(2));
        await waitForSafe(() => countWhere('page', 2) === 2, 'Sang lại trang 2 phải gửi GET mới');
        await waitForList();
        await settle();
        expect(countWhere('page', 2)).toBe(2);
      },
    );

    it.each([
      { why: 'ô bị khóa', off: { disabled: true } },
      { why: 'nguồn chưa bật', off: { sourcesEnabled: false } },
    ])('[Hồi quy] $why thì tìm không bỏ dấu: bật lại vẫn báo lỗi, 0 GET', async ({ off }) => {
      const { gets, allow, setProps } = setupDenied(403, (query) => query['page'] === 2);
      await waitForList();
      act(() => mantineSpy.pagination!.onChange!(2));
      await waitForDenied();
      allow();
      const before = gets.length;
      setProps(off);
      find('');
      setProps({});
      await settle();
      expect(gets.length).toBe(before);
      expectSafe(isListFailed(), 'Đang tắt thì dấu từ chối phải còn');
    });

    it('[Hồi quy] khách hàng đang chọn bị từ chối: tìm từ khóa khác không bỏ dấu đó, 0 GET chi tiết mới', async () => {
      const { countOf } = setupDenied(403, () => false, { value: 77 });
      await screen.findByTestId('source-error-customer');
      expect(countOf('/customers/77')).toBe(1);
      find('B');
      await waitForList();
      await settle();
      expect(countOf('/customers/77')).toBe(1);
      expectSafe(
        screen.queryByTestId('source-error-customer') !== null,
        'Dấu của khách hàng đang chọn phải còn',
      );
    });
  });

  it('10-9.16: chi tiết bị từ chối mà có fallbackLabel thì dùng nó, không dùng tên trong trang', async () => {
    mockCustomers((path) => {
      if (path === '/customers/7') throw new ApiRequestError(403, 'FORBIDDEN', RAW_CANARY);
      return undefined;
    });
    const { setProps } = setup({ value: 7 });
    await waitForSafe(() => select().value === 'Khách 7', 'Trang 1 phải vào cache');
    fireEvent.click(screen.getByRole('button', { name: 'Trang 2' }));
    await screen.findByTestId('source-error-customer');
    fireEvent.click(screen.getByRole('button', { name: 'Trang 1' }));
    setProps({ value: 7, fallbackLabel: 'Tên Dự Phòng' });
    await waitForSafe(() => !select().disabled, 'Trang 1 phải hiện lại');
    expectSafe(
      select().value === 'Tên Dự Phòng' && !shows('Khách 7'),
      'Bị từ chối thì fallbackLabel phải thay tên trong trang',
    );
  });

  it('10-9.17: khách hàng bị từ chối với người trước, đổi người thì tên lấy ngay từ trang của người mới', async () => {
    const { countOf } = mockCustomers((path) => {
      if (path === '/customers/60') throw new ApiRequestError(403, 'FORBIDDEN', RAW_CANARY);
      return undefined;
    });
    const queryClient = createTestQueryClient();
    const otherKey = ['customers', 'listCustomers', 6, { page: 1, page_size: 50 }];
    queryClient.setQueryData(otherKey, { items: [customer(60, 'Khách Của B')], total: 1 });
    const { session } = setup({ value: 60 }, { queryClient });
    await screen.findByTestId('source-error-customer');
    const before = countOf('/customers/60');
    act(() =>
      session.update({
        me: makeMe({ id: 6, roles: ['QL_MAU'], permissions: ['customer.view'] }),
      }),
    );
    expectSafe(shows('Khách Của B'), 'Người mới phải thấy tên trong trang của mình');
    expect(countOf('/customers/60')).toBe(before);
  });
});
