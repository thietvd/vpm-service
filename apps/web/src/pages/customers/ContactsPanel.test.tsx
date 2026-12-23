import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  ADMIN_PERMISSIONS,
  apiError,
  clickReady,
  COORD_PERMISSIONS,
  customerSession,
  hasButton,
  makeContact,
  mockCustomerApi,
  noDialog,
  NOT_HANDLED,
  pageButton,
  pageShows,
  queryIs,
  refetchInBackground,
  renderCustomers,
  saveButton,
  settle,
  setupCustomerTests,
  type,
  type MockOptions,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';

const PATH = '/customers/20/contacts';
const panel = () => within(screen.getByTestId('customer-contacts'));
const search = (text: string) => {
  fireEvent.change(panel().getByRole('textbox', { name: 'Tìm liên hệ' }), {
    target: { value: text },
  });
  fireEvent.click(panel().getByRole('button', { name: 'Tìm' }));
};
const contactRow = (id: number) => screen.findByTestId(`contact-row-${id}`);
/** 51 liên hệ: trang 2 có đúng một dòng. */
const MANY = Array.from({ length: 51 }, (_, index) =>
  makeContact({ id: 501 + index, name: `Mẫu ${501 + index}` }),
);

async function renderPanel(options?: MockOptions, session = customerSession()) {
  const api = mockCustomerApi(options);
  const view = renderCustomers('/khach-hang/20', { session });
  await screen.findByTestId('customer-contacts');
  return { ...api, ...view };
}

describe('ContactsPanel', () => {
  setupCustomerTests();
  afterEach(() => onlineManager.setOnline(true));

  it('10-6.10: bảng hiện đủ thông tin, giới tính theo danh mục, ô trống có gạch', async () => {
    await renderPanel();
    const row = await contactRow(51);
    await waitForSafe(() => row.textContent?.includes('Nam') === true, 'Phải hiện nhãn giới tính');
    expectSafe(
      [
        'Liên Hệ Một',
        'Chức danh mẫu',
        'Việc mẫu',
        '0900000511',
        '0900000512',
        'lien.he.51@example.com',
        '—',
        '20/12/2026 15:00',
      ].every((text) => row.textContent?.includes(text)),
      'Dòng phải đủ thông tin',
    );
    expectSafe(pageShows('Tổng 1 liên hệ'), 'Phải hiện tổng số');
  });

  it('10-6.11: tìm gửi q đã cắt khoảng trắng, từ trang 2 về trang 1', async () => {
    const { gets } = await renderPanel({ contacts: MANY });
    fireEvent.click(await panel().findByRole('button', { name: 'Trang 2' }));
    await contactRow(551);
    expectSafe(
      queryIs(gets(PATH).at(-1)?.query, { page: 2, page_size: 50 }),
      'Phải đọc đúng trang 2',
    );
    search('  Mẫu 501  ');
    await contactRow(501);
    const searches = gets(PATH).filter(({ query }) => query['q'] !== undefined);
    expectSafe(
      searches.length === 1 &&
        queryIs(searches[0]!.query, { page: 1, page_size: 50, q: 'Mẫu 501' }),
      'Phải tìm đúng một lần, từ trang 1, với từ khóa đã cắt khoảng trắng',
    );
    expectSafe(pageShows('Tổng 1 liên hệ'), 'Tổng phải theo từ khóa');
  });

  it('10-6.12: từ khóa không vào URL trang, lịch sử, tùy chọn đã lưu hay storage', async () => {
    const { router, requests } = await renderPanel();
    await contactRow(51);
    search('0900000511');
    await waitForSafe(
      () => requests.some((item) => item.path === PATH && item.query['q'] === '0900000511'),
      'Phải tìm theo số điện thoại',
    );
    const { pathname, search: params, hash, state } = router();
    expectSafe(
      pathname === '/khach-hang/20' && params === '' && hash === '' && state === null,
      'URL và lịch sử chỉ được có đường dẫn của màn',
    );
    expectSafe(
      !JSON.stringify({ ...localStorage, ...sessionStorage }).includes('0900000511') &&
        requests.every(
          (item) => item.path === PATH || !JSON.stringify(item).includes('0900000511'),
        ),
      'Từ khóa chỉ được nằm trong GET liên hệ',
    );
  });

  it('10-6.13: không có kết quả thì báo theo từ khóa, xóa bộ lọc thì đọc lại từ đầu', async () => {
    await renderPanel();
    await contactRow(51);
    search('Không Có');
    await waitForSafe(
      () => pageShows('Không có liên hệ nào khớp với từ khóa.'),
      'Phải báo theo từ khóa',
    );
    fireEvent.click(panel().getByRole('button', { name: 'Xóa bộ lọc' }));
    await contactRow(51);
    expectSafe(
      panel().getByRole<HTMLInputElement>('textbox', { name: 'Tìm liên hệ' }).value === '',
      'Ô tìm phải trống lại',
    );
  });

  it.each([
    [
      'có contact.manage',
      ADMIN_PERMISSIONS,
      'Khách hàng này chưa có liên hệ nào. Bấm "Thêm liên hệ" để thêm liên hệ đầu tiên.',
      'This customer has no contacts yet. Select "Add contact" to add the first one.',
    ],
    [
      'thiếu contact.manage',
      ['customer.view', 'customer.manage'] as const,
      'Khách hàng này chưa có liên hệ nào. Liên hệ người có quyền Quản lý liên hệ khách hàng nếu cần thêm.',
      'This customer has no contacts yet. Contact someone with the Manage customer contacts permission to add one.',
    ],
  ] as const)(
    '10-6.14: chưa có liên hệ nào, người %s thấy bước tiếp theo đúng quyền, theo vi và en',
    async (_label, permissions, vi, en) => {
      await renderPanel({ contacts: [] }, customerSession([...permissions]));
      await waitForSafe(() => pageShows(vi), 'Câu tiếng Việt phải nêu đúng bước tiếp theo');
      await act(() => i18n.changeLanguage('en'));
      expectSafe(pageShows(en), 'Câu tiếng Anh phải nêu đúng bước tiếp theo');
    },
  );

  it.each([
    ['ADMIN', ADMIN_PERMISSIONS, true],
    ['COORD', COORD_PERMISSIONS, true],
    ['chỉ có customer.manage', ['customer.view', 'customer.manage'] as const, false],
  ] as const)(
    '10-1.6: %s, nút ghi liên hệ chỉ theo contact.manage',
    async (_label, permissions, canWrite) => {
      await renderPanel({}, customerSession([...permissions]));
      await contactRow(51);
      expect([hasButton('Thêm liên hệ'), hasButton('Sửa liên hệ Liên Hệ Một')]).toEqual([
        canWrite,
        canWrite,
      ]);
    },
  );

  it('10-6.15: COORD sửa được liên hệ', async () => {
    const { writes } = await renderPanel({}, customerSession(COORD_PERMISSIONS));
    await clickReady('Sửa liên hệ Liên Hệ Một');
    type('Di động', '0900000519');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'COORD phải lưu được');
    await waitForSafe(() => pageShows('Đã lưu "Liên Hệ Một".'), 'Phải báo đã lưu');
    expectSafe(
      writes().length === 1 && writes()[0]!.body['mobile_phone'] === '0900000519',
      'Phải gửi đúng một PUT với số mới',
    );
  });

  it('10-15.3: lưu cột liên hệ giữ nguyên cột chi nhánh đã lưu, bộ lọc rỗng', async () => {
    const { preferenceWrites } = await renderPanel({
      preference: { columns_json: ['branches.type', 'contacts.title', 'contacts.email'] },
    });
    await contactRow(51);
    fireEvent.click(panel().getByRole('button', { name: 'Cột hiển thị' }));
    const box = await screen.findByRole('dialog');
    fireEvent.click(await within(box).findByRole('checkbox', { name: 'Chức danh' }));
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
    expectExactIdSet(columns, ['branches.type', 'contacts.email'], 'Cột đã lưu');
    await waitForSafe(
      () =>
        screen.getByTestId('contact-row-51').textContent?.includes('Chức danh mẫu') === false &&
        screen.getByTestId('branch-row-31').textContent?.includes('Tại chỗ') === true,
      'Chỉ cột vừa bỏ được ẩn',
    );
  });

  it('10-15.4: đặt lại bảng liên hệ không đổi cột chi nhánh', async () => {
    const { preferenceWrites } = await renderPanel({
      preference: { columns_json: ['branches.address', 'contacts.title'] },
    });
    await contactRow(51);
    fireEvent.click(panel().getByRole('button', { name: 'Cột hiển thị' }));
    const box = await screen.findByRole('dialog');
    fireEvent.click(await within(box).findByRole('button', { name: 'Đặt lại mặc định' }));
    await waitForSafe(() => preferenceWrites().length === 1, 'Phải gửi PUT tùy chọn');
    expectExactIdSet(
      preferenceWrites()[0]!.body['columns_json'] as string[],
      ['branches.address'],
      'Cột đã lưu',
    );
  });

  it.each([
    ['dữ liệu', null],
    ['lỗi', apiError(500, 'INTERNAL_ERROR')],
  ] as const)(
    '10-11.S2c [Hồi quy]: GET liên hệ của A về muộn (%s) thì màn B chỉ hiện liên hệ của B',
    async (_label, error) => {
      const contactsA = createDeferred<void>();
      const { router } = await renderPanel({
        handler: ({ method, path }, serve) =>
          method === 'GET' && path === PATH ? contactsA.promise.then(serve) : NOT_HANDLED,
      });
      act(() => router().navigate('/khach-hang/21'));
      await contactRow(61);
      await act(async () => {
        if (error === null) contactsA.resolve();
        else contactsA.reject(error);
        await Promise.resolve();
      });
      await settle();
      expectSafe(
        screen.queryByTestId('contact-row-51') === null &&
          !hasButton('Thử lại') &&
          screen.queryByTestId('contact-row-61') !== null,
        'Kết quả của A không được hiện ở B',
      );
    },
  );

  it('10-11.S2d: đổi từ khóa khi GET cũ chưa về thì chỉ hiện kết quả của từ khóa mới', async () => {
    const slow = createDeferred<void>();
    await renderPanel({
      contacts: MANY,
      handler: ({ path, query }, serve) =>
        path === PATH && query['q'] === 'Mẫu 501' ? slow.promise.then(serve) : NOT_HANDLED,
    });
    await contactRow(501);
    search('Mẫu 501');
    await waitForSafe(
      () => screen.queryByTestId('contact-row-502') === null,
      'Đang chờ thì không giữ dòng của lần tìm trước',
    );
    search('Mẫu 502');
    await waitForSafe(
      () => screen.queryByTestId('contact-row-502') !== null,
      'Phải hiện kết quả của từ khóa mới',
    );
    await act(async () => {
      slow.resolve();
      await Promise.resolve();
    });
    await settle();
    expectSafe(
      screen.queryByTestId('contact-row-501') === null &&
        screen.queryByTestId('contact-row-502') !== null,
      'Kết quả của từ khóa cũ không được hiện',
    );
  });

  it.each([
    ['dữ liệu', null],
    ['lỗi', apiError(500, 'INTERNAL_ERROR')],
  ] as const)(
    '10-11.S2g: sang trang 2 khi GET nền của trang 1 chưa về, phản hồi cũ (%s) không đổi trang 2',
    async (_label, error) => {
      const pageOne = createDeferred<void>();
      let hold = false;
      const { queryClient, gets } = await renderPanel({
        contacts: MANY,
        handler: ({ path, query }, serve) =>
          hold && path === PATH && query['page'] === 1 ? pageOne.promise.then(serve) : NOT_HANDLED,
      });
      const shownIds = () =>
        screen
          .queryAllByTestId(/^contact-row-/)
          .map((item) => Number(item.dataset['testid']?.replace('contact-row-', '')));
      await contactRow(501);
      hold = true;
      const before = gets(PATH).length;
      act(() =>
        refetchInBackground(queryClient, [
          'customers',
          'listContacts',
          5,
          20,
          { page: 1, page_size: 50 },
        ]),
      );
      await waitForSafe(
        () => gets(PATH).length === before + 1,
        'GET nền của trang 1 phải đang chờ',
      );
      fireEvent.click(pageButton('Trang 2'));
      await settle();
      expectExactIdSet(shownIds(), [551], 'Trang 2 khi GET cũ còn chờ');
      await act(async () => {
        if (error === null) pageOne.resolve();
        else pageOne.reject(error);
        await Promise.resolve();
      });
      await settle();
      expectExactIdSet(shownIds(), [551], 'Trang 2 sau khi GET cũ về');
      expectSafe(
        !hasButton('Thử lại') && !pageShows('Máy chủ gặp sự cố'),
        'Lỗi của trang 1 không được hiện ở trang 2',
      );
    },
  );

  it('10-11.S2e: đang mở hộp thì tìm và đổi trang không có tác dụng', async () => {
    const { gets } = await renderPanel({ contacts: MANY });
    await contactRow(501);
    await clickReady('Thêm liên hệ');
    const before = gets(PATH).length;
    fireEvent.change(panel().getByRole('textbox', { name: 'Tìm liên hệ', hidden: true }), {
      target: { value: 'Mẫu 502' },
    });
    fireEvent.click(panel().getByRole('button', { name: 'Tìm', hidden: true }));
    await settle();
    expect([gets(PATH).length, noDialog()]).toEqual([before, false]);
    fireEvent.click(pageButton('Trang 2'));
    await settle();
    expect([gets(PATH).length, noDialog()]).toEqual([before, false]);
  });

  /** Đang mở hộp ở trang 2 thì người khác làm danh sách còn một trang. */
  async function shrinkWhileOpen(button: string) {
    const view = await renderPanel({ contacts: MANY });
    fireEvent.click(await panel().findByRole('button', { name: 'Trang 2' }));
    await contactRow(551);
    await clickReady(button);
    view.contacts.delete(551);
    act(() =>
      refetchInBackground(view.queryClient, [
        'customers',
        'listContacts',
        5,
        20,
        { page: 2, page_size: 50 },
      ]),
    );
    await waitForSafe(
      () => screen.queryByTestId('contact-row-551') === null,
      'Trang 2 phải hết dòng',
    );
    const pageOneGets = () => view.gets(PATH).filter(({ query }) => query['page'] === 1).length;
    return { ...view, pageOneGets };
  }

  it('10-11.S1i: tổng số trang giảm khi hộp đang mở thì chưa lùi trang, đóng hộp mới lùi', async () => {
    const { pageOneGets } = await shrinkWhileOpen('Thêm liên hệ');
    await settle();
    expect(pageOneGets()).toBe(1);
    expectSafe(
      !pageShows('Khách hàng này chưa có liên hệ nào.'),
      'Còn liên hệ thì không được báo là chưa có',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    await contactRow(501);
    expect(pageOneGets()).toBe(2);
  });

  it('10-11.S1j: ghi xong mà GET bị tạm dừng vì mất mạng thì chưa lùi trang theo tổng cũ', async () => {
    const { pageOneGets } = await shrinkWhileOpen('Thêm liên hệ');
    await waitForSafe(
      () => !screen.getByRole<HTMLInputElement>('combobox', { name: 'Giới tính' }).disabled,
      'Danh mục giới tính phải tải xong',
    );
    type('Tên liên hệ', 'Tên Mới');
    type('Di động', '0900000515');
    fireEvent.click(screen.getByRole('combobox', { name: 'Giới tính' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Nam', hidden: true }));
    onlineManager.setOnline(false);
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Phải lưu được');
    await settle();
    expect(pageOneGets()).toBe(1);
    act(() => onlineManager.setOnline(true));
    await waitForSafe(
      () => screen.queryByTestId('contact-row-902') !== null,
      'Có mạng lại thì phải còn ở trang 2 và hiện liên hệ vừa thêm',
    );
    expect(pageOneGets()).toBe(1);
  });
});
