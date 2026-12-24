import type { Permission } from '@vpm/shared';
import { act, fireEvent, within } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  advanceClock,
  dialog,
  hasButton,
  makeCustomer,
  noDialog,
  pageButton,
  saveButton,
  type,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  cell,
  choose,
  control,
  currentPage,
  equipmentSession,
  FIRST_PAGE,
  LIST_KEY,
  lookUp,
  makeEquipment,
  makeLookupItem,
  ME_ID,
  NOT_HANDLED,
  openPage,
  pageShows,
  pick,
  queryIs,
  refetchInBackground,
  rowIds,
  settle,
  setupEquipmentTests,
  waitForLookup,
  waitForRows,
  type Captured,
  type CustomerHandler,
} from '../../../test/helpers/equipment';
import {
  mockEquipmentDetailApi,
  renderEquipmentDetail,
  type DetailMockOptions,
} from '../../../test/helpers/equipment-detail';
import { makeEquipmentDetail } from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';

const MANAGER: Permission[] = ['equipment.view', 'equipment.manage', 'customer.view', 'sla.manage'];
const CREATE = 'Tạo thiết bị';
const RELOAD_FAILED = 'Đã lưu, nhưng chưa tải lại được dữ liệu.';
const PAGE_THREE = { page: 3, page_size: 50 };

const isListGet = ({ method, path }: Captured) => method === 'GET' && path === '/equipment';
const heading = () => document.querySelector('h1')?.textContent ?? null;
/** Bấm nút nếu có. Thiếu nút thì khẳng định của từng ca báo, không dừng ở bước tìm nút. */
const press = (name: string) => buttons(name).forEach((button) => fireEvent.click(button));

function openList(
  options: DetailMockOptions = {},
  {
    permissions = MANAGER,
    queryClient = createTestQueryClient(),
  }: { permissions?: Permission[]; queryClient?: ReturnType<typeof createTestQueryClient> } = {},
) {
  const api = mockEquipmentDetailApi(options);
  const view = renderEquipmentDetail({
    path: '/thiet-bi',
    session: equipmentSession(permissions),
    queryClient,
  });
  return { ...api, ...view };
}

/** Nhiều trang nhưng mỗi trang một máy (101, 151, 201), để khỏi phải dựng 50 dòng. */
function shortPages(initialTotal: number) {
  const server = { total: initialTotal, gate: null as Promise<void> | null };
  const handler: CustomerHandler = (request) => {
    if (!isListGet(request)) return NOT_HANDLED;
    const answer = () => {
      advanceClock();
      const before = (Number(request.query['page']) - 1) * 50;
      const id = 101 + before;
      return {
        items: before < server.total ? [makeEquipment({ id, serial_no: `SN-${id}` })] : [],
        total: server.total,
      };
    };
    return server.gate === null ? answer() : server.gate.then(answer);
  };
  return { server, handler };
}

describe('EQ-01: mở chi tiết', () => {
  setupEquipmentTests();

  const MACHINES = [
    makeEquipmentDetail(),
    makeEquipmentDetail({ id: 102, serial_no: 'SN-0102' }),
    makeEquipmentDetail({ id: 103, serial_no: 'SN-0103' }),
  ];

  it('13-9: nút ở dòng nào thì mở đúng máy của dòng đó', async () => {
    const { router } = openList({ details: MACHINES });
    await waitForRows([101, 102, 103]);
    press('Mở chi tiết máy SN-0102');
    await settle();
    expectSafe(router().pathname === '/thiet-bi/102', 'Nút của dòng phải mở đúng máy');
    await waitForSafe(() => heading() === 'SN-0102', 'Màn chi tiết phải hiện máy vừa mở');
  });

  it('13-9: nút của tra nhanh mở đúng máy tìm được', async () => {
    const { router } = openList({
      details: MACHINES,
      // Danh sách không có máy đang tra, nên nút chỉ có thể là của khối tra nhanh.
      equipment: [makeEquipment()],
      handler: ({ path }) =>
        path === '/equipment/lookup'
          ? {
              result: 'TIM_THAY',
              items: [makeLookupItem({ equipment_id: 103, serial_no: 'SN-0103' })],
            }
          : NOT_HANDLED,
    });
    await waitForRows([101]);
    lookUp('SN-0103');
    await waitForLookup('TIM_THAY');
    press('Mở chi tiết máy SN-0103');
    await settle();
    expectSafe(router().pathname === '/thiet-bi/103', 'Nút của tra nhanh phải mở đúng máy');
  });

  it('13-9: Back từ chi tiết về đúng trang và lọc đang xem', async () => {
    const { handler } = shortPages(60);
    const { router, gets } = openList({
      details: [makeEquipmentDetail({ id: 151, serial_no: 'SN-151' })],
      handler,
    });
    await waitForRows([101]);
    await pick('Dòng máy', 'Dòng VTM');
    await openPage(2);
    await waitForRows([151]);
    press('Mở chi tiết máy SN-151');
    await waitForSafe(() => heading() === 'SN-151', 'Từ trang 2 phải mở được máy');

    const before = gets('/equipment').length;
    act(() => router().navigate(-1));
    await waitForSafe(() => gets('/equipment').length > before, 'Quay lại phải đọc danh sách');
    expectSafe(
      queryIs(gets('/equipment')[before]?.query, {
        page: 2,
        page_size: 50,
        equipment_line: 'VTM',
      }),
      'GET đầu tiên phải còn trang 2 và lọc',
    );
    await waitForRows([151]);
    expectSafe(
      currentPage() === '2' && control('Dòng máy').value === 'Dòng VTM',
      'Màn phải hiện đúng trang và lọc',
    );
  });

  it('13-9: cột thao tác và nút tạo có đủ tiếng Việt và tiếng Anh', async () => {
    openList();
    await waitForRows([101]);
    expectSafe(cell(101, 'Thao tác') === 'Mở chi tiết', 'Cột thao tác phải có nút tiếng Việt');
    expectSafe(buttons(CREATE).length === 1, 'Nút tạo phải có chữ tiếng Việt');
    await act(() => i18n.changeLanguage('en'));
    expectSafe(cell(101, 'Actions') === 'Open details', 'Cột thao tác phải có nút tiếng Anh');
    expectSafe(
      buttons('Open details of machine SN-0101').length === 1,
      'Nhãn trợ năng phải có bản tiếng Anh',
    );
    expectSafe(buttons('Create machine').length === 1, 'Nút tạo phải có chữ tiếng Anh');
  });
});

describe('EQ-01: tạo thiết bị', () => {
  setupEquipmentTests();

  async function pickInDialog(label: string, option: string): Promise<void> {
    await waitForSafe(
      () =>
        within(dialog()).queryByRole<HTMLInputElement>('combobox', { name: label })?.disabled ===
        false,
      'Ô chọn trong hộp phải mở',
    );
    choose(dialog(), label, option);
  }

  /** Tạo máy bằng thao tác trên màn. Không mở được hộp thì thôi, khẳng định của từng ca sẽ báo. */
  async function createMachine(): Promise<void> {
    await waitForRows([101]);
    press(CREATE);
    if (noDialog()) return;
    type('Số S/N', 'SN-0900');
    await pickInDialog('Loại máy', 'Máy I60XL');
    await pickInDialog('Khách hàng', 'Khách Hai Mươi');
    await pickInDialog('Trạm', 'Trạm Cha');
    fireEvent.click(saveButton());
    await waitForSafe(noDialog, 'Lưu xong hộp phải đóng');
    await settle();
  }

  it('13-10: tạo xong thì sang chi tiết của máy vừa tạo, chỉ gửi một lệnh tạo', async () => {
    const { router, writes } = openList();
    await createMachine();
    expectSafe(router().pathname === '/thiet-bi/900', 'Phải sang chi tiết theo id máy chủ trả về');
    await waitForSafe(() => heading() === 'SN-0900', 'Màn chi tiết phải hiện máy vừa tạo');
    expectSafe(
      writes()
        .map(({ method, path }) => `${method} ${path}`)
        .join() === 'POST /equipment',
      'Chỉ được gửi một lệnh tạo',
    );
  });

  it('13-10: tạo xong rồi Back thì danh sách đọc lại, có máy mới, nút tạo mở', async () => {
    const { router } = openList();
    await createMachine();
    expectSafe(router().pathname === '/thiet-bi/900', 'Phải rời danh sách rồi mới Back');
    act(() => router().navigate(-1));
    await settle();
    expectSafe(rowIds().join() === '101,900', 'Danh sách phải có máy vừa tạo');
    expectSafe(buttons(CREATE)[0]?.disabled === false, 'Đọc lại xong thì nút tạo phải mở');
    expectSafe(!pageShows(RELOAD_FAILED), 'Đọc lại được thì không báo gì');
  });

  it('13-10: tạo xong mà danh sách không đọc lại được thì báo đã lưu, tải lại chỉ gửi GET', async () => {
    let isFailing = false;
    const { router, requests, writes } = openList({
      handler: (request) => {
        if (request.method === 'POST') isFailing = true;
        if (isListGet(request) && isFailing) throw apiError(500, 'INTERNAL_ERROR');
        return NOT_HANDLED;
      },
    });
    await createMachine();
    expectSafe(router().pathname === '/thiet-bi/900', 'Tạo xong phải rời danh sách');
    act(() => router().navigate(-1));
    await settle();
    expectSafe(pageShows(RELOAD_FAILED), 'Phải báo đã lưu nhưng chưa tải lại được');
    expectSafe(pageButton(CREATE).disabled, 'Chưa đọc lại được thì nút tạo phải khóa');

    isFailing = false;
    const before = requests.length;
    fireEvent.click(pageButton('Tải lại'));
    await waitForSafe(() => !pageButton(CREATE).disabled, 'Đọc lại được thì nút tạo phải mở');
    await settle();
    expectSafe(
      requests
        .slice(before)
        .map(({ method, path }) => `${method} ${path}`)
        .join() === 'GET /equipment',
      'Tải lại chỉ được đọc danh sách',
    );
    expectSafe(writes().length === 1, 'Tải lại không được tạo lại');
    expectSafe(!pageShows(RELOAD_FAILED), 'Đọc lại được thì thông báo phải mất');
  });

  it('13-10: thiếu customer.view thì không có nút tạo, khách có sẵn trong cache không hiện', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(['customers', 'listCustomers', ME_ID, FIRST_PAGE], {
      items: [makeCustomer({ id: 22, name: 'CANARY-KHACH' })],
      total: 1,
    });
    const { requests } = openList(
      {},
      { permissions: MANAGER.filter((item) => item !== 'customer.view'), queryClient },
    );
    await waitForRows([101]);
    press(CREATE);
    fireEvent.click(control('Khách hàng'));
    await settle();
    expectSafe(!pageShows('CANARY-'), 'Khách trong cache không được hiện');
    expectSafe(
      requests.every(({ path }) => !path.startsWith('/customers')),
      'Thiếu quyền thì không được đọc khách',
    );
    expectSafe(!hasButton(CREATE), 'Thiếu customer.view thì không có nút tạo');
  });

  it('13-10: thiếu equipment.manage thì không có nút tạo, danh mục OS có sẵn trong cache không hiện', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(
      ['org', 'listCatalog', ME_ID, 'OS', { include_inactive: true }],
      [{ id: 9, group: 'OS', code: 'CANARY-OS', label_vi: 'CANARY-OS', active: true }],
    );
    const { gets } = openList(
      {},
      { permissions: MANAGER.filter((item) => item !== 'equipment.manage'), queryClient },
    );
    await waitForRows([101]);
    await settle();
    expectSafe(!hasButton(CREATE), 'Thiếu equipment.manage thì không có nút tạo');
    expectSafe(gets('/catalog/OS').length === 0, 'Không tạo được thì không được đọc danh mục OS');
    expectSafe(!pageShows('CANARY-'), 'Danh mục OS trong cache không được hiện');
  });

  it('13-10b: mở màn chưa đọc danh mục OS, mở hộp tạo thì đọc đúng một lần', async () => {
    const { gets } = openList();
    await waitForRows([101]);
    await settle();
    expectSafe(gets('/catalog/OS').length === 0, 'Chưa mở hộp thì không được đọc danh mục OS');
    press(CREATE);
    await settle();
    expectSafe(gets('/catalog/OS').length === 1, 'Mở hộp phải đọc danh mục OS đúng một lần');
    await waitForSafe(
      () =>
        within(dialog()).getByRole<HTMLInputElement>('combobox', { name: 'Hệ điều hành' })
          .disabled === false,
      'Ô hệ điều hành phải dùng được',
    );
  });

  it('13-10c: chưa biết lọc thì nút tạo khóa dù cache có danh sách không lọc, có danh sách thì mở', async () => {
    const held = createDeferred<void>();
    const queryClient = createTestQueryClient();
    queryClient.setQueryData([...LIST_KEY, FIRST_PAGE], { items: [makeEquipment()], total: 1 });
    const { gets } = openList(
      {
        handler: ({ method, path }) =>
          method === 'GET' && path === '/me/preferences'
            ? held.promise.then(() => ({
                screen_code: 'EQ-01',
                columns_json: null,
                filters_json: { equipment_status: 'IN_USE' },
              }))
            : NOT_HANDLED,
      },
      { queryClient },
    );
    await waitForSafe(() => !control('Loại máy').disabled, 'Danh mục phải tải xong');
    await settle();
    expectSafe(buttons(CREATE)[0]?.disabled === true, 'Chưa biết lọc thì nút tạo phải khóa');

    held.resolve();
    await waitForRows([101]);
    expectSafe(
      gets('/equipment').every(({ query }) => query['equipment_status'] === 'IN_USE'),
      'Danh sách phải đọc theo lọc đã lưu',
    );
    await waitForSafe(() => buttons(CREATE)[0]?.disabled === false, 'Có danh sách thì nút phải mở');
    press(CREATE);
    expectSafe(!noDialog(), 'Bấm nút tạo phải mở hộp');
  });

  describe('đang tạo ở trang 3 thì danh sách chỉ còn hai trang', () => {
    /** Mở thẳng trang 3 bằng bản nhớ của màn, gõ nháp, rồi tải nền về tổng còn 100 máy. */
    async function shrinkWhileCreating() {
      const { server, handler } = shortPages(101);
      const queryClient = createTestQueryClient();
      queryClient.setQueryData(['preferences', 'view', ME_ID, 0, 'EQ-01', 'default'], PAGE_THREE);
      const api = openList({ handler }, { queryClient });
      await waitForRows([201]);
      press(CREATE);
      if (!noDialog()) type('Số S/N', 'SN-NHAP');
      server.total = 100;
      act(() => refetchInBackground(queryClient, [...LIST_KEY, PAGE_THREE]));
      await waitForSafe(() => !rowIds().includes(201), 'Trang 3 phải hết dòng');
      await settle();
      const pageTwoGets = () =>
        api.gets('/equipment').filter(({ query }) => query['page'] === 2).length;
      return { ...api, server, pageTwoGets };
    }
    const draftIsKept = () =>
      !noDialog() &&
      within(dialog()).getByRole<HTMLInputElement>('textbox', { name: 'Số S/N' }).value ===
        'SN-NHAP';
    const cancel = () =>
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Hủy', hidden: true }));

    it('13-10d: hộp còn mở thì chưa lùi trang và giữ nháp, đóng hộp thì về trang 2', async () => {
      const { pageTwoGets } = await shrinkWhileCreating();
      expectSafe(pageTwoGets() === 0, 'Hộp còn mở thì chưa được lùi trang');
      expectSafe(draftIsKept(), 'Hộp và nháp phải còn nguyên');
      cancel();
      await waitForRows([151]);
      expectSafe(currentPage() === '2' && pageTwoGets() === 1, 'Đóng hộp thì phải về trang 2');
    });

    it('13-10d: [Ca thêm] tổng đang có đã bị đánh dấu cũ thì đóng hộp cũng chưa lùi trang', async () => {
      const { queryClient, server, pageTwoGets } = await shrinkWhileCreating();
      const key = [...LIST_KEY, PAGE_THREE];
      server.gate = createDeferred<void>().promise;
      act(() => void queryClient.invalidateQueries({ queryKey: key, exact: true }));
      await act(() => queryClient.cancelQueries({ queryKey: key, exact: true }));
      if (!noDialog()) cancel();
      await settle();
      expectSafe(pageTwoGets() === 0, 'Không được lùi trang theo tổng đã cũ');

      server.gate = null;
      server.total = 101;
      act(() => refetchInBackground(queryClient, key));
      await waitForRows([201]);
      expectSafe(pageTwoGets() === 0, 'Tổng mới còn đủ ba trang thì phải ở lại trang 3');
    });
  });
});
