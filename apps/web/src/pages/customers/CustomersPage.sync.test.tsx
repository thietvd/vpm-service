import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  advanceClock,
  apiError,
  clickReady,
  dialog,
  field,
  choose,
  hasButton,
  makeCustomer,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageButton,
  pageShows,
  refetchInBackground,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
  settle,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import type { CustomerFormModalProps } from './CustomerFormModal';

/** Mọi props từng truyền cho hộp, để gọi lại callback của lần mở trước. */
const modalProps: CustomerFormModalProps[] = [];

vi.mock('./CustomerFormModal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./CustomerFormModal')>();
  return {
    ...actual,
    CustomerFormModal: function Wrapped(props: CustomerFormModalProps) {
      modalProps.push(props);
      return <actual.CustomerFormModal {...props} />;
    },
  };
});

const LIST_KEY = ['customers', 'listCustomers', 5, { page: 1, page_size: 50 }] as const;
const RELOAD_FAILED = 'nhưng chưa tải lại được dữ liệu.';

const cancelButton = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' });

describe('10-11, CU-01', () => {
  setupCustomerTests();
  beforeEach(() => {
    modalProps.length = 0;
  });
  afterEach(() => onlineManager.setOnline(true));

  async function openCreate(handler?: Parameters<typeof mockCustomerApi>[0]) {
    const api = mockCustomerApi(handler);
    const view = renderCustomers();
    await screen.findByTestId('customer-row-20');
    await clickReady('Tạo khách hàng');
    type('Tên khách hàng', 'Tên Vừa Lưu');
    type('Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
    return { ...api, ...view };
  }
  const isList = ({ method, path }: { method: string; path: string }) =>
    method === 'GET' && path === '/customers';

  it('10-11.S1d: danh sách tải nền lỗi 500 khi đang tạo thì giữ hộp và nháp, vẫn tạo được', async () => {
    let fail = false;
    const { queryClient, writes } = await openCreate({
      handler: (request) => {
        if (isList(request) && fail) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    fail = true;
    act(() => refetchInBackground(queryClient, LIST_KEY));
    await screen.findByRole('button', { name: 'Thử lại', hidden: true });
    expectSafe(field('Tên khách hàng').value === 'Tên Vừa Lưu', 'Hộp và nháp phải còn');
    fail = false;
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải tạo được');
    expect(writes().length).toBe(1);
  });

  it('10-11.S4i: gửi hai lần liền thì chỉ một lệnh tạo, hộp vẫn khóa đến khi ghi xong', async () => {
    const post = createDeferred<void>();
    const { writes } = await openCreate({
      handler: ({ method }, serve) => (method === 'POST' ? post.promise.then(serve) : NOT_HANDLED),
    });
    const form = dialog().querySelector('form')!;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    await settle();
    expect(writes().length).toBe(1);
    expect(cancelButton().disabled).toBe(true);
  });

  it('10-11.S4j: onSubmit và onClose của lần mở trước không có tác dụng', async () => {
    const { writes } = await openCreate();
    const stale = modalProps.at(-1)!;
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy' }));
    await waitForSafe(noDialog, 'Phải đóng hộp');
    await clickReady('Tạo khách hàng');
    act(() => {
      stale.onSubmit({
        kind: 'create',
        openSeq: stale.target.openSeq,
        input: {
          name: 'Tên Gửi Muộn',
          alias: null,
          register_address: 'Số 9',
          email: null,
          level: null,
          active: true,
        },
      } as never);
      stale.onClose();
    });
    await settle();
    expect([writes().length, noDialog()]).toEqual([0, false]);
  });

  it('10-11.S5d: tạo xong mà danh sách về cùng mốc với lần ghi thì nút Tạo còn khóa, tải lại thì mở', async () => {
    let sameTime = false;
    const { gets, writes } = await openCreate({
      handler: (request, serve) => {
        if (request.method === 'POST') sameTime = true;
        return request.method === 'GET' && sameTime ? serve() : NOT_HANDLED;
      },
    });
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Phải báo chưa tải lại được');
    expect(pageButton('Tạo khách hàng').disabled).toBe(true);
    sameTime = false;
    const before = gets('/customers').length;
    fireEvent.click(pageButton('Tải lại'));
    await waitForSafe(() => !pageButton('Tạo khách hàng').disabled, 'Phải mở khóa');
    expect([gets('/customers').length, writes().length]).toEqual([before + 1, 1]);
  });

  it('10-11.S5e: tạo xong mà danh sách trả 500 thì vẫn còn nút Mở khách hàng, mở ra thì chi tiết tự mở khóa', async () => {
    let fail = false;
    const { router } = await openCreate({
      handler: (request) => {
        if (request.method === 'POST') fail = true;
        if (isList(request) && fail) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Danh sách phải đang chờ');
    fireEvent.click(pageButton('Mở khách hàng'));
    await waitForSafe(() => router().pathname === '/khach-hang/900', 'Phải mở khách hàng vừa tạo');
    await screen.findByTestId('customer-info');
    await waitForSafe(
      () => !pageButton('Sửa thông tin').disabled,
      'GET chi tiết mới hơn mốc ghi thì phải mở khóa',
    );
  });

  /** 51 khách hàng: trang 2 có đúng một dòng. */
  const PAGE_TWO = Array.from({ length: 51 }, (_, index) =>
    makeCustomer({ id: 101 + index, name: `Mẫu ${101 + index}` }),
  );

  /** Đang tạo ở trang 2 thì người khác làm danh sách còn một trang. Trang 1 không có trong cache. */
  async function createWhileShrinking() {
    const pageOne = createDeferred<void>();
    let hold = false;
    let pageTwo: Promise<void> | null = null;
    const api = mockCustomerApi({
      customers: PAGE_TWO,
      handler: (request, serve) => {
        if (isList(request) && request.query['page'] === 1 && hold) {
          return pageOne.promise.then(serve);
        }
        return isList(request) && request.query['page'] === 2 && pageTwo !== null
          ? pageTwo.then(serve)
          : NOT_HANDLED;
      },
    });
    const view = renderCustomers();
    fireEvent.click(await screen.findByRole('button', { name: 'Trang 2' }));
    await screen.findByTestId('customer-row-151');
    await clickReady('Tạo khách hàng');
    type('Tên khách hàng', 'Tên Vừa Lưu');
    type('Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
    api.customers.delete(151);
    hold = true;
    view.queryClient.removeQueries({ queryKey: LIST_KEY, exact: true });
    act(() =>
      refetchInBackground(view.queryClient, [
        'customers',
        'listCustomers',
        5,
        { page: 2, page_size: 50 },
      ]),
    );
    await waitForSafe(
      () => screen.queryByTestId('customer-row-151') === null,
      'Trang 2 phải hết dòng',
    );
    const pageOneGets = () =>
      api.gets('/customers').filter(({ query }) => query['page'] === 1).length;
    const holdPageTwo = (gate: Promise<void> | null) => {
      pageTwo = gate;
    };
    return { ...api, ...view, pageOne, pageOneGets, holdPageTwo };
  }

  it('10-11.S1e: tổng số trang giảm khi đang tạo thì chưa lùi trang, bấm Lưu vẫn gửi đúng một POST', async () => {
    const { writes, pageOneGets } = await createWhileShrinking();
    await settle();
    expectSafe(
      !pageShows('Chưa có khách hàng nào'),
      'Còn khách hàng thì không được báo là chưa có',
    );
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    expect([writes().length, pageOneGets()]).toEqual([1, 1]);
  });

  it('10-11.S1f: đóng hộp rồi thì lùi về trang cuối', async () => {
    const { writes, pageOne, pageOneGets } = await createWhileShrinking();
    fireEvent.click(cancelButton());
    await waitForSafe(() => pageOneGets() === 2, 'Đóng hộp thì phải đọc trang cuối');
    pageOne.resolve();
    await screen.findByTestId('customer-row-101');
    expect([noDialog(), writes().length]).toEqual([true, 0]);
  });

  /** Tạo ở trang vượt cuối mà GET sau ghi chưa có kết quả: tổng đang có là tổng cũ. */
  it('10-11.S1g: GET sau ghi bị tạm dừng vì mất mạng thì chưa lùi trang, có mạng lại thì theo tổng mới', async () => {
    const { pageOneGets } = await createWhileShrinking();
    onlineManager.setOnline(false);
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    await settle();
    expect(pageOneGets()).toBe(1);
    expectSafe(hasButton('Tải lại'), 'Phải báo đã lưu mà chưa tải lại được');
    act(() => onlineManager.setOnline(true));
    await waitForSafe(
      () => screen.queryByTestId('customer-row-900') !== null,
      'Có mạng lại thì phải còn ở trang 2 và hiện khách hàng vừa thêm',
    );
    expect(pageOneGets()).toBe(1);
    expect(pageButton('Trang 2').getAttribute('aria-current')).toBe('page');
  });

  it('10-11.S1h: GET sau ghi bị hủy, dữ liệu còn bị đánh dấu cũ thì chưa lùi trang, tải lại thì theo tổng mới', async () => {
    const pageTwo = createDeferred<void>();
    const { pageOneGets, queryClient, holdPageTwo } = await createWhileShrinking();
    holdPageTwo(pageTwo.promise);
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    await act(() => queryClient.cancelQueries({ queryKey: ['customers'] }));
    await settle();
    expect(pageOneGets()).toBe(1);
    holdPageTwo(null);
    fireEvent.click(pageButton('Tải lại'));
    await screen.findByTestId('customer-row-900');
    expect(pageOneGets()).toBe(1);
  });

  it('10-3.12: chờ lọc đã lưu thì không xác nhận tải lại bằng danh sách chưa lọc', async () => {
    const preference = createDeferred<void>();
    let hold = false;
    let written = false;
    mockCustomerApi({
      customers: [makeCustomer(), makeCustomer({ id: 21, active: false })],
      preference: { filters_json: { active: false } },
      handler: (request, serve) => {
        if (request.method === 'POST') written = true;
        if (isList(request) && written) throw apiError(500, 'INTERNAL_ERROR');
        return request.path === '/me/preferences' && hold
          ? preference.promise.then(serve)
          : NOT_HANDLED;
      },
    });
    const { router, queryClient } = renderCustomers();
    await screen.findByTestId('customer-row-21');
    await clickReady('Tạo khách hàng');
    type('Tên khách hàng', 'Tên Vừa Lưu');
    type('Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Phải đang chờ tải lại');
    act(() => router().navigate('/no-access'));
    await waitForSafe(() => !hasButton('Tạo khách hàng'), 'Phải rời màn');

    // Bản chưa lọc mới hơn mốc ghi: đủ mọi điều kiện xác nhận, chỉ sai khóa.
    advanceClock();
    queryClient.setQueryData(LIST_KEY, { items: [makeCustomer()], total: 1 });
    hold = true;
    act(() => router().navigate('/khach-hang'));
    await waitForSafe(() => hasButton('Tạo khách hàng'), 'Phải về danh sách');
    await settle();
    expectSafe(!hasButton('Tải lại'), 'Chưa biết lọc thì chưa được có đường tải lại');
    preference.resolve();
    await waitForSafe(
      () => pageShows('Đã lưu, nhưng chưa tải lại được dữ liệu.'),
      'Danh sách đúng lọc chưa tải lại được thì khóa phải còn',
    );
    expect(pageButton('Tạo khách hàng').disabled).toBe(true);
  });

  it('10-3.13: chờ lọc đã lưu thì lỗi của danh sách chưa lọc không hiện, 0 GET chưa lọc', async () => {
    const preference = createDeferred<void>();
    let hold = false;
    const { gets } = mockCustomerApi({
      customers: [makeCustomer(), makeCustomer({ id: 21, active: false })],
      preference: { filters_json: { active: false } },
      handler: (request, serve) => {
        if (isList(request) && request.query['active'] === undefined) {
          throw apiError(500, 'INTERNAL_ERROR');
        }
        return request.path === '/me/preferences' && hold
          ? preference.promise.then(serve)
          : NOT_HANDLED;
      },
    });
    const { router } = renderCustomers();
    await screen.findByTestId('customer-row-21');
    choose(document.body, 'Lọc theo trạng thái', 'Tất cả trạng thái');
    await screen.findByRole('button', { name: 'Thử lại' });
    act(() => router().navigate('/no-access'));
    await waitForSafe(() => !hasButton('Tạo khách hàng'), 'Phải rời màn');

    hold = true;
    const before = gets('/customers').length;
    act(() => router().navigate('/khach-hang'));
    await waitForSafe(() => hasButton('Tạo khách hàng'), 'Phải về danh sách');
    await settle();
    expectSafe(!hasButton('Thử lại'), 'Chưa biết lọc thì chưa được có đường thử lại');
    expect(gets('/customers').length).toBe(before);
    preference.resolve();
    await screen.findByTestId('customer-row-21');
    expect(gets('/customers').length).toBe(before + 1);
  });

  it('10-11.S5f: danh sách chưa tải xong thì nút Tạo khóa', async () => {
    const list = createDeferred<void>();
    mockCustomerApi({
      handler: (request, serve) => (isList(request) ? list.promise.then(serve) : NOT_HANDLED),
    });
    renderCustomers();
    await waitForSafe(() => hasButton('Tạo khách hàng'), 'Trang phải dựng xong');
    expect(pageButton('Tạo khách hàng').disabled).toBe(true);
    list.resolve();
    await waitForSafe(() => !pageButton('Tạo khách hàng').disabled, 'Tải xong thì phải mở');
  });

  describe.each([403, 404] as const)('listCustomers trả %i', (status) => {
    const deniedError = () => apiError(status, status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');

    it(`10-11.S6f (${status}): đang tạo thì đóng hộp, xóa cache và dòng cũ, chờ bấm thử lại`, async () => {
      let denied = false;
      const { queryClient, gets } = await openCreate({
        handler: (request) => {
          if (isList(request) && denied) throw deniedError();
          return NOT_HANDLED;
        },
      });
      denied = true;
      act(() => refetchInBackground(queryClient, LIST_KEY));
      await waitForSafe(noDialog, 'Hộp tạo phải đóng');
      expectSafe(
        queryClient.getQueryData(LIST_KEY) === undefined &&
          !pageShows('Khách Hai Mươi') &&
          !pageShows('Tên Vừa Lưu'),
        'Cache, dòng cũ và nháp phải mất',
      );
      expect(pageButton('Tạo khách hàng').disabled).toBe(true);
      const count = gets('/customers').length;
      await settle();
      expect(gets('/customers').length).toBe(count);
      denied = false;
      fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
      await screen.findByTestId('customer-row-20');
      expect(gets('/customers').length).toBe(count + 1);
    });

    it(`10-11.S6g (${status}): sau khi báo đã tạo thì xóa hẳn tên và nút mở khách hàng, thử lại chờ hay lỗi 500 cũng không hiện lại`, async () => {
      const retryGate = createDeferred<void>();
      let step: 'ok' | 'denied' | 'retry' = 'ok';
      const { queryClient } = await openCreate({
        handler: (request) => {
          if (!isList(request) || step === 'ok') return NOT_HANDLED;
          if (step === 'retry') return retryGate.promise;
          step = 'retry';
          throw deniedError();
        },
      });
      fireEvent.click(saveButton());
      await waitForSafe(() => hasButton('Mở khách hàng'), 'Phải báo đã tạo');
      const gone = () => !pageShows('Tên Vừa Lưu') && !hasButton('Mở khách hàng');
      step = 'denied';
      act(() => refetchInBackground(queryClient, LIST_KEY));
      fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
      await settle();
      expectSafe(gone(), 'GET thử lại còn chờ thì tên không được hiện lại');
      await act(async () => {
        retryGate.reject(apiError(500, 'INTERNAL_ERROR'));
        await Promise.resolve();
      });
      await screen.findByRole('button', { name: 'Thử lại' });
      expectSafe(gone(), 'GET thử lại lỗi 500 thì tên không được hiện lại');
    });
  });
});
