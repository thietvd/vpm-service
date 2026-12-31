import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  clickReady,
  dialog,
  hasButton,
  makeBranch,
  makeContact,
  noDialog,
  pageButton,
  saveButton,
  type,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  equipmentSession,
  NOT_HANDLED,
  pageShows,
  refetchInBackground,
  settle,
  setupEquipmentTests,
} from '../../../test/helpers/equipment';
import {
  DETAIL_KEY,
  DETAIL_PATH,
  DETAIL_PERMISSIONS as FULL,
  factOf,
  mockEquipmentDetailApi,
  openDetailPage as openPage,
  renderEquipmentDetail,
  shownPanels,
} from '../../../test/helpers/equipment-detail';
import {
  biosCanary,
  cacheHolds,
  makeEquipmentDetail,
  makeSensitiveDetail,
} from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe } from '../../../test/helpers/session';
import i18n from '../../i18n';
import { managementRoutes } from '../../routes/management';
import { canEnter } from '../../routes/route-access';
import { parseEquipmentId } from './EquipmentDetailPage';

const CHILD_PATHS = ['/equipment/101/modules', '/equipment/101/tickets', '/equipment/101/log'];
const EDIT = 'Sửa thiết bị';
const MANAGE_CONTACTS = 'Gắn liên hệ';
const VIEW_BIOS = 'Xem mật khẩu BIOS';
const SERVER_ERROR = 'Máy chủ gặp sự cố. Vui lòng thử lại sau.';

const PANELS = ['basic', 'install', 'contacts', 'modules', 'parts', 'tickets', 'log'];
const panelText = (name: string) => screen.getByTestId(`equipment-${name}`).textContent ?? '';

describe('EquipmentDetailPage: hiển thị', () => {
  setupEquipmentTests();

  it('13-1: đủ bảy khối đúng thứ tự, mục trống có câu riêng, số module 0 hiện 0', async () => {
    await openPage({
      details: [
        makeEquipmentDetail({
          equipment_status: null,
          sla_level_id: null,
          sla_level: null,
          module_count: 0,
          warranty_start: null,
          warranty_end: null,
        }),
      ],
    });

    expectSafe(shownPanels().join() === PANELS.join(), 'Bảy khối phải đúng thứ tự');
    expectSafe(
      document.querySelector('h1')?.textContent === 'SN-0101',
      'Tiêu đề trang phải là số S/N',
    );
    expectSafe(
      screen.getByTestId('equipment-status').textContent === 'Chưa khai trạng thái',
      'Cạnh tiêu đề phải có trạng thái máy',
    );
    expectSafe(factOf('equipment-basic', 'Số module') === '0', 'Số module 0 phải hiện 0');
    expectSafe(factOf('equipment-basic', 'Hãng sản xuất') === '—', 'Mục trống phải ra dấu gạch');
    expectSafe(
      factOf('equipment-basic', 'Mức SLA') === 'Chưa có mức SLA',
      'Chưa có mức SLA phải có câu riêng',
    );
    expectSafe(factOf('equipment-install', 'Bảo hành') === '—', 'Không có bảo hành thì một gạch');
    expectSafe(
      panelText('contacts').includes('Máy chưa có liên hệ nào.'),
      'Chưa có liên hệ phải có câu riêng',
    );
  });

  it('13-1: trạng thái ở tiêu đề theo danh mục, đổi được sang tiếng Anh', async () => {
    await openPage();
    const status = () => screen.getByTestId('equipment-status').textContent;
    expectSafe(status() === 'Đang sử dụng', 'Trạng thái phải theo nhãn của danh mục');

    await act(() => i18n.changeLanguage('en'));
    expectSafe(status() === 'In use', 'Trạng thái phải có nhãn tiếng Anh');
    expectSafe(
      hasButton('Edit machine') && hasButton('Manage contacts'),
      'Hai nút của trang phải có bản tiếng Anh',
    );
  });

  it.each(['abc', '0', '01', '-1', '1.5', '2147483648', '99999999999', 'moi'])(
    '13-2: id %s thì báo không tìm thấy, không gọi API',
    async (id) => {
      const { requests } = mockEquipmentDetailApi();
      renderEquipmentDetail({ path: `/thiet-bi/${id}`, session: equipmentSession(FULL) });
      await settle();

      expectSafe(pageShows('Không tìm thấy trang'), 'Id sai phải ra trang không tìm thấy');
      expectSafe(requests.length === 0, 'Id sai không được gọi API');
    },
  );

  it('13-2: id lớn nhất hợp lệ vẫn được nhận', () => {
    expectSafe(parseEquipmentId('2147483647') === 2147483647, 'Id lớn nhất phải hợp lệ');
    expectSafe(parseEquipmentId(undefined) === null, 'Thiếu id thì không hợp lệ');
  });

  it('13-3: chi tiết chưa xong thì chưa đọc ba nguồn con, xong thì mỗi nguồn đọc một lần', async () => {
    const detail = createDeferred<undefined>();
    const { requests, gets } = mockEquipmentDetailApi({
      handler: (request, serve) =>
        request.path === DETAIL_PATH ? detail.promise.then(serve) : NOT_HANDLED,
    });
    renderEquipmentDetail({ session: equipmentSession(FULL) });
    await settle();

    expectSafe(gets(DETAIL_PATH).length === 1, 'Phải đang đọc chi tiết');
    expectSafe(
      CHILD_PATHS.every((path) => gets(path).length === 0),
      'Chưa có chi tiết thì không được đọc nguồn con',
    );

    detail.resolve(undefined);
    await waitForSafe(() => shownPanels().length === 7, 'Có chi tiết phải dựng đủ bảy khối');
    await settle();
    expectSafe(
      CHILD_PATHS.every((path) => gets(path).length === 1),
      'Có chi tiết thì mỗi nguồn con đọc đúng một lần',
    );
    const known = [
      DETAIL_PATH,
      ...CHILD_PATHS,
      '/me/preferences',
      '/catalog/EQUIPMENT_STATUS',
      '/catalog/SERVICE_STATUS',
      '/catalog/EQUIPMENT_TYPE',
      '/catalog/EQUIPMENT_LINE',
      '/catalog/OS',
    ];
    expectSafe(
      requests.every(({ path }) => known.includes(path)),
      'Mở trang không được gọi API nào khác',
    );
  });

  it('13-4: thiếu equipment.view thì không đọc danh mục nào', async () => {
    const { requests } = mockEquipmentDetailApi();
    renderEquipmentDetail({ session: equipmentSession(['equipment.manage']) });
    await settle();
    expectSafe(
      requests.every(({ path }) => !path.startsWith('/catalog')),
      'Thiếu quyền xem thiết bị thì không được đọc danh mục',
    );
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])('13-4: có quyền %s, DTO có khóa giá %s', async (hasPermission, hasKeys) => {
    const make = hasKeys ? makeSensitiveDetail : makeEquipmentDetail;
    await openPage(
      { details: [make({ has_bios_password: true })] },
      {
        permissions: FULL.filter((item) => hasPermission || item !== 'equipment.view_sensitive'),
      },
    );

    const expected = hasPermission && hasKeys;
    expectSafe(
      (factOf('equipment-basic', 'Mật khẩu BIOS') === 'Đã đặt') === expected,
      'Dòng chỉ báo BIOS chỉ có khi có cả quyền lẫn khóa giá',
    );
    expectSafe(
      hasButton(VIEW_BIOS) === expected,
      'Nút xem mật khẩu BIOS chỉ có khi có cả quyền lẫn khóa giá',
    );
    expectSafe(pageShows('BIOS') === expected, 'Không được xem thì trang không nhắc tới BIOS');
  });

  it('13-4b: [Hồi quy] khối cơ bản và lắp đặt không có số hay chữ về giá', async () => {
    await openPage({
      details: [
        makeSensitiveDetail({
          list_price: 918273645,
          sales_price: 827364519,
          settlement_price: 736451928,
          cost_price: 645192837,
        }),
      ],
    });

    const text = panelText('basic') + panelText('install');
    expectSafe(text.includes('SN-0101'), 'Hai khối phải đã hiện dữ liệu');
    const digits = text.replace(/[.,\s]/g, '');
    expectSafe(
      ['918273645', '827364519', '736451928', '645192837'].every((item) => !digits.includes(item)),
      'Không được hiện số tiền',
    );
    expectSafe(!/giá/i.test(text), 'Không được có chữ về giá');
  });

  it('13-7: chi tiết lỗi nền thì giữ dữ liệu, thêm dải lỗi, thử lại chỉ đọc chi tiết', async () => {
    let isFailing = false;
    const { requests, queryClient } = await openPage({
      handler: ({ path }) => {
        if (path === DETAIL_PATH && isFailing) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    isFailing = true;
    act(() => refetchInBackground(queryClient, DETAIL_KEY));
    await waitForSafe(() => pageShows(SERVER_ERROR), 'Lỗi nền phải có dải báo');
    expectSafe(shownPanels().length === 7, 'Lỗi nền phải giữ các khối');
    expectSafe(
      pageButton(EDIT).disabled && pageButton(MANAGE_CONTACTS).disabled,
      'Chưa đọc lại được thì hai nút sửa phải khóa',
    );

    isFailing = false;
    const before = requests.length;
    fireEvent.click(pageButton('Thử lại'));
    await waitForSafe(() => !pageShows(SERVER_ERROR), 'Đọc lại được thì dải lỗi phải mất');
    await settle();
    expectSafe(
      requests
        .slice(before)
        .map((item) => `${item.method} ${item.path}`)
        .join() === `GET ${DETAIL_PATH}`,
      'Thử lại chỉ được đọc chi tiết',
    );
    expectSafe(!pageButton(EDIT).disabled, 'Đọc lại được thì nút sửa phải mở');
  });
});

describe('EquipmentDetailPage: liên hệ và quyền', () => {
  setupEquipmentTests();

  const headersOf = (name: string) =>
    Array.from(
      screen.getByTestId(`equipment-${name}`).querySelectorAll('th'),
      (item) => item.textContent,
    ).join('|');
  const contact = makeContact({ duty: null, office_phone: null });

  it('13-1: khối liên hệ hiện đủ cột, mục trống ra dấu gạch', async () => {
    await openPage({ details: [makeEquipmentDetail({ contacts: [contact] })] });

    expectSafe(
      headersOf('contacts') ===
        'Tên liên hệ|Chức danh|Công việc phụ trách|Di động|Điện thoại văn phòng|Email',
      'Khối liên hệ phải có đúng các cột',
    );
    expectSafe(
      Array.from(
        screen.getByTestId('equipment-contact-51').querySelectorAll('td'),
        (item) => item.textContent,
      ).join('|') === 'Liên Hệ Một|Chức danh mẫu|—|0900000511|—|lien.he.51@example.com',
      'Dòng liên hệ phải đúng dữ liệu',
    );
  });

  it('T376-113: khối liên hệ hiện công việc phụ trách và điện thoại văn phòng đúng cột, đúng người', async () => {
    await openPage({
      details: [
        makeEquipmentDetail({
          contacts: [
            makeContact({
              id: 71,
              name: 'Liên Hệ Bảy Mốt',
              title: 'Chức danh 71',
              duty: 'Phụ trách 71',
              mobile_phone: '0900000711',
              office_phone: '0900000712',
              home_phone: '0900000713',
              email: 'lien.he.71@example.com',
            }),
            makeContact({
              id: 72,
              name: 'Liên Hệ Bảy Hai',
              title: 'Chức danh 72',
              duty: 'Phụ trách 72',
              mobile_phone: '0900000721',
              office_phone: '0900000722',
              home_phone: '0900000723',
              email: 'lien.he.72@example.com',
            }),
          ],
        }),
      ],
    });

    const headers = headersOf('contacts').split('|');
    const rowOf = (id: number) =>
      Array.from(
        screen.getByTestId(`equipment-contact-${id}`).querySelectorAll('td'),
        (item, index) => `${headers[index]}=${item.textContent}`,
      ).join('|');
    expectSafe(
      rowOf(71) ===
        'Tên liên hệ=Liên Hệ Bảy Mốt|Chức danh=Chức danh 71|Công việc phụ trách=Phụ trách 71|Di động=0900000711|Điện thoại văn phòng=0900000712|Email=lien.he.71@example.com',
      'Dòng của người thứ nhất phải đúng từng cột',
    );
    expectSafe(
      rowOf(72) ===
        'Tên liên hệ=Liên Hệ Bảy Hai|Chức danh=Chức danh 72|Công việc phụ trách=Phụ trách 72|Di động=0900000721|Điện thoại văn phòng=0900000722|Email=lien.he.72@example.com',
      'Dòng của người thứ hai phải đúng từng cột',
    );
  });

  it('13-6: tùy chọn cột của hai bảng không lẫn nhau, lưu bảng này giữ bảng kia', async () => {
    const { requests } = await openPage({
      details: [makeEquipmentDetail({ contacts: [contact] })],
      log: [
        {
          id: 1,
          entity: 'equipment',
          entity_id: '101',
          field: 'note',
          old_value: null,
          new_value: null,
          user_id: null,
          at: '2026-12-20T08:00:00Z',
          source: 'WEB',
        },
      ],
      handler: ({ method, path }) =>
        method === 'GET' && path === '/me/preferences'
          ? {
              screen_code: 'EQ-02',
              columns_json: ['contacts.duty', 'log.at', 'log.field'],
              filters_json: null,
            }
          : NOT_HANDLED,
    });
    expectSafe(
      headersOf('contacts') === 'Tên liên hệ|Công việc phụ trách',
      'Khối liên hệ phải theo cột đã lưu của nó',
    );
    expectSafe(headersOf('log') === 'Thời điểm|Trường', 'Nhật ký phải theo cột đã lưu của nó');

    fireEvent.click(
      within(screen.getByTestId('equipment-log')).getByRole('button', { name: 'Cột hiển thị' }),
    );
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: 'Trường' }));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Lưu tùy chọn' }));
    await waitForSafe(noDialog, 'Lưu xong hộp tùy chọn phải đóng');
    const saved = requests.find((item) => item.method === 'PUT' && item.path === '/me/preferences');
    expectSafe(
      JSON.stringify(saved?.body['columns_json']) === '["contacts.duty","log.at"]',
      'Lưu cột của nhật ký phải giữ nguyên cột của liên hệ',
    );
  });

  it.each([
    ['có equipment.view', ['equipment.view'] as const, true],
    ['thiếu equipment.view', ['equipment.manage', 'customer.view'] as const, false],
  ] as const)('13-4: người %s vào /thiet-bi/101 đúng quyền', (_label, permissions, ok) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions: [...permissions] });
    expectSafe(
      canEnter('/thiet-bi/101', me, managementRoutes) === ok,
      'Màn chi tiết phải theo quyền xem thiết bị',
    );
  });

  it('13-4: chỉ có quyền xem thì không có nút ghi nào', async () => {
    await openPage(
      { details: [makeEquipmentDetail({ contacts: [contact] })] },
      { permissions: ['equipment.view'] },
    );
    expectSafe(pageShows('Liên Hệ Một'), 'Vẫn phải hiện liên hệ của máy');
    expectSafe(
      !hasButton(EDIT) && !hasButton(MANAGE_CONTACTS) && !hasButton(VIEW_BIOS),
      'Chỉ có quyền xem thì không có nút sửa, gắn liên hệ hay xem BIOS',
    );
  });

  it('13-4: thiếu quyền tham chiếu thì không đọc và không hiện dữ liệu đã có sẵn trong cache', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(
      ['customers', 'listBranches', 5, 20],
      [makeBranch({ id: 32, name: 'CANARY-CHI-NHANH' })],
    );
    queryClient.setQueryData(['customers', 'listContacts', 5, 20, { page: 1, page_size: 50 }], {
      items: [makeContact({ id: 52, name: 'CANARY-LIEN-HE' })],
      total: 1,
    });
    queryClient.setQueryData(
      ['sla', 'listSlaLevels', 5],
      [{ id: 6, name: 'CANARY-MUC-SLA', active: true, commitments: {} }],
    );
    const { requests } = await openPage(
      {},
      { permissions: ['equipment.view', 'equipment.manage'], queryClient },
    );
    expectSafe(!hasButton(MANAGE_CONTACTS), 'Thiếu quyền liên hệ thì không có nút gắn');

    await clickReady(EDIT);
    await settle();
    for (const label of ['Chi nhánh', 'Mức SLA']) {
      fireEvent.click(within(dialog()).getByRole('combobox', { name: label, hidden: true }));
    }
    await settle();
    expectSafe(!pageShows('CANARY-'), 'Dữ liệu thiếu quyền không được hiện');
    expectSafe(
      requests.every(({ path }) => !path.startsWith('/customers') && path !== '/sla/levels'),
      'Thiếu quyền thì không được đọc nguồn tham chiếu',
    );
  });
});

describe('EquipmentDetailPage: hộp và thông báo', () => {
  setupEquipmentTests();

  /** Trang có đúng các thông báo "Đã lưu" này, kèm vai trò (`alert` là vàng, `status` là xanh). */
  const noticesAre = (...expected: string[]) => {
    const texts = Array.from(
      document.querySelectorAll('[role="alert"], [role="status"]'),
      (item) => `${item.getAttribute('role')}: ${item.textContent}`,
    ).filter((item) => item.includes('Đã lưu'));
    return texts.length === expected.length && expected.every((item) => texts.includes(item));
  };

  async function addContactAndSave(): Promise<void> {
    await clickReady(MANAGE_CONTACTS);
    await waitForSafe(
      () => within(dialog()).queryByRole('button', { name: 'Thêm liên hệ Liên Hệ Một' }) !== null,
      'Hộp phải hiện liên hệ của khách',
    );
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Thêm liên hệ Liên Hệ Một' }));
    fireEvent.click(saveButton());
  }

  it('13-11: lưu liên hệ xong mà đọc lại lỗi thì đúng một thông báo vàng, tải lại chỉ gửi GET', async () => {
    let isFailing = false;
    const { requests, writes } = await openPage({
      handler: ({ method, path }) => {
        if (method === 'PUT' && path === '/equipment/101/contacts') isFailing = true;
        if (method === 'GET' && path === DETAIL_PATH && isFailing) {
          throw apiError(500, 'INTERNAL_ERROR');
        }
        return NOT_HANDLED;
      },
    });
    await addContactAndSave();

    const YELLOW = 'alert: Đã lưu "SN-0101", nhưng chưa tải lại được dữ liệu.Tải lại';
    await waitForSafe(noDialog, 'Lưu xong hộp phải đóng');
    await settle();
    expectSafe(noticesAre(YELLOW), 'Phải có đúng một thông báo vàng nêu số S/N');
    expectSafe(!pageShows(SERVER_ERROR), 'Đã có thông báo vàng thì không thêm dải lỗi');

    const before = requests.length;
    fireEvent.click(pageButton('Tải lại'));
    await settle();
    expectSafe(
      requests
        .slice(before)
        .map((item) => `${item.method} ${item.path}`)
        .join() === `GET ${DETAIL_PATH}`,
      'Tải lại chỉ được đọc chi tiết',
    );
    expectSafe(writes().length === 1, 'Tải lại không được ghi lại');

    isFailing = false;
    fireEvent.click(pageButton('Tải lại'));
    await waitForSafe(
      () => noticesAre('status: Đã lưu "SN-0101".'),
      'Đọc lại được thì chỉ còn thông báo đã lưu',
    );
    expectSafe(pageShows('Liên Hệ Một'), 'Khối liên hệ phải hiện liên hệ vừa gắn');
  });

  it('13-12: lưu liên hệ rồi lưu máy đổi S/N thì chỉ một thông báo, nêu S/N mới', async () => {
    await openPage();
    await addContactAndSave();
    await waitForSafe(() => noticesAre('status: Đã lưu "SN-0101".'), 'Phải báo đã lưu liên hệ');

    await clickReady(EDIT);
    type('Số S/N', 'SN-0202');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong hộp phải đóng');
    await waitForSafe(() => !pageButton(EDIT).disabled, 'Đọc lại xong thì nút sửa phải mở');
    expectSafe(
      noticesAre('status: Đã lưu "SN-0202".'),
      'Chỉ được có một thông báo, nêu số S/N mới',
    );
  });

  it('13-12: mở hộp liên hệ thì thông báo đã lưu máy mất', async () => {
    await openPage();
    await clickReady(EDIT);
    type('Ghi chú', 'Ghi chú mới');
    fireEvent.click(saveButton());
    await waitForSafe(() => noticesAre('status: Đã lưu "SN-0101".'), 'Phải báo đã lưu máy');

    await clickReady(MANAGE_CONTACTS);
    expectSafe(noticesAre(), 'Mở hộp kia thì thông báo cũ phải mất');
  });

  it.each(['nút Đóng', 'phím Escape'])(
    '13-B3: đóng hộp đang hiện mật khẩu bằng %s thì mật khẩu mất, tiêu điểm về nút mở',
    async (way) => {
      const canary = biosCanary();
      const { queryClient, router } = await openPage({
        details: [makeSensitiveDetail({ has_bios_password: true })],
        bios: canary,
      });
      pageButton(VIEW_BIOS).focus();
      fireEvent.click(pageButton(VIEW_BIOS));
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Hiện mật khẩu' }));
      await waitForSafe(
        () => screen.queryByTestId('bios-password')?.textContent === canary,
        'Hộp phải hiện mật khẩu',
      );

      if (way === 'nút Đóng') {
        fireEvent.click(within(dialog()).getAllByRole('button', { name: 'Đóng' }).at(-1)!);
      } else {
        fireEvent.keyDown(dialog(), { key: 'Escape' });
      }
      await settle();

      expectSafe(
        !document.documentElement.innerHTML.includes(canary.trim()),
        'DOM không được còn mật khẩu',
      );
      expectSafe(noDialog(), 'Hộp phải đóng');
      expectSafe(
        document.activeElement === pageButton(VIEW_BIOS),
        'Đóng hộp thì tiêu điểm phải về nút mở',
      );
      expectSafe(!cacheHolds(queryClient, canary.trim()), 'Cache không được giữ mật khẩu');
      const { pathname, search, hash, state } = router();
      expectSafe(
        !JSON.stringify([
          pathname,
          search,
          hash,
          state,
          window.history.state,
          window.location.href,
        ]).includes(canary.trim()),
        'Địa chỉ và lịch sử không được giữ mật khẩu',
      );
    },
  );
});
