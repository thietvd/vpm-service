import type { Permission } from '@vpm/shared';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  ADMIN_PERMISSIONS,
  advanceClock,
  apiError,
  clickReady,
  COORD_PERMISSIONS,
  customerSession,
  EDIT_KINDS,
  field,
  hasButton,
  makeBranch,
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
import {
  box,
  CONFIG_PATH,
  configButton,
  press,
  SAVE,
  typeIn,
} from '../../../test/helpers/customer-config';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { managementRoutes } from '../../routes/management';
import { canEnter } from '../../routes/route-access';

const configPanel = vi.hoisted(() => ({ renders: 0 }));

vi.mock('./ConfigPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ConfigPanel')>();
  return {
    ...actual,
    ConfigPanel: function Counted(props: Parameters<typeof actual.ConfigPanel>[0]) {
      configPanel.renders += 1;
      return <actual.ConfigPanel {...props} />;
    },
  };
});

const [INFO, BRANCH, CONTACT] = EDIT_KINDS;
const RELOAD_FAILED = 'nhưng chưa tải lại được dữ liệu.';
const row = (id: number) => screen.findByTestId(`branch-row-${id}`);

async function editOther(kind: (typeof EDIT_KINDS)[number], value: string): Promise<void> {
  await clickReady(kind.openButton);
  type(kind.otherField, value);
  fireEvent.click(saveButton());
  await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
}

describe('CU-02 CustomerDetailPage', () => {
  setupCustomerTests();
  beforeEach(() => {
    configPanel.renders = 0;
  });
  afterEach(() => onlineManager.setOnline(true));

  it.each([
    ['ADMIN', ADMIN_PERMISSIONS, true],
    ['COORD', COORD_PERMISSIONS, true],
    ['không có customer.view', ['equipment.view'] as Permission[], false],
  ] as const)('10-1.3: vai %s vào CU-02 đúng quyền', (_role, permissions, allowed) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions: [...permissions] });
    expect(canEnter('/khach-hang/20', me, managementRoutes)).toBe(allowed);
  });

  it.each([
    ['ADMIN', ADMIN_PERMISSIONS, true],
    ['COORD', COORD_PERMISSIONS, false],
  ] as const)(
    '10-1.4: vai %s xem đủ khối thông tin và chi nhánh, nút ghi theo customer.manage',
    async (_role, permissions, canWrite) => {
      mockCustomerApi();
      renderCustomers('/khach-hang/20', { session: customerSession([...permissions]) });
      await row(31);
      await screen.findByTestId('customer-info');
      expect(
        ['Sửa thông tin', 'Thêm chi nhánh', 'Sửa chi nhánh Nhánh Một'].map((name) =>
          hasButton(name),
        ),
      ).toEqual([canWrite, canWrite, canWrite]);
    },
  );

  it.each([
    ['ADMIN', ADMIN_PERMISSIONS, true],
    ['COORD', COORD_PERMISSIONS, false],
  ] as const)(
    '10-1.5: vai %s, khối cấu hình chỉ dựng khi có customer.manage, thiếu thì 0 lần dựng và 0 GET',
    async (_role, permissions, canManage) => {
      const { gets } = mockCustomerApi();
      renderCustomers('/khach-hang/20', { session: customerSession([...permissions]) });
      await screen.findByTestId('contact-row-51');
      await settle();
      expect([
        configPanel.renders > 0,
        screen.queryByTestId('customer-config') !== null,
        gets(CONFIG_PATH).length,
      ]).toEqual([canManage, canManage, canManage ? 1 : 0]);
      expect(pageShows('Cấu hình')).toBe(canManage);
    },
  );

  it.each([
    [
      'ADMIN',
      ADMIN_PERMISSIONS,
      'Khách hàng này chưa có chi nhánh nào. Bấm "Thêm chi nhánh" để thêm chi nhánh đầu tiên.',
      'This customer has no branches yet. Select "Add branch" to add the first one.',
    ],
    [
      'COORD',
      COORD_PERMISSIONS,
      'Khách hàng này chưa có chi nhánh nào. Liên hệ người có quyền Quản lý khách hàng nếu cần thêm.',
      'This customer has no branches yet. Contact someone with the Manage customers permission to add one.',
    ],
  ] as const)(
    '10-5.10: chưa có chi nhánh nào, vai %s thấy bước tiếp theo đúng quyền, theo vi và en',
    async (_role, permissions, vi, en) => {
      mockCustomerApi({ branches: [] });
      renderCustomers('/khach-hang/20', { session: customerSession([...permissions]) });
      await waitForSafe(() => pageShows(vi), 'Câu tiếng Việt phải nêu đúng bước tiếp theo');
      await act(() => i18n.changeLanguage('en'));
      expectSafe(pageShows(en), 'Câu tiếng Anh phải nêu đúng bước tiếp theo');
    },
  );

  it('10-11.S0: GET chi tiết lỗi khi chưa có dữ liệu thì thay cả trang, thử lại được', async () => {
    let fail = true;
    const { gets } = mockCustomerApi({
      handler: ({ path }) => {
        if (path === '/customers/20' && fail) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    renderCustomers('/khach-hang/20');
    const retry = await screen.findByRole('button', { name: 'Thử lại' });
    expectSafe(
      screen.queryByTestId('customer-branches') === null,
      'Chưa có khách hàng thì chưa dựng khối chi nhánh',
    );
    fail = false;
    fireEvent.click(retry);
    await screen.findByTestId('customer-info');
    expect(gets('/customers/20').length).toBe(2);
  });

  it('10-11.S8: ghi chi nhánh xong, GET chi tiết trả 500 thì hộp sửa thông tin và nháp còn nguyên', async () => {
    const detail = createDeferred<void>();
    let hold = false;
    let fail = false;
    const { gets } = mockCustomerApi({
      handler: ({ method, path }) => {
        if (method !== 'GET' || path !== '/customers/20') return NOT_HANDLED;
        if (fail) throw apiError(500, 'INTERNAL_ERROR');
        return hold ? detail.promise : NOT_HANDLED;
      },
    });
    renderCustomers('/khach-hang/20');
    await row(31);
    hold = true;
    await editOther(BRANCH, 'Số 99 Đường Mẫu');
    await clickReady(INFO.openButton);
    type(INFO.nameField, 'Tên Nháp');

    await act(async () => {
      detail.reject(apiError(500, 'INTERNAL_ERROR'));
      await Promise.resolve();
    });
    const retry = await screen.findByRole('button', { name: 'Thử lại', hidden: true });
    expectSafe(field(INFO.nameField).value === 'Tên Nháp', 'Hộp và nháp phải còn nguyên');
    expectSafe(
      screen.queryByTestId('customer-info') !== null &&
        screen.queryByTestId('branch-row-31') !== null,
      'Cây CU-02 phải còn nguyên',
    );
    hold = false;
    fail = false;
    const before = gets('/customers/20').length;
    fireEvent.click(retry);
    await waitForSafe(
      () => screen.queryByRole('button', { name: 'Thử lại', hidden: true }) === null,
      'Thử lại được thì hết dải lỗi',
    );
    expect(gets('/customers/20').length).toBe(before + 1);
    expectSafe(field(INFO.nameField).value === 'Tên Nháp', 'Thử lại xong nháp vẫn còn');
  });

  it.each([
    { p: BRANCH, q: INFO },
    { p: INFO, q: BRANCH },
  ])(
    '10-13.1: khối $p.label lưu xong mà GET lỗi thì chỉ khối đó khóa, khối $q.label vẫn lưu được',
    async ({ p, q }) => {
      const heldQ = createDeferred<void>();
      let writtenP = false;
      let failP = true;
      const { gets, writes } = mockCustomerApi({
        handler: ({ method, path }, serve) => {
          if (method === 'PUT' && path === p.putPath) writtenP = true;
          if (method !== 'GET' || !writtenP) return NOT_HANDLED;
          if (path === p.getPath && failP) throw apiError(500, 'INTERNAL_ERROR');
          // Giữ GET của khối kia, để nó không kịp xác nhận hộ khóa của khối vừa ghi.
          return path === q.getPath ? heldQ.promise.then(serve) : NOT_HANDLED;
        },
      });
      renderCustomers('/khach-hang/20');
      await row(31);
      await editOther(p, 'Giá trị mới P');
      await waitForSafe(() => pageShows(RELOAD_FAILED), 'Khối vừa ghi phải báo chưa tải lại được');

      await editOther(q, 'Giá trị mới Q');
      const putsOf = (path: string) => writes().filter((item) => item.path === path).length;
      expect([putsOf(p.putPath), putsOf(q.putPath)]).toEqual([1, 1]);

      const before = gets(p.getPath).length;
      failP = false;
      heldQ.resolve();
      const reloads = screen.getAllByRole('button', { name: 'Tải lại' });
      expect(reloads.length).toBe(1);
      fireEvent.click(reloads[0]!);
      await waitForSafe(() => !pageShows(RELOAD_FAILED), 'Tải lại được thì hết cảnh báo');
      expect(gets(p.getPath).length).toBe(before + 1);
      expect(writes().length).toBe(2);
      await waitForSafe(() => !pageButton(p.openButton).disabled, 'Khối vừa tải lại phải mở khóa');
    },
  );

  it.each([
    { p: BRANCH, buttons: ['Thêm chi nhánh', 'Sửa chi nhánh Nhánh Một'] },
    { p: INFO, buttons: ['Sửa thông tin'] },
  ])(
    '10-13.2: khối $p.label chưa tải lại được thì mọi nút ghi của nó khóa',
    async ({ p, buttons }) => {
      let written = false;
      const { writes } = mockCustomerApi({
        // Khối chi nhánh lỗi thì bảng nhường chỗ cho báo lỗi, nên cho mọi GET trả về cùng mốc với lần ghi.
        handler: ({ method }, serve) => {
          if (method === 'PUT') written = true;
          return method === 'GET' && written ? serve() : NOT_HANDLED;
        },
      });
      renderCustomers('/khach-hang/20');
      await row(31);
      await editOther(p, 'Giá trị mới');
      await waitForSafe(() => pageShows(RELOAD_FAILED), 'Phải báo chưa tải lại được');
      expect(buttons.map((name) => pageButton(name).disabled)).toEqual(buttons.map(() => true));
      fireEvent.click(pageButton(buttons[0]!));
      expect([noDialog(), writes().length]).toEqual([true, 1]);
    },
  );

  it('10-13.3: chi nhánh của A chưa tải lại được, sang B vẫn sửa được chi nhánh của B khi GET của B còn chờ', async () => {
    const branchesB = createDeferred<void>();
    let written = false;
    const { writes } = mockCustomerApi({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT') written = true;
        if (method !== 'GET' || !written) return NOT_HANDLED;
        if (path === '/customers/20/branches') throw apiError(500, 'INTERNAL_ERROR');
        // Giữ GET của B, để nó không xác nhận hộ khi hai khách hàng dùng nhầm chung một khóa.
        return path === '/customers/21/branches' ? branchesB.promise.then(serve) : NOT_HANDLED;
      },
    });
    const { router } = renderCustomers('/khach-hang/21');
    await row(41);
    act(() => router().navigate('/khach-hang/20'));
    await row(31);
    await editOther(BRANCH, 'Số 99 Đường Mẫu');
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Chi nhánh của A phải đang chờ');

    act(() => router().navigate('/khach-hang/21'));
    await clickReady('Sửa chi nhánh Nhánh B');
    type('Địa chỉ', 'Số 41 Đường Mẫu');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
    expectSafe(
      writes()
        .map((item) => item.path)
        .join() === '/customers/20/branches/31,/customers/21/branches/41',
      'Mỗi khách hàng đúng một PUT chi nhánh',
    );
  });

  it('10-13.5: khối liên hệ lưu xong mà GET lỗi thì chỉ khối đó khóa, khối cấu hình vẫn lưu được', async () => {
    const heldConfig = createDeferred<void>();
    let written = false;
    let fail = true;
    const { gets, writes } = mockCustomerApi({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT' && path === CONTACT.putPath) written = true;
        if (method !== 'GET' || !written) return NOT_HANDLED;
        if (path === CONTACT.getPath && fail) throw apiError(500, 'INTERNAL_ERROR');
        return path === CONFIG_PATH ? heldConfig.promise.then(serve) : NOT_HANDLED;
      },
    });
    renderCustomers('/khach-hang/20');
    await editOther(CONTACT, 'Giá trị mới P');
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Khối liên hệ phải báo chưa tải lại được');
    expect(pageButton('Thêm liên hệ').disabled).toBe(true);

    typeIn('Địa chỉ nhận 1', 'nhap@example.com');
    press(SAVE);
    const putsOf = (path: string) => writes().filter((item) => item.path === path).length;
    await waitForSafe(
      () => pageShows('Đã lưu "Cấu hình khách hàng"'),
      'Khối cấu hình phải lưu được',
    );
    expect([putsOf(CONTACT.putPath), putsOf(CONFIG_PATH)]).toEqual([1, 1]);

    heldConfig.resolve();
    await waitForSafe(() => !box('Địa chỉ nhận 1').disabled, 'Khối cấu hình phải mở khóa');
    const before = gets(CONTACT.getPath).length;
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
    await waitForSafe(() => !pageButton('Thêm liên hệ').disabled, 'Tải lại được thì phải mở khóa');
    expect([gets(CONTACT.getPath).length, writes().length]).toEqual([before + 1, 2]);
  });

  it('10-13.6: khối cấu hình lưu xong mà GET lỗi thì chỉ khối đó khóa, khối liên hệ vẫn lưu được', async () => {
    const heldContacts = createDeferred<void>();
    let written = false;
    let fail = true;
    const { gets, writes } = mockCustomerApi({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT' && path === CONFIG_PATH) written = true;
        if (method !== 'GET' || !written) return NOT_HANDLED;
        if (path === CONFIG_PATH && fail) throw apiError(500, 'INTERNAL_ERROR');
        return path === CONTACT.getPath ? heldContacts.promise.then(serve) : NOT_HANDLED;
      },
    });
    renderCustomers('/khach-hang/20');
    await clickReady('Thêm địa chỉ nhận');
    typeIn('Địa chỉ nhận 4', 'nhap@example.com');
    press(SAVE);
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Khối cấu hình phải báo chưa tải lại được');
    expect(configButton(SAVE).disabled && box('Địa chỉ nhận 1').disabled).toBe(true);

    await editOther(CONTACT, 'Giá trị mới Q');
    expectSafe(
      writes()
        .map((item) => item.path)
        .join() === `${CONFIG_PATH},${CONTACT.putPath}`,
      'Mỗi khối đúng một PUT',
    );
    heldContacts.resolve();
    fail = false;
    const before = gets(CONFIG_PATH).length;
    press('Tải lại');
    await waitForSafe(() => !box('Địa chỉ nhận 1').disabled, 'Tải lại được thì phải mở khóa');
    expect([gets(CONFIG_PATH).length, writes().length]).toEqual([before + 1, 2]);
  });

  it('10-13.7: liên hệ của A chưa tải lại được, sang B vẫn sửa được liên hệ của B khi GET của B còn chờ', async () => {
    const contactsB = createDeferred<void>();
    let written = false;
    const { writes } = mockCustomerApi({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT') written = true;
        if (method !== 'GET' || !written) return NOT_HANDLED;
        if (path === CONTACT.getPath) throw apiError(500, 'INTERNAL_ERROR');
        return path === '/customers/21/contacts' ? contactsB.promise.then(serve) : NOT_HANDLED;
      },
    });
    const { router } = renderCustomers('/khach-hang/21');
    await screen.findByTestId('contact-row-61');
    act(() => router().navigate('/khach-hang/20'));
    await editOther(CONTACT, 'Giá trị mới');
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Liên hệ của A phải đang chờ');

    act(() => router().navigate('/khach-hang/21'));
    await clickReady('Sửa liên hệ Liên Hệ B');
    type('Chức danh', 'Giá trị của B');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong phải đóng hộp');
    expectSafe(
      writes()
        .map((item) => item.path)
        .join() === '/customers/20/contacts/51,/customers/21/contacts/61',
      'Mỗi khách hàng đúng một PUT liên hệ',
    );
  });

  it('10-13.8: cấu hình của A chưa tải lại được, sang B vẫn lưu được cấu hình của B khi GET của B còn chờ', async () => {
    const configB = createDeferred<void>();
    let written = false;
    const { writes } = mockCustomerApi({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT') written = true;
        if (method !== 'GET' || !written) return NOT_HANDLED;
        if (path === CONFIG_PATH) throw apiError(500, 'INTERNAL_ERROR');
        return path === '/customers/21/config' ? configB.promise.then(serve) : NOT_HANDLED;
      },
    });
    const { router } = renderCustomers('/khach-hang/21');
    await clickReady('Thêm địa chỉ nhận');
    act(() => router().navigate('/khach-hang/20'));
    await clickReady('Thêm địa chỉ nhận');
    typeIn('Địa chỉ nhận 4', 'nhap@example.com');
    press(SAVE);
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Cấu hình của A phải đang chờ');

    act(() => router().navigate('/khach-hang/21'));
    await clickReady('Thêm địa chỉ nhận');
    typeIn('Địa chỉ nhận 4', 'nhap.b@example.com');
    press(SAVE);
    await waitForSafe(() => writes().length === 2, 'Phải gửi PUT của B');
    expectSafe(
      writes()
        .map((item) => item.path)
        .join() === '/customers/20/config,/customers/21/config',
      'Mỗi khách hàng đúng một PUT cấu hình',
    );
  });

  it('10-13.4: thông tin của A đang chờ, nút Sửa của B khóa đến khi GET của B về', async () => {
    const detailB = createDeferred<void>();
    let written = false;
    mockCustomerApi({
      handler: ({ method, path }, serve) => {
        if (method === 'PUT') written = true;
        if (method !== 'GET' || !written) return NOT_HANDLED;
        if (path === '/customers/20') throw apiError(500, 'INTERNAL_ERROR');
        return path === '/customers/21' ? detailB.promise.then(serve) : NOT_HANDLED;
      },
    });
    const { router } = renderCustomers('/khach-hang/21');
    await row(41);
    act(() => router().navigate('/khach-hang/20'));
    await row(31);
    await editOther(INFO, 'Số 99 Đường Mẫu');
    await waitForSafe(() => pageShows(RELOAD_FAILED), 'Thông tin của A phải đang chờ');

    act(() => router().navigate('/khach-hang/21'));
    await row(41);
    await settle();
    expect(pageButton('Sửa thông tin').disabled).toBe(true);
    await act(async () => {
      // Bản tải về sau lần ghi.
      advanceClock();
      detailB.resolve();
      await Promise.resolve();
    });
    await waitForSafe(() => !pageButton('Sửa thông tin').disabled, 'GET của B về thì phải mở nút');
  });

  /** Cache của B thiếu đúng một điều kiện xác nhận tải lại, các điều kiện khác đều đủ. */
  it.each([
    ['13.4a', 'mới hơn lần ghi nhưng đang tải lại', 'fetching'],
    ['13.4b', 'mới hơn lần ghi nhưng đã bị đánh dấu cũ', 'invalidated'],
    ['13.4c', 'vừa tải xong nhưng cùng mốc với lần ghi', 'sameTime'],
  ] as const)(
    '10-%s: thông tin của A đang chờ, bản của B %s thì nút Sửa của B vẫn khóa',
    async (_id, _label, missing) => {
      const detailB = createDeferred<void>();
      let written = false;
      const { customers } = mockCustomerApi({
        handler: ({ method, path }, serve) => {
          if (method === 'PUT') written = true;
          if (method !== 'GET' || !written) return NOT_HANDLED;
          if (path === '/customers/20') throw apiError(500, 'INTERNAL_ERROR');
          if (path === '/customers/21' && missing !== 'sameTime')
            return detailB.promise.then(serve);
          // Mọi GET khác giữ nguyên giờ, để mốc của B đúng bằng mốc ghi.
          return serve();
        },
      });
      const { router, queryClient } = renderCustomers('/khach-hang/20');
      await row(31);
      await editOther(INFO, 'Số 99 Đường Mẫu');
      await waitForSafe(() => pageShows(RELOAD_FAILED), 'Thông tin của A phải đang chờ');

      const keyB = ['customers', 'getCustomer', 5, 21];
      if (missing !== 'sameTime') {
        advanceClock();
        queryClient.setQueryData(keyB, customers.get(21));
      }
      if (missing === 'invalidated') {
        await act(() => queryClient.invalidateQueries({ queryKey: keyB }));
      }
      act(() => router().navigate('/khach-hang/21'));
      await row(41);
      if (missing === 'invalidated') {
        // Hủy GET thì bản cũ quay về, vẫn mang dấu cũ.
        await act(() => queryClient.cancelQueries({ queryKey: keyB }));
      }
      await settle();
      const state = queryClient.getQueryState(keyB)!;
      expect([state.status, state.fetchStatus, state.isInvalidated]).toEqual([
        'success',
        missing === 'fetching' ? 'fetching' : 'idle',
        missing === 'invalidated',
      ]);
      expect(pageButton('Sửa thông tin').disabled).toBe(true);
    },
  );

  it('10-15.1: lưu cột chi nhánh giữ nguyên cột liên hệ đã lưu, bộ lọc rỗng', async () => {
    const { preferenceWrites } = mockCustomerApi({
      preference: {
        columns_json: ['branches.address', 'branches.type', 'contacts.title', 'contacts.email'],
      },
    });
    renderCustomers('/khach-hang/20');
    await row(31);
    fireEvent.click(
      within(screen.getByTestId('customer-branches')).getByRole('button', { name: 'Cột hiển thị' }),
    );
    const box = await screen.findByRole('dialog');
    fireEvent.click(await within(box).findByRole('checkbox', { name: 'Loại chi nhánh' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(() => preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    const {
      screen_code: code,
      columns_json: columns,
      filters_json: filters,
    } = preferenceWrites()[0]!.body as {
      screen_code: string;
      columns_json: string[];
      filters_json: Record<string, unknown>;
    };
    expectSafe(
      code === 'CU-02' && Object.keys(filters).length === 0,
      'Phải lưu đúng mã màn, bộ lọc rỗng',
    );
    expectExactIdSet(
      columns,
      ['contacts.title', 'contacts.email', 'branches.address'],
      'Cột đã lưu',
    );
    await waitForSafe(
      () => screen.getByTestId('branch-row-31').textContent?.includes('Tại chỗ') === false,
      'Cột loại phải ẩn',
    );
  });

  it('10-15.2: đặt lại bảng chi nhánh không đổi cột liên hệ', async () => {
    const { preferenceWrites } = mockCustomerApi({
      preference: { columns_json: ['branches.address', 'contacts.title'] },
    });
    renderCustomers('/khach-hang/20');
    await row(31);
    fireEvent.click(
      within(screen.getByTestId('customer-branches')).getByRole('button', { name: 'Cột hiển thị' }),
    );
    const box = await screen.findByRole('dialog');
    fireEvent.click(await within(box).findByRole('button', { name: 'Đặt lại mặc định' }));
    await waitForSafe(() => preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    expectExactIdSet(
      preferenceWrites()[0]!.body['columns_json'] as string[],
      ['contacts.title'],
      'Cột đã lưu',
    );
  });

  it.each(EDIT_KINDS)(
    '10-11.S2a: đang mở hộp $label của A mà sang B thì đóng hộp, không còn nháp',
    async (kind) => {
      mockCustomerApi();
      // Xem B trước, để lúc quay lại B có dữ liệu ngay và không phải qua màn đang tải.
      const { router } = renderCustomers('/khach-hang/21');
      await row(41);
      act(() => router().navigate('/khach-hang/20'));
      await row(31);
      await clickReady(kind.openButton);
      type(kind.nameField, 'Tên Nháp');
      act(() => router().navigate('/khach-hang/21'));
      await row(41);
      await settle();
      expectSafe(noDialog() && !pageShows('Tên Nháp'), 'Sang B thì hộp và nháp của A phải mất');
    },
  );

  it.each([
    ['dữ liệu', null],
    ['lỗi', apiError(500, 'INTERNAL_ERROR')],
  ] as const)(
    '10-11.S2b [Hồi quy]: GET chi nhánh của A về muộn (%s) thì màn B chỉ hiện chi nhánh của B',
    async (_label, error) => {
      const branchesA = createDeferred<void>();
      mockCustomerApi({
        branches: [makeBranch(), makeBranch({ id: 41, customer_id: 21, name: 'Nhánh B' })],
        handler: ({ method, path }, serve) =>
          method === 'GET' && path === '/customers/20/branches'
            ? branchesA.promise.then(serve)
            : NOT_HANDLED,
      });
      const { router } = renderCustomers('/khach-hang/20');
      await screen.findByTestId('customer-info');
      act(() => router().navigate('/khach-hang/21'));
      await row(41);
      await act(async () => {
        if (error === null) branchesA.resolve();
        else branchesA.reject(error);
        await Promise.resolve();
      });
      await settle();
      expectSafe(
        screen.queryByTestId('branch-row-31') === null &&
          screen.queryByRole('button', { name: 'Thử lại' }) === null &&
          screen.queryByTestId('branch-row-41') !== null,
        'Kết quả của A không được hiện ở B',
      );
    },
  );

  it.each([
    ['trả 500', 'failed'],
    ['bị tạm dừng vì mất mạng', 'paused'],
  ] as const)(
    '10-11.S5g: thông tin của A chưa tải lại được, sang B chưa có cache mà GET đầu %s thì vẫn báo đã lưu, Tải lại chỉ gọi GET',
    async (_label, mode) => {
      let written = false;
      const { gets, writes } = mockCustomerApi({
        handler: ({ method, path }) => {
          if (method === 'PUT') written = true;
          if (method === 'GET' && written && /^\/customers\/\d+$/.test(path)) {
            throw apiError(500, 'INTERNAL_ERROR');
          }
          return NOT_HANDLED;
        },
      });
      const { router } = renderCustomers('/khach-hang/20');
      await row(31);
      await clickReady(INFO.openButton);
      type(INFO.nameField, 'Tên Vừa Lưu');
      fireEvent.click(saveButton());
      await waitForSafe(() => pageShows(RELOAD_FAILED), 'Thông tin của A phải đang chờ');

      onlineManager.setOnline(mode === 'failed');
      act(() => router().navigate('/khach-hang/21'));
      await waitForSafe(
        () => pageShows('Đã lưu, nhưng chưa tải lại được dữ liệu.') && hasButton('Tải lại'),
        'Chưa có dữ liệu của B vẫn phải báo đã lưu mà chưa tải lại được',
      );
      expectSafe(!pageShows('Tên Vừa Lưu'), 'Sang B thì không được nêu tên của A');

      written = false;
      const before = gets('/customers/21').length;
      fireEvent.click(pageButton('Tải lại'));
      await settle();
      act(() => onlineManager.setOnline(true));
      await screen.findByTestId('customer-info');
      await waitForSafe(() => !pageButton(INFO.openButton).disabled, 'GET của B về thì mở khóa');
      expect([gets('/customers/21').length, writes().length]).toEqual([before + 1, 1]);
    },
  );

  it('10-11.S8b: GET chi tiết lỗi nền thì chỉ thêm dải lỗi, không có câu "đã lưu"', async () => {
    let fail = false;
    mockCustomerApi({
      handler: ({ path }) => {
        if (path === '/customers/20' && fail) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    const { queryClient } = renderCustomers('/khach-hang/20');
    await row(31);
    fail = true;
    act(() => refetchInBackground(queryClient, INFO.queryKey));
    await screen.findByRole('button', { name: 'Thử lại' });
    expectSafe(
      screen.queryByTestId('customer-info') !== null && !pageShows('Đã lưu'),
      'Phải giữ dữ liệu và chỉ báo lỗi tải',
    );
  });
});
