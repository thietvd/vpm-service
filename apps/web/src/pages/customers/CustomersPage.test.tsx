import type { Permission } from '@vpm/shared';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  ADMIN_PERMISSIONS,
  bodyIs,
  choose,
  clickReady,
  COORD_PERMISSIONS,
  customerSession,
  hasButton,
  makeCustomer,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageButton,
  pageShows,
  queryIs,
  renderCustomers,
  saveButton,
  setupCustomerTests,
  type,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { expectSafeEqual } from '../../../test/helpers/safe-expect';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { buildManagementNavItems } from '../../layout/nav-items';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';

/** 51 khách hàng đang hoạt động (id 101–151) và 51 đã ngừng (id 201–251). */
const MANY = [true, false].flatMap((active) =>
  Array.from({ length: 51 }, (_, index) => {
    const id = (active ? 101 : 201) + index;
    return makeCustomer({ id, name: `Mẫu ${id}`, active });
  }),
);
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

const rowIds = () =>
  screen
    .queryAllByTestId(/^customer-row-/)
    .map((row) => Number(row.getAttribute('data-testid')!.replace('customer-row-', '')));
const row = (id: number) => screen.findByTestId(`customer-row-${id}`);
const pageShown = () => screen.getByRole('button', { current: 'page' }).textContent;

async function openPageTwo(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Trang 2' }));
}

const setActive = (option: string) => choose(document.body, 'Lọc theo trạng thái', option);

function search(value: string): void {
  const input = screen.getByRole('textbox', { name: 'Tìm khách hàng' });
  fireEvent.change(input, { target: { value } });
  fireEvent.submit(input);
}

describe('CU-01 CustomersPage', () => {
  setupCustomerTests();

  it.each([
    ['ADMIN', ADMIN_PERMISSIONS, true],
    ['COORD', COORD_PERMISSIONS, true],
    ['không có customer.view', ['equipment.view'] as Permission[], false],
  ] as const)('10-1.1: vai %s vào CU-01 và thấy menu đúng quyền', (_role, permissions, allowed) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions: [...permissions] });
    expect(canEnter('/khach-hang', me, managementRoutes)).toBe(allowed);
    const item = buildManagementNavItems(managementRoutes).find(
      (candidate) => candidate.path === '/khach-hang',
    );
    expectSafe(
      item !== undefined && item.order === 10 && hasRouteAccess(me, item.access) === allowed,
      'Quyền thấy mục menu phải khớp quyền vào trang',
    );
  });

  it.each([
    ['ADMIN', ADMIN_PERMISSIONS, true],
    ['COORD', COORD_PERMISSIONS, false],
  ] as const)(
    '10-1.2: vai %s xem được danh sách, nút Tạo theo customer.manage',
    async (_role, permissions, canCreate) => {
      mockCustomerApi();
      renderCustomers('/khach-hang', { session: customerSession([...permissions]) });
      await row(20);
      expect(hasButton('Tạo khách hàng')).toBe(canCreate);
      expect(hasButton('Xem chi tiết khách hàng Khách Hai Mươi')).toBe(true);
    },
  );

  it('10-3.1: từ trang 2 đổi lọc trạng thái thì về trang 1, đúng tập khách hàng và tổng số', async () => {
    const { gets } = mockCustomerApi({ customers: MANY });
    renderCustomers();
    await openPageTwo();
    await row(151);
    setActive('Ngừng hoạt động');
    await row(250);
    expectSafe(
      queryIs(gets('/customers').at(-1)?.query, { active: false, page: 1, page_size: 50 }),
      'Đổi lọc phải đọc trang 1 với lọc mới',
    );
    expectExactIdSet(rowIds(), range(201, 250), 'Khách hàng đã ngừng, trang 1');
    expectSafe(
      screen.getByTestId('customers-total').textContent === 'Tổng 51 khách hàng',
      'Tổng số phải theo lọc mới',
    );
  });

  it('10-3.2: từ trang 2 bấm Tìm thì về trang 1, q đã cắt khoảng trắng', async () => {
    const { gets } = mockCustomerApi({ customers: MANY });
    renderCustomers();
    await openPageTwo();
    await row(151);
    search('  Mẫu 1  ');
    await row(101);
    expectSafe(
      queryIs(gets('/customers').at(-1)?.query, { q: 'Mẫu 1', page: 1, page_size: 50 }),
      'Bấm Tìm phải đọc trang 1 với từ khóa đã cắt khoảng trắng',
    );
  });

  it('10-3.3: đứng ở trang 2 có lọc, mở chi tiết rồi quay lại thì còn nguyên trang và lọc', async () => {
    const { gets } = mockCustomerApi({ customers: MANY });
    const { router } = renderCustomers();
    await row(101);
    search('Mẫu');
    setActive('Ngừng hoạt động');
    await openPageTwo();
    await clickReady('Xem chi tiết khách hàng Mẫu 251');
    await waitForSafe(() => router().pathname === '/khach-hang/251', 'Phải mở chi tiết');
    const before = gets('/customers').length;

    act(() => router().navigate(-1));
    await row(251);
    expectExactIdSet(rowIds(), [251], 'Khách hàng ở trang đang xem');
    expectSafe(pageShown() === '2', 'Phải về đúng trang 2');
    expectSafe(
      gets('/customers')
        .slice(before)
        .every(
          ({ query }) => query['page'] === 2 && query['active'] === false && query['q'] === 'Mẫu',
        ),
      'Quay lại thì không được đọc trang hay lọc khác',
    );
    expectSafe(
      screen.getByRole<HTMLInputElement>('textbox', { name: 'Tìm khách hàng' }).value === 'Mẫu',
      'Ô tìm phải còn từ khóa',
    );
  });

  it('10-3.4: URL và lịch sử của trang không chứa từ khóa, trang hay bộ lọc', async () => {
    mockCustomerApi({ customers: MANY });
    const { router } = renderCustomers();
    await row(101);
    search('Mẫu');
    setActive('Ngừng hoạt động');
    await openPageTwo();
    await row(251);
    const { pathname, search: query, hash, state } = router();
    expectSafe(
      pathname === '/khach-hang' && query === '' && hash === '' && state === null,
      'URL và lịch sử chỉ được có đường dẫn của màn',
    );
  });

  it('10-3.5: đổi phiên thì không khôi phục trang và lọc của phiên trước', async () => {
    const { gets } = mockCustomerApi({ customers: MANY });
    const { session } = renderCustomers();
    await openPageTwo();
    await row(151);
    act(() => {
      session.bumpScopeGeneration();
      session.update({ scopeSeq: 1 });
    });
    await waitForSafe(
      () => gets('/customers').at(-1)?.query['page'] === 1,
      'Phiên mới phải đọc từ trang 1',
    );
    await row(101);
    expectSafe(pageShown() === '1', 'Phiên mới phải ở trang 1');
  });

  it('10-3.6: mở mới thì áp lọc đã lưu ngay từ GET đầu tiên', async () => {
    const { gets } = mockCustomerApi({
      customers: MANY,
      preference: { filters_json: { active: false } },
    });
    renderCustomers();
    await row(201);
    expectSafe(
      gets('/customers').every(({ query }) => query['active'] === false),
      'Không được đọc danh sách trước khi áp lọc đã lưu',
    );
  });

  it('10-3.7: quay lại thì lọc vừa xem thắng lọc đã lưu', async () => {
    mockCustomerApi({ customers: MANY, preference: { filters_json: { active: false } } });
    const { router } = renderCustomers();
    await row(201);
    setActive('Tất cả trạng thái');
    await row(101);
    act(() => router().navigate('/khach-hang/101'));
    await waitForSafe(() => rowIds().length === 0, 'Phải rời danh sách');
    act(() => router().navigate(-1));
    await row(101);
    expectExactIdSet(rowIds(), range(101, 150), 'Khách hàng khi bỏ lọc');
  });

  it('10-3.11: cache còn danh sách không lọc thì không hiện nó, khóa nút Tạo, 0 GET trong lúc chờ lọc đã lưu', async () => {
    const preference = createDeferred<void>();
    let hold = false;
    const { gets } = mockCustomerApi({
      customers: MANY,
      preference: { filters_json: { active: false } },
      handler: ({ path }, serve) =>
        path === '/me/preferences' && hold ? preference.promise.then(serve) : NOT_HANDLED,
    });
    const { router } = renderCustomers();
    await row(201);
    setActive('Tất cả trạng thái');
    await row(101);
    act(() => router().navigate('/khach-hang/101'));
    await waitForSafe(() => rowIds().length === 0, 'Phải rời danh sách');
    hold = true;
    const before = gets('/customers').length;
    act(() => router().navigate('/khach-hang'));
    await waitForSafe(() => hasButton('Tạo khách hàng'), 'Phải về danh sách');
    expect(rowIds().length).toBe(0);
    expect(pageButton('Tạo khách hàng').disabled).toBe(true);
    fireEvent.click(pageButton('Tạo khách hàng'));
    expect([noDialog(), gets('/customers').length]).toEqual([true, before]);
    preference.resolve();
    await row(250);
    expect(pageButton('Tạo khách hàng').disabled).toBe(false);
    expectExactIdSet(rowIds(), range(201, 250), 'Khách hàng theo lọc đã lưu');
  });

  it('10-3.8: trang đang xem vượt tổng số thì lùi về trang cuối', async () => {
    const { customers } = mockCustomerApi({ customers: MANY.slice(0, 51) });
    const { queryClient } = renderCustomers();
    await openPageTwo();
    await row(151);
    customers.delete(151);
    await act(() => queryClient.refetchQueries({ queryKey: ['customers'] }));
    await row(101);
    expectExactIdSet(rowIds(), range(101, 150), 'Khách hàng ở trang cuối');
  });

  it('10-3.9: lưu tùy chọn chỉ ghi cột và lọc trạng thái, không ghi từ khóa', async () => {
    const { preferenceWrites } = mockCustomerApi();
    renderCustomers();
    await row(20);
    search('Khách');
    setActive('Đang hoạt động');
    await row(20);
    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const box = await screen.findByRole('dialog');
    fireEvent.click(await within(box).findByRole('checkbox', { name: 'Email' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(() => preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    const { columns_json: columns, filters_json: filters } = preferenceWrites()[0]!.body as {
      columns_json: string[];
      filters_json: Record<string, unknown>;
    };
    expectExactIdSet(
      columns,
      ['alias', 'register_address', 'level', 'active', 'updated_at'],
      'Cột đã lưu',
    );
    expectSafe(bodyIs(filters, { active: true }), 'Chỉ được lưu lọc trạng thái');
    await waitForSafe(() => !pageShows('khach.20@example.com'), 'Cột vừa bỏ phải ẩn');
  });

  it('10-3.12: đổi cột, lưu, gỡ màn rồi mở lại thì hiện đúng cột đã lưu ở CU-01', async () => {
    // Như máy chủ: mỗi mã màn một bản riêng, chưa lưu thì trả null.
    const saved = new Map<unknown, Record<string, unknown>>([
      ['AD-06', { screen_code: 'AD-06', columns_json: ['updated_at'], filters_json: {} }],
    ]);
    const { gets, preferenceWrites } = mockCustomerApi({
      handler: ({ method, path, query, body }) => {
        if (path !== '/me/preferences') return NOT_HANDLED;
        // Như API thật: chỉ GET là đọc, chỉ PUT là lưu.
        if (method === 'PUT') {
          saved.set(body['screen_code'], body);
          return body;
        }
        if (method !== 'GET') {
          return Promise.reject(new Error('Phương thức tùy chọn ngoài dự kiến'));
        }
        const code = query['screen_code'];
        return saved.get(code) ?? { screen_code: code, columns_json: null, filters_json: null };
      },
    });
    const headers = () =>
      screen.queryAllByRole('columnheader', { hidden: true }).map((cell) => cell.textContent ?? '');

    const first = renderCustomers();
    await row(20);
    await waitForSafe(() => headers().length === 8, 'Chưa lưu thì phải hiện đủ cột');
    fireEvent.click(screen.getByRole('button', { name: 'Cột hiển thị' }));
    const box = await screen.findByRole('dialog');
    for (const name of ['Email', 'Tên khác', 'Cập nhật lúc']) {
      fireEvent.click(await within(box).findByRole('checkbox', { name }));
    }
    fireEvent.click(within(box).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(() => preferenceWrites().length === 1 && noDialog(), 'Phải lưu xong');
    expectSafeEqual(
      preferenceWrites()[0]!.body,
      {
        screen_code: 'CU-01',
        columns_json: ['register_address', 'level', 'active'],
        filters_json: {},
      },
      'Phải lưu đúng cột đang chọn vào mã màn CU-01',
    );

    first.unmount();
    expectSafe(headers().length === 0, 'Màn phải được gỡ');
    const readsBefore = gets('/me/preferences').length;
    // Bộ nhớ truy vấn mới, nên cột chỉ có thể lấy từ máy chủ.
    renderCustomers();
    await row(20);
    expectSafeEqual(
      gets('/me/preferences')
        .slice(readsBefore)
        .map(({ query }) => query['screen_code']),
      ['CU-01'],
      'Mở lại phải đọc tùy chọn của CU-01',
    );
    expectSafeEqual(
      headers(),
      ['Tên khách hàng', 'Địa chỉ đăng ký', 'Mức khách hàng', 'Trạng thái', 'Thao tác'],
      'Mở lại phải hiện đúng các cột đã lưu',
    );
    expectSafe(!pageShows('khach.20@example.com'), 'Cột đã bỏ không được hiện dữ liệu');
    expectSafe(preferenceWrites().length === 1, 'Mở lại không được ghi tùy chọn');
  });

  it('10-3.10: cột hiện đúng chữ theo ngôn ngữ, ô trống và mức chưa xếp có nhãn riêng', async () => {
    mockCustomerApi({
      customers: [makeCustomer({ alias: null, level: null, active: false, email: null })],
    });
    renderCustomers();
    const shown = await row(20);
    for (const text of ['Khách Hai Mươi', 'Chưa xếp mức', 'Ngừng hoạt động', '20/12/2026 15:00']) {
      expectSafe(shown.textContent?.includes(text) === true, 'Dòng phải đủ thông tin');
    }
    await act(() => i18n.changeLanguage('en'));
    for (const text of ['Not ranked', 'Inactive']) {
      expectSafe(
        screen.getByTestId('customer-row-20').textContent?.includes(text) === true,
        'Nhãn phải theo ngôn ngữ',
      );
    }
  });

  it.each([
    [
      'ADMIN',
      ADMIN_PERMISSIONS,
      'Chưa có khách hàng nào. Bấm "Tạo khách hàng" để thêm khách hàng đầu tiên.',
      'No customers yet. Select "Create customer" to add the first one.',
    ],
    [
      'COORD',
      COORD_PERMISSIONS,
      'Chưa có khách hàng nào. Liên hệ người có quyền Quản lý khách hàng nếu cần thêm.',
      'No customers yet. Contact someone with the Manage customers permission to add one.',
    ],
  ] as const)(
    '10-3.14: chưa có khách hàng nào, vai %s thấy bước tiếp theo đúng quyền, theo vi và en',
    async (_role, permissions, vi, en) => {
      mockCustomerApi({ customers: [] });
      renderCustomers('/khach-hang', { session: customerSession([...permissions]) });
      await waitForSafe(() => pageShows(vi), 'Câu tiếng Việt phải nêu đúng bước tiếp theo');
      await act(() => i18n.changeLanguage('en'));
      expectSafe(pageShows(en), 'Câu tiếng Anh phải nêu đúng bước tiếp theo');
    },
  );

  it('10-4.1: tạo xong ở lại CU-01, báo đã lưu và mở được khách hàng vừa tạo', async () => {
    const { writes } = mockCustomerApi();
    const { router } = renderCustomers();
    await row(20);
    await clickReady('Tạo khách hàng');
    type('Tên khách hàng', '  Khách Mới  ');
    type('Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
    fireEvent.click(saveButton());
    await row(900);
    expectSafe(
      noDialog() && pageShows('Đã lưu "Khách Mới".') && router().pathname === '/khach-hang',
      'Tạo xong phải ở lại danh sách và báo đã lưu',
    );
    expect(writes().length).toBe(1);
    expectSafe(
      bodyIs(writes()[0]!.body, {
        name: 'Khách Mới',
        alias: null,
        register_address: 'Số 9 Đường Mẫu',
        email: null,
        level: null,
        active: true,
      }),
      'POST phải đủ sáu khóa, tên đã cắt khoảng trắng',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mở khách hàng' }));
    await waitForSafe(() => router().pathname === '/khach-hang/900', 'Phải mở khách hàng vừa tạo');
  });

  it('10-4.2: đóng thông báo đã lưu thì tên không còn trong thông báo', async () => {
    mockCustomerApi();
    renderCustomers();
    await row(20);
    await clickReady('Tạo khách hàng');
    type('Tên khách hàng', 'Khách Mới');
    type('Địa chỉ đăng ký', 'Số 9 Đường Mẫu');
    fireEvent.click(saveButton());
    await waitForSafe(() => pageShows('Đã lưu "Khách Mới".'), 'Phải báo đã lưu');
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expectSafe(!pageShows('Đã lưu'), 'Đóng rồi thì phải hết thông báo');
  });
});
