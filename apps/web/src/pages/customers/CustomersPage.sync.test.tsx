import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  clickReady,
  dialog,
  field,
  hasButton,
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

const settle = () => act(async () => Promise.resolve());
const cancelButton = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Hủy' });

describe('10-11, CU-01', () => {
  setupCustomerTests();
  beforeEach(() => {
    modalProps.length = 0;
  });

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

  it('10-11.S5e: tạo xong mở ngay CU-02 khi danh sách chưa tải lại được thì chi tiết tự mở khóa', async () => {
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
    act(() => router().navigate('/khach-hang/900'));
    await screen.findByTestId('customer-info');
    await waitForSafe(
      () => !pageButton('Sửa thông tin').disabled,
      'GET chi tiết mới hơn mốc ghi thì phải mở khóa',
    );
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
